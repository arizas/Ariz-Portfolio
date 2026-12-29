import { readTextFile, exists, mkdir, readdir } from './gitstorage.js';
import { fixTransactionsWithoutBalance, getTransactionsToDate } from '../near/account.js';
import { writeFile } from './gitstorage.js';
import { fetchAllStakingEarnings } from '../near/stakingpool.js';
import { getFungibleTokenTransactionsToDate } from '../near/fungibletoken.js';
import { setProgressbarValue } from '../ui/progress-bar.js';
import { fetchRawAccountingExport, convertAccountingExportToTransactions, isV2Format, convertV2ToInternalFormat, mergeTransactions, mergeFungibleTokenTransactions, mergeStakingEntries } from '../near/accounting-export.js';
import { deriveConfidentialRecords, deriveConfidentialFtTransactions, isDerivedConfidentialFtTransaction,
    confidentialBalancesFromItems, reconcileConfidentialBalances, historyItemKey } from '../near/confidentialledger.js';
import { resolveDecimals, resolveSymbol, normalizeIntentsAssetId } from '../near/intents-tokens.js';
import { applyNearCopyChoices, findNearCopies, gatewayNearBalances, nearCopyKey, resolveNearCopies } from '../near/near-duplicates.js';
import { createGatewayChain } from '../near/balance-check.js';
import { fetchAccessKeys, searchLastUses, mergeAccessKeys } from '../near/accesskeys.js';
import { getTokenMetadataCache } from './token-metadata-cache.js';
import { hasWebAddress } from '../util/token-name.js';

export const accountdatadir = 'accountdata';
export const accountsconfigfile = 'accounts.json';
export const depositaccountsfile = 'depositaccounts.json';
export const receivedaccountsfile = 'receivedaccounts.json';
export const expenseaccountsfile = 'expenseaccounts.json';
export const ignorefungibletokensfile = 'ignorefungibletokens.json';
export const customexchangeratesfile = 'customexchangerates.json';
export const currencylistfile = 'currencylist.json';
export const homecurrencyfile = 'homecurrency.json';
export const customrealizationratesfile = 'realizations.json';
export const pricedatadir = 'pricehistory';

const allFungibleTokenSymbols = {};

/**
 * Every fungible token in the store, as { symbol, contractId }, without the
 * ones on the exclude list: a page that lists tokens gets it right by default.
 * `includeExcluded` is for the page that manages the list. `storedOnly` leaves
 * out the derived confidential rows, whose names may have to be looked up: with
 * it, nothing is fetched and nothing written.
 */
export async function getAllFungibleTokenEntries({ includeExcluded = false, storedOnly = false } = {}) {
    const entries = new Map(); // Key by contract_id to avoid duplicates
    const accounts = await getAccounts();
    for (const account of accounts) {
        const transactions = await (storedOnly ? getStoredFungibleTokenTransactions : getAllFungibleTokenTransactions)(account);
        transactions.forEach(transaction => {
            const contractId = transaction.ft.contract_id;
            if (!entries.has(contractId)) {
                entries.set(contractId, {
                    symbol: transaction.ft.symbol,
                    contractId: contractId
                });
            }
        });
    }
    const all = Array.from(entries.values());
    if (includeExcluded) return all;
    const excluded = await excludedIdsAmong(all);
    return all.filter(entry => !excluded.has(entry.contractId));
}

/**
 * The contract ids of every token the app must not show, for data that names a
 * token by its id alone. What is on the list, and what the rule for web
 * addresses adds to it (see isExcluded). No network, no writes. That leaves out
 * names of confidential holdings, which are the intents API's, not a minter's.
 */
export async function getExcludedTokenIds() {
    return excludedIdsAmong(await getAllFungibleTokenEntries({ includeExcluded: true, storedOnly: true }));
}

async function excludedIdsAmong(entries) {
    const exclusions = await getTokenExclusions();
    const metadata = await getTokenMetadataCache();
    const ids = new Set(exclusions.excluded.map(t => t.contractId).filter(Boolean));
    for (const { contractId, symbol } of entries) {
        // The export names a token it could not look up after its contract; the
        // name the contract gives itself is in the metadata cache then.
        const ownSymbol = metadata[contractId?.replace(/^nep(141|245):/, '')]?.symbol;
        if (isExcluded(exclusions, contractId, symbol) || isExcluded(exclusions, contractId, ownSymbol)) ids.add(contractId);
    }
    return ids;
}

export async function getAllFungibleTokenSymbols() {
    const accounts = await getAccounts();
    for (const account of accounts) {
        const transactions = await getAllFungibleTokenTransactions(account);
        transactions.forEach(transaction => { allFungibleTokenSymbols[transaction.ft.symbol] = true });
    }
    return Object.keys(allFungibleTokenSymbols);
}

function getFungibleTokenTransactionsPath(account) {
    return `${accountdatadir}/${account}/fungible_token_transactions.json`;
}

export async function getDepositAccounts() {
    const defaultDepositAccounts = {
    };
    if (await exists(depositaccountsfile)) {
        return Object.assign(defaultDepositAccounts, JSON.parse(await readTextFile(depositaccountsfile)));
    } else {
        await setDepositAccounts(defaultDepositAccounts);
        return defaultDepositAccounts;
    }
}

export async function setDepositAccounts(depositaccounts) {
    await writeFile(depositaccountsfile, JSON.stringify(depositaccounts));
}

export async function getReceivedAccounts() {
    if (await exists(receivedaccountsfile)) {
        return JSON.parse(await readTextFile(receivedaccountsfile));
    } else {
        return {};
    }
}

export async function setReceivedAccounts(receivedaccounts) {
    await writeFile(receivedaccountsfile, JSON.stringify(receivedaccounts));
}

export async function getExpenseAccounts() {
    if (await exists(expenseaccountsfile)) {
        return JSON.parse(await readTextFile(expenseaccountsfile));
    } else {
        return {};
    }
}

export async function setExpenseAccounts(expenseaccounts) {
    await writeFile(expenseaccountsfile, JSON.stringify(expenseaccounts));
}

/**
 * Tokens the app leaves out everywhere, and tokens the user put back.
 *
 * `excluded` is [{ contractId, symbol, reason? }]; reason 'no-price' marks one
 * added because the gateway knows it has no price. `kept` is the contract ids
 * the user included again, so they are not excluded automatically a second
 * time. The file used to be the bare `excluded` array, and still reads as one.
 *
 * This is the list as stored. A token named after a web address is excluded
 * without being on it: ask isExcluded or getExcludedTokenIds.
 */
export async function getTokenExclusions() {
    if (!(await exists(ignorefungibletokensfile))) return { excluded: [], kept: [] };
    const stored = JSON.parse(await readTextFile(ignorefungibletokensfile));
    if (Array.isArray(stored)) return { excluded: stored, kept: [] };
    return { excluded: stored.excluded ?? [], kept: stored.kept ?? [] };
}

/**
 * Whether a token is left out. On the list by contract, or by symbol for an
 * entry that has none; or its symbol carries a web address and the user has not
 * put it back. The second is a rule, not a stored entry, so a scam is out of
 * sight from the moment it arrives and reading never writes.
 */
export function isExcluded({ excluded, kept = [] }, contractId, symbol) {
    return excluded.some(t => t.contractId ? t.contractId === contractId : t.symbol !== undefined && t.symbol === symbol)
        || (!!contractId && !kept.includes(contractId) && hasWebAddress(symbol));
}

export async function setTokenExclusions({ excluded, kept }) {
    await writeFile(ignorefungibletokensfile, JSON.stringify({ excluded, kept }, null, 1));
}


// A new device has no accounts file until an account is added or the store is
// synchronized. Pages read the account list while setting themselves up, so
// that case is an empty list rather than an error that stops the page halfway.
export async function getAccounts() {
    if (!(await exists(accountsconfigfile))) return [];
    return JSON.parse(await readTextFile(accountsconfigfile));
}

export async function setAccounts(accounts) {
    await writeFile(accountsconfigfile, JSON.stringify(accounts));
}

export async function getAllFungibleTokenTransactionsByTxHash(account) {
    const transactions = await getAllFungibleTokenTransactions(account);
    const transactionsMap = transactions.reduce((obj, tx) => {
        obj[tx.transaction_hash] = tx;
        return obj;
    }, {});
    return transactionsMap;
}

/** The fungible token file as stored: no derived rows, no network, no writes. */
export async function getStoredFungibleTokenTransactions(account) {
    const fungibleTokenTransactionsPath = getFungibleTokenTransactionsPath(account);
    return (await exists(fungibleTokenTransactionsPath))
        ? JSON.parse(await readTextFile(fungibleTokenTransactionsPath))
        : [];
}

export async function getAllFungibleTokenTransactions(account) {
    const stored = await getStoredFungibleTokenTransactions(account);
    // The confidential bucket is derived at read time from the (client-only)
    // confidential history file — never persisted into this file (see
    // writeFungibleTokenTransactions), so a gateway re-sync can't touch it.
    return stored.concat(await getConfidentialFtTransactions(account));
}

export async function getTransactionsForAccount(account, fungibleTokenFilter) {
    if (fungibleTokenFilter) {
        return (await getAllFungibleTokenTransactions(account))
            .filter(fttx => fttx.ft.contract_id === fungibleTokenFilter || fttx.ft.symbol === fungibleTokenFilter)
            .map(tx => ({ ...tx, hash: tx.transaction_hash }));
    } else {
        const accountdatapath = `${accountdatadir}/${account}/transactions.json`;
        if (await exists(accountdatapath)) {
            return JSON.parse(await readTextFile(accountdatapath));
        } else {
            return [];
        }
    }
}

async function makeDirs(path) {
    const dirs = path.split('/');
    for (let n = 0; n < dirs.length - 1; n++) {
        const dir = dirs.slice(0, n + 1).join('/');
        if (!await exists(dir)) {
            await mkdir(dir);
        }
    }
}

async function makeAccountDataDirs(account) {
    if (!await exists(accountdatadir)) {
        await mkdir(accountdatadir);
    }

    const accountdir = `${accountdatadir}/${account}`;
    if (!await exists(accountdir)) {
        await mkdir(accountdir);
    }
}

export async function fetchTransactionsForAccount(account, max_timestamp = new Date().getTime() * 1_000_000) {
    let transactions = await getTransactionsForAccount(account);
    transactions = await getTransactionsToDate(account, max_timestamp, transactions);

    await writeTransactions(account, transactions);
    return transactions;
}

export async function fixTransactionsBalancesForAccount(account) {
    let transactions = await getTransactionsForAccount(account);
    await fixTransactionsWithoutBalance({account, transactions});

    await writeTransactions(account, transactions);
    return transactions;
}

export async function fetchFungibleTokenTransactionsForAccount(account, max_timestamp = BigInt(new Date().getTime()) * 1_000_000n) {
    let transactions = await getAllFungibleTokenTransactions(account);
    transactions = await getFungibleTokenTransactionsToDate(account, max_timestamp, transactions);
    await writeFungibleTokenTransactions(account, transactions);
    return transactions;
}

export async function writeFungibleTokenTransactions(account, transactions) {
    const fungibleTokenTransactionsPath = getFungibleTokenTransactionsPath(account);
    await makeDirs(fungibleTokenTransactionsPath);
    // Derived confidential rows come from getAllFungibleTokenTransactions'
    // read-time merge — persisting them here would duplicate them on the next
    // read and let stale derivations survive re-derivation.
    const stored = transactions.filter(tx => !isDerivedConfidentialFtTransaction(tx));
    await writeFile(fungibleTokenTransactionsPath, JSON.stringify(stored, null, 1));
}

export async function writeTransactions(account, transactions) {
    await makeAccountDataDirs(account);
    await writeFile(`${accountdatadir}/${account}/transactions.json`, JSON.stringify(transactions, null, 1));
}

/**
 * Persist the raw V2 records returned by the accounting-export gateway,
 * alongside the existing derived transactions.json / fungible_token_transactions.json /
 * stakingpools/* files. The Transactions page reads this to show every
 * balance-changing event (NEAR, FTs, NEAR Intents, staking) without
 * going through the NEAR-transaction conversion.
 */
export async function writeAccountingRecords(account, jsonData) {
    await makeAccountDataDirs(account);
    await writeFile(`${accountdatadir}/${account}/records.json`, JSON.stringify(jsonData, null, 1));
}

const updateTimesFile = 'updatetimes.json';

/**
 * When each account's data was last brought up to date, on whichever device
 * did it: `{ [account]: { transactions, confidential } }`, ISO times. In the
 * synced store, so what the laptop loaded counts on the phone. Two devices'
 * versions merge to the later time (jsonmerge.js).
 */
export async function getUpdateTimes() {
    if (!(await exists(updateTimesFile))) return {};
    return JSON.parse(await readTextFile(updateTimesFile));
}

/** @param {'transactions'|'confidential'} what */
export async function setUpdateTime(account, what, at = new Date().toISOString()) {
    const times = await getUpdateTimes();
    times[account] = { ...times[account], [what]: at };
    await writeFile(updateTimesFile, JSON.stringify(times, null, 1));
}

/** Has this account's history been loaded from the gateway before? */
export async function hasStoredRecords(account) {
    return exists(`${accountdatadir}/${account}/records.json`);
}

/** Has this account's confidential history been fetched before? */
export async function hasStoredConfidentialHistory(account) {
    return exists(getConfidentialHistoryPath(account));
}

/** The records file as stored: no derived rows, no network, no writes. */
export async function getStoredRecordsForAccount(account) {
    const path = `${accountdatadir}/${account}/records.json`;
    if (!(await exists(path))) return [];
    const data = JSON.parse(await readTextFile(path));
    return Array.isArray(data?.records) ? data.records : [];
}

/**
 * What the records file says about itself: the blocks the export covered, and
 * whether the gateway considered the history complete. Null when there is none.
 */
export async function getStoredRecordsFileInfo(account) {
    const path = `${accountdatadir}/${account}/records.json`;
    if (!(await exists(path))) return null;
    const data = JSON.parse(await readTextFile(path));
    const metadata = data?.metadata ?? {};
    return {
        records: Array.isArray(data?.records) ? data.records.length : 0,
        firstBlock: metadata.firstBlock ?? null,
        lastBlock: metadata.lastBlock ?? null,
        historyComplete: metadata.historyComplete ?? null,
        updatedAt: data?.updatedAt ?? null,
    };
}

/**
 * What the Transactions page lists: the raw V2 records file and the derived
 * confidential rows, without the excluded tokens. Returns an array of BalanceChangeRecord
 * (one per token balance change at a block), or an empty array if the
 * file doesn't exist yet (i.e. the user hasn't re-fetched from the gateway
 * since this feature shipped).
 */
export async function getRecordsForAccount(account) {
    const records = await getStoredRecordsForAccount(account);
    // Confidential-bucket rows are derived at read time and never written into
    // records.json — that file is overwritten wholesale by every gateway sync.
    const excluded = await getExcludedTokenIds();
    return records.concat(await getConfidentialRecordsForAccount(account))
        .filter(record => !excluded.has(record.token_id));
}

function getConfidentialHistoryPath(account) {
    return `${accountdatadir}/${account}/confidential_intents_history.json`;
}

/**
 * Persist the user's confidential intents history (1Click /v0/account/history
 * items fetched by intentshistory.js). CLIENT-ONLY DATA: this file lives in
 * the user's git repository (OPFS) and leaves the device only through the
 * end-to-end encrypted /store sync — the gateway's accounting files never
 * contain it. The Transactions page and year report derive the confidential
 * bucket from it at read time (confidentialledger.js).
 *
 * MERGES, never replaces. A fetch is the only source of this file, and the
 * history host has already once returned a silently truncated feed (its
 * pagination changed under us in 2026-09) — a wholesale overwrite turned that
 * into the deletion of 13 items of real, unrecoverable-from-the-gateway
 * history and a wrong confidential balance. Merging by `historyItemKey` means
 * a short or partial fetch degrades into "no new data" instead of data loss.
 * Fresher copies win, so PENDING_DEPOSIT -> SUCCESS transitions still land.
 *
 * @returns {{total: number, added: number, updated: number}}
 */
export async function writeConfidentialIntentsHistory(account, items) {
    await makeAccountDataDirs(account);
    const byKey = new Map();
    for (const item of await getConfidentialIntentsHistory(account)) {
        byKey.set(historyItemKey(item), item);
    }
    let added = 0;
    let updated = 0;
    for (const item of items) {
        const key = historyItemKey(item);
        const previous = byKey.get(key);
        if (!previous) added++;
        else if (JSON.stringify(previous) !== JSON.stringify(item)) updated++;
        byKey.set(key, item);
    }
    const sorted = [...byKey.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    await writeFile(getConfidentialHistoryPath(account), JSON.stringify(sorted, null, 1));
    return { total: sorted.length, added, updated };
}

export async function getConfidentialIntentsHistory(account) {
    const path = getConfidentialHistoryPath(account);
    if (await exists(path)) {
        return JSON.parse(await readTextFile(path));
    }
    return [];
}

// Resolve decimals/symbols once per unique asset in the confidential history.
// Metadata comes from the intents token API / git cache / RPC via the same
// resolvers the rest of the app uses.
async function confidentialMetadataByAsset(items) {
    // Keyed by the same normalized asset id the movements use, so the two
    // spellings of one asset resolve to a single metadata entry (and the
    // token API, which only knows the bare id, actually finds it).
    const assetIds = new Set();
    for (const item of items) {
        if (item.originAsset) assetIds.add(normalizeIntentsAssetId(item.originAsset));
        if (item.destinationAsset) assetIds.add(normalizeIntentsAssetId(item.destinationAsset));
    }
    const metadata = new Map();
    await Promise.all([...assetIds].map(async (assetId) => {
        metadata.set(assetId, {
            decimals: await resolveDecimals(assetId),
            symbol: await resolveSymbol(assetId),
        });
    }));
    return metadata;
}

export async function getConfidentialRecordsForAccount(account) {
    const items = await getConfidentialIntentsHistory(account);
    if (items.length === 0) return [];
    return deriveConfidentialRecords(items, await confidentialMetadataByAsset(items));
}

/**
 * Which stored-history-derived confidential balances disagree with the ones
 * the API reports. Empty means the stored history is complete (see
 * reconcileConfidentialBalances for why that needs checking at all).
 * @param {string} account
 * @param {Map<string, bigint>} actualBalances - from fetchConfidentialBalances
 */
export async function reconcileStoredConfidentialBalances(account, actualBalances) {
    const items = await getConfidentialIntentsHistory(account);
    const metadata = await confidentialMetadataByAsset(items);
    return reconcileConfidentialBalances(
        confidentialBalancesFromItems(items, metadata), actualBalances)
        .map((mismatch) => ({ ...mismatch, ...metadata.get(mismatch.assetId) }));
}

export async function getConfidentialFtTransactions(account) {
    const items = await getConfidentialIntentsHistory(account);
    if (items.length === 0) return [];
    return deriveConfidentialFtTransactions(items, account, await confidentialMetadataByAsset(items));
}

function getStakingDataDir(account) {
    return `${accountdatadir}/${account}/stakingpools`;
}

function getStakingDataPath(account, stakingpool_id) {
    return `${getStakingDataDir(account)}/${stakingpool_id}.json`;
}

export async function getStakingRewardsForAccountAndPool(account, stakingpool_id, fungibleTokenSymbol) {
    if (fungibleTokenSymbol) {
        return [];
    }
    const stakingDataPath = getStakingDataPath(account, stakingpool_id);
    if ((await exists(stakingDataPath))) {
        return JSON.parse(await readTextFile(stakingDataPath));
    } else {
        return [];
    }
}

export async function fetchStakingRewardsForAccountAndPool(account, stakingpool_id) {
    const currentStakingEarnings = await getStakingRewardsForAccountAndPool(account, stakingpool_id);
    const updatedStakingEarnings = await fetchAllStakingEarnings(stakingpool_id, account, currentStakingEarnings);

    await writeStakingData(account, stakingpool_id, updatedStakingEarnings);
}

export async function writeStakingData(account, stakingpool_id, stakingData) {
    await makeAccountDataDirs(account);
    const stakingDataDir = getStakingDataDir(account);
    if (!(await exists(stakingDataDir))) {
        await mkdir(stakingDataDir);
    }
    const stakingDataPath = getStakingDataPath(account, stakingpool_id);
    await writeFile(stakingDataPath, JSON.stringify(stakingData, null, 1));
}

// Normalize the price-storage token so reads and writes always agree on the
// file path. wNEAR tracks NEAR 1:1, so it shares NEAR's price file (the gateway
// aliases it too). Must be applied in getPriceDataPath — applying it only on
// read previously meant writes landed under wNEAR/ while reads looked in NEAR/,
// causing an endless "price missing locally" re-prompt per date.
function normalizePriceToken(token) {
    if (!token) return 'NEAR';
    if (token.toUpperCase() === 'WNEAR') return 'NEAR';
    return token;
}

// Every directory under pricehistory/ whose name is this token, ignoring case.
// The exact spelling comes first so it is the one a write lands in.
async function findPriceTokenDirs(token) {
    const wanted = normalizePriceToken(token);
    if (!(await exists(pricedatadir))) return [];
    const upper = wanted.toUpperCase();
    const names = (await readdir(pricedatadir)).filter(name => name.toUpperCase() === upper);
    return names.sort((a, b) => (a === wanted ? -1 : b === wanted ? 1 : a < b ? -1 : 1));
}

// One token, one directory. Symbols arrive with whatever casing their source
// used - a token contract's metadata says STNEAR, the intents token list says
// stNEAR - and one real store ended up with both pricehistory/STNEAR/ and
// pricehistory/stNEAR/. On a case-insensitive filesystem (macOS) those are one
// file, so checking out either spelling leaves the other showing as modified and
// `git pull` refuses to run. So a write goes to the directory that already
// exists, whatever its case, and only creates a new one when none does.
async function getPriceDataPath(token, targetCurrency) {
    const dirs = await findPriceTokenDirs(token);
    const dir = dirs[0] ?? normalizePriceToken(token);
    return `${pricedatadir}/${dir}/${targetCurrency.toLowerCase()}.json`;
}

// A store that already holds two spellings must not lose the days in either:
// read them all, first spelling winning where a date is in both.
export async function getHistoricalPriceData(token, targetCurrency) {
    const dirs = await findPriceTokenDirs(token);
    let pricedata = {};
    for (const dir of dirs.reverse()) {
        const path = `${pricedatadir}/${dir}/${targetCurrency.toLowerCase()}.json`;
        if (await exists(path)) {
            pricedata = { ...pricedata, ...JSON.parse(await readTextFile(path)) };
        }
    }
    return pricedata;
}

/**
 * Every price history this store holds, as { token, currency } with the token
 * as its directory is spelled. One entry per token whatever the casing of its
 * directories: a write lands in the one that exists.
 */
export async function listStoredPriceHistories() {
    if (!(await exists(pricedatadir))) return [];
    const seen = new Set();
    const out = [];
    for (const dir of (await readdir(pricedatadir)).sort()) {
        // The listing includes . and .., and .. is the store's root: its
        // accounts.json, currencylist.json and the rest would read as price
        // files, and a refresh would write prices over them.
        if (dir.startsWith('.')) continue;
        const files = await readdir(`${pricedatadir}/${dir}`).catch(() => []);
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            const currency = file.slice(0, -'.json'.length);
            const key = `${dir.toUpperCase()}\u0000${currency}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ token: dir, currency });
        }
    }
    return out;
}

export async function setHistoricalPriceData(token, targetCurrency, pricedata) {
    const pricedatapath = await getPriceDataPath(token, targetCurrency);
    await makeDirs(pricedatapath);
    await writeFile(pricedatapath, JSON.stringify(pricedata, null, 1));
}

export async function getCustomRealizationRates() {
    if ((await exists(customrealizationratesfile))) {
        return JSON.parse(await readTextFile(customrealizationratesfile));
    } else {
        return {};
    }
}

export async function setCustomRealizationRates(customRealizationRatesObj) {
    await makeDirs(customrealizationratesfile);
    await writeFile(customrealizationratesfile, JSON.stringify(customRealizationRatesObj, null, 1));
}

export async function getCustomExchangeRates() {
    if ((await exists(customexchangeratesfile))) {
        return JSON.parse(await readTextFile(customexchangeratesfile));
    } else {
        return {};
    }
}

export async function getCurrencyList() {
    if ((await exists(currencylistfile))) {
        return JSON.parse(await readTextFile(currencylistfile));
    } else {
        return [];
    }
}

export async function setCurrencyList(currencyList) {
    await writeFile(currencylistfile, JSON.stringify(currencyList, null, 1));
}

/** The currency the owner wants values in, lowercase, or undefined until they choose one. */
export async function getHomeCurrency() {
    if (!(await exists(homecurrencyfile))) return undefined;
    return JSON.parse(await readTextFile(homecurrencyfile)).currency;
}

export async function setHomeCurrency(currency) {
    await writeFile(homecurrencyfile, JSON.stringify({ currency }, null, 1));
}

export async function setCustomExchangeRates(customExchangeRates) {
    await writeFile(customexchangeratesfile, JSON.stringify(customExchangeRates, null, 1));
}

export async function setCustomExchangeRatesFromTable(customExchangeRatesTable) {
    const customExchangeRates = {};
    customExchangeRatesTable.forEach(customExchangeRate => {
        if (!customExchangeRates[customExchangeRate.currency]) {
            customExchangeRates[customExchangeRate.currency] = {};
        }
        customExchangeRates[customExchangeRate.currency][customExchangeRate.date] = {
            buy: customExchangeRate.buysell == 'buy' ? customExchangeRate.price : undefined,
            sell: customExchangeRate.buysell == 'sell' ? customExchangeRate.price : undefined,
        };
    });
    await setCustomExchangeRates(customExchangeRates);
}

export async function getCustomExchangeRatesAsTable() {
    const customExchangeRates = await getCustomExchangeRates();
    const customExchangeRatesTable = [];
    Object.keys(customExchangeRates).forEach(currency => {
        Object.keys(customExchangeRates[currency]).forEach(date => {
            if (customExchangeRates[currency][date].buy) {
                customExchangeRatesTable.push({
                    date,
                    currency,
                    price: customExchangeRates[currency][date].buy,
                    buysell: 'buy'
                });
            }
            if (customExchangeRates[currency][date].sell) {
                customExchangeRatesTable.push({
                    date,
                    currency,
                    price: customExchangeRates[currency][date].sell,
                    buysell: 'sell'
                });
            }
        });
    });
    return customExchangeRatesTable;
}

/**
 * Get list of staking pools that have stored data files
 * @param {string} account - Account ID
 * @returns {Promise<string[]>} Array of pool IDs
 */
export async function getStoredStakingPools(account) {
    const stakingDataDir = getStakingDataDir(account);
    if (!(await exists(stakingDataDir))) {
        return [];
    }
    const files = await readdir(stakingDataDir);
    // Filter out . and .. and extract pool ID from filename
    return files
        .filter(f => f.endsWith('.json'))
        .map(f => f.replace('.json', ''));
}

/**
 * Fetch transactions from accounting export server and store them
 * @param {string} account - Account ID
 * @param {Object} options - Options
 * @param {boolean} options.merge - Whether to merge with existing transactions (default: true)
 * @returns {Promise<Object>} Result with transactions, ftTransactions, stakingPools, and counts
 */
/**
 * The fetched records with each NEAR movement stored more than once kept once,
 * where the chain shows it (see near-duplicates.js). Before anything derived
 * from them is written, so transactions.json never sees the copies either. A
 * gateway that cannot be read leaves the records as fetched: the copies are
 * then reported by the data check, and resolved on a later fetch.
 */
export async function withoutNearCopies(account, rawData, nearBalancesAt = gatewayNearBalances(createGatewayChain(), account)) {
    const none = { rawData, nearCopies: { removed: 0, undecided: 0 } };
    if (!isV2Format(rawData) || findNearCopies(rawData.records).length === 0) return none;

    // The owner's choices first: a group the chain could not settle stays
    // decided the way the owner decided it, fetch after fetch.
    const chosen = applyNearCopyChoices(rawData.records, await getNearCopyChoices(account));
    let records = chosen.records;
    let removed = chosen.removed.length;
    let undecided = findNearCopies(records).filter((group) => !chosen.decided.has(nearCopyKey(group))).length;
    if (undecided > 0) {
        setProgressbarValue('indeterminate', `Checking NEAR rows stored twice for ${account} against the chain...`);
        try {
            const byChain = await resolveNearCopies(records, nearBalancesAt, { skip: chosen.decided });
            records = byChain.records;
            removed += byChain.removed.length;
            undecided = byChain.unresolved.length;
        } catch (error) {
            // Left as fetched; the data check lists them, and a later fetch tries again.
            console.warn(`Could not check NEAR rows stored twice for ${account}:`, error);
        }
    }
    if (removed > 0) console.log(`Kept one copy of ${removed} NEAR row(s) stored twice for ${account}`);
    return {
        rawData: removed === 0 ? rawData : {
            ...rawData,
            records,
            metadata: rawData.metadata ? { ...rawData.metadata, totalRecords: records.length } : rawData.metadata,
        },
        nearCopies: { removed, undecided },
    };
}

function getNearCopyChoicesPath(account) {
    return `${accountdatadir}/${account}/near_copy_choices.json`;
}

/** The owner's choices for NEAR rows stored twice that the chain could not settle, by nearCopyKey. */
export async function getNearCopyChoices(account) {
    const path = getNearCopyChoicesPath(account);
    if (!(await exists(path))) return {};
    const data = JSON.parse(await readTextFile(path));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

/**
 * Record the owner's choice for one group of copies, and apply it to the stored
 * records now. Kept in its own file because records.json is replaced by every
 * fetch; the choice is applied to each fetch again.
 */
export async function setNearCopyChoice(account, key, keep) {
    await makeAccountDataDirs(account);
    const choices = await getNearCopyChoices(account);
    choices[key] = { keep, decidedAt: new Date().toISOString() };
    await writeFile(getNearCopyChoicesPath(account), JSON.stringify(choices, null, 1));

    const path = `${accountdatadir}/${account}/records.json`;
    if (!(await exists(path))) return { removed: 0 };
    const data = JSON.parse(await readTextFile(path));
    if (!Array.isArray(data?.records)) return { removed: 0 };
    const { records, removed } = applyNearCopyChoices(data.records, { [key]: choices[key] });
    if (removed.length > 0) {
        await writeAccountingRecords(account, {
            ...data, records, metadata: data.metadata ? { ...data.metadata, totalRecords: records.length } : data.metadata,
        });
    }
    return { removed: removed.length };
}

export async function fetchTransactionsFromAccountingExport(account, options = { merge: true }) {
    setProgressbarValue('indeterminate', `Fetching accounting data for ${account}...`);

    try {
        // Fetch raw V2 response from the gateway. Persist it as-is for the
        // Transactions page (which reads records directly), then convert to
        // the V1-like internal format for the existing year-report /
        // counterparties / staking consumers.
        const { rawData, nearCopies } = await withoutNearCopies(account, await fetchRawAccountingExport(account), options.nearBalancesAt);
        await writeAccountingRecords(account, rawData);

        const internalFormat = isV2Format(rawData) ? convertV2ToInternalFormat(rawData) : rawData;
        const { transactions: newTransactions, ftTransactions: newFtTransactions, stakingData: newStakingData } =
            await convertAccountingExportToTransactions(account, internalFormat);

        let finalTransactions;
        let finalFtTransactions;

        if (options.merge) {
            // Load existing transactions
            const existingTransactions = await getTransactionsForAccount(account);
            const existingFtTransactions = await getAllFungibleTokenTransactions(account);

            // Merge with existing
            finalTransactions = mergeTransactions(existingTransactions, newTransactions);
            finalFtTransactions = mergeFungibleTokenTransactions(existingFtTransactions, newFtTransactions);
        } else {
            finalTransactions = newTransactions;
            finalFtTransactions = newFtTransactions;
        }

        // Save transactions to git storage
        await writeTransactions(account, finalTransactions);
        await writeFungibleTokenTransactions(account, finalFtTransactions);

        // Process and save staking data for each pool
        let totalStakingEntries = 0;
        const stakingPools = [];
        for (const [poolId, newEntries] of newStakingData) {
            stakingPools.push(poolId);
            let finalEntries;

            if (options.merge) {
                const existingEntries = await getStakingRewardsForAccountAndPool(account, poolId);
                finalEntries = mergeStakingEntries(existingEntries, newEntries);
            } else {
                finalEntries = newEntries;
            }

            await writeStakingData(account, poolId, finalEntries);
            totalStakingEntries += newEntries.length;
        }

        setProgressbarValue(null);

        console.log(`Fetched ${newTransactions.length} NEAR transactions from accounting export`);
        console.log(`Fetched ${newFtTransactions.length} fungible token transactions from accounting export`);
        console.log(`Fetched ${totalStakingEntries} staking entries for ${stakingPools.length} pools from accounting export`);
        if (stakingPools.length > 0) {
            console.log(`Staking pools: ${stakingPools.join(', ')}`);
        }

        return {
            transactions: finalTransactions,
            ftTransactions: finalFtTransactions,
            stakingPools: stakingPools,
            newTransactionsCount: newTransactions.length,
            newFtTransactionsCount: newFtTransactions.length,
            newStakingEntriesCount: totalStakingEntries,
            nearCopies,
            source: 'accounting-export'
        };
    } catch (error) {
        setProgressbarValue(null);
        console.error('Error fetching from accounting export:', error);
        throw error;
    }
}
function getAccessKeysPath(account) {
    return `${accountdatadir}/${account}/accesskeys.json`;
}

/**
 * What is known about an account's access keys: what the chain showed at the
 * last check (`observed`) and what the user wrote (`notes`). See
 * mergeAccessKeys in near/accesskeys.js for how a check folds in. Returns null
 * before the first check.
 */
export async function getAccessKeys(account) {
    const path = getAccessKeysPath(account);
    if (await exists(path)) {
        return JSON.parse(await readTextFile(path));
    }
    return null;
}

export async function writeAccessKeys(account, accessKeys) {
    await makeAccountDataDirs(account);
    await writeFile(getAccessKeysPath(account), JSON.stringify(accessKeys, null, 1));
}

/**
 * Save the user's notes on one key. Reads the file right before writing, so a
 * refresh that landed in between keeps its observation.
 * @param {string} account
 * @param {string} publicKey
 * @param {{label?: string, text?: string}} notes
 */
export async function setAccessKeyNotes(account, publicKey, notes) {
    const accessKeys = (await getAccessKeys(account)) ?? { checkedAt: null, checkedAtBlock: null, keys: {} };
    const entry = accessKeys.keys[publicKey] ?? {};
    accessKeys.keys[publicKey] = {
        ...entry,
        notes: { ...entry.notes, ...notes, updatedAt: new Date().toISOString() }
    };
    await writeAccessKeys(account, accessKeys);
}

/**
 * Check the account's keys on chain and store the result. Notes are taken from
 * the file as it is right before the write, not as it was before the network
 * calls, so a note saved while this ran is kept.
 */
export async function refreshAccessKeys(account) {
    return storeAccessKeys(account, await fetchAccessKeys(account));
}

/**
 * Have the gateway search on for the last uses it does not know yet, and
 * store the keys as it then answers. Asks until the search is complete, or
 * until `shouldStop()` says so between requests.
 * @param {string} account
 * @param {{shouldStop?: () => boolean}} [options]
 * @returns {Promise<{accessKeys: object, complete: boolean}>}
 */
export async function findAccessKeyLastUses(account, { shouldStop = () => false } = {}) {
    for (;;) {
        const fetched = await searchLastUses(account);
        const accessKeys = await storeAccessKeys(account, fetched);
        if (fetched.lastUseSearch?.complete || shouldStop()) {
            return { accessKeys, complete: !!fetched.lastUseSearch?.complete };
        }
    }
}

async function storeAccessKeys(account, fetched) {
    const merged = mergeAccessKeys(await getAccessKeys(account), fetched, new Date().toISOString());
    for (const [publicKey, entry] of Object.entries((await getAccessKeys(account))?.keys ?? {})) {
        if (entry.notes) {
            merged.keys[publicKey] = { ...merged.keys[publicKey], notes: entry.notes };
        }
    }
    await writeAccessKeys(account, merged);
    return merged;
}

// The tokens the app leaves out, on every page but Excluded tokens. The list
// lives in the store (getTokenExclusions); this is what changes and shows it.

import {
    getAccounts, getAllFungibleTokenEntries, getAllFungibleTokenTransactions, getExcludedTokenIds, getTokenExclusions,
    isExcluded, setTokenExclusions,
} from '../storage/domainobjectstore.js';
import { resolveDecimals, resolveDisplaySymbol, resolveSymbol } from '../near/intents-tokens.js';
import { isKnownNoPriceToken } from '../pricedata/pricedata.js';

export { isExcluded };

/** Leave a token out. Taking it out of `kept` too: the user changed their mind. */
export async function excludeToken({ contractId, symbol }, reason) {
    const exclusions = await getTokenExclusions();
    // On the list, not merely excluded by the rule for names: this is a choice.
    if (!exclusions.excluded.some(t => t.contractId ? t.contractId === contractId : t.symbol === symbol)) {
        exclusions.excluded.push({ contractId, symbol, ...(reason ? { reason } : {}) });
    }
    exclusions.kept = exclusions.kept.filter(id => id !== contractId);
    await setTokenExclusions(exclusions);
    return exclusions;
}

/**
 * Put a token back, and remember that, so it is not excluded automatically
 * again. `symbol` finds an old entry that was stored without a contract.
 */
export async function includeToken(contractId, symbol) {
    const exclusions = await getTokenExclusions();
    exclusions.excluded = exclusions.excluded.filter(t =>
        t.contractId ? t.contractId !== contractId : symbol === undefined || t.symbol !== symbol);
    if (!exclusions.kept.includes(contractId)) exclusions.kept.push(contractId);
    await setTokenExclusions(exclusions);
    return exclusions;
}

/**
 * Exclude the tokens the gateway knows have no price, except any the user put
 * back. Returns the ones added. Never decided from a missing price history: a
 * gateway that did not answer leaves that empty too, and would take real
 * tokens out of the report.
 */
export async function excludeNoPriceTokens(tokens) {
    const exclusions = await getTokenExclusions();
    const added = tokens.filter(t => !isExcluded(exclusions, t.contractId, t.symbol)
        && !exclusions.kept.includes(t.contractId));
    if (added.length) {
        exclusions.excluded.push(...added.map(({ contractId, symbol }) => ({ contractId, symbol, reason: 'no-price' })));
        await setTokenExclusions(exclusions);
    }
    return added;
}

/**
 * The same for every token in the store, for when new data has arrived: an
 * airdrop with no price is then gone before any page shows it.
 */
export async function excludeStoredNoPriceTokens({ isNoPrice = isKnownNoPriceToken } = {}) {
    const { kept } = await getTokenExclusions();
    const noPrice = [];
    for (const entry of await getAllFungibleTokenEntries()) {
        if (!kept.includes(entry.contractId) && await isNoPrice(entry.contractId)) noPrice.push(entry);
    }
    return excludeNoPriceTokens(noPrice);
}

/**
 * Every token in the store with what the Excluded tokens page shows of it: the
 * balance over all accounts, why it is excluded, and whether any of it was ever
 * sent or swapped, in which case leaving it out changes profit and loss.
 *
 * @returns {Promise<Array<{contractId: string, symbol?: string, name: string,
 *   balance: bigint|null, decimals: number, excluded: boolean,
 *   reason: string|null, hasOutgoing: boolean}>>}
 */
export async function listTokensWithBalances() {
    const tokens = new Map();
    for (const account of await getAccounts()) {
        const latest = new Map();
        for (const tx of await getAllFungibleTokenTransactions(account)) {
            const { contract_id: contractId, symbol, decimals } = tx.ft ?? {};
            if (!contractId) continue;
            if (!tokens.has(contractId)) {
                tokens.set(contractId, { contractId, symbol, storedDecimals: decimals, balance: null, hasOutgoing: false });
            }
            if (BigInt(tx.delta_amount ?? 0) < 0n) tokens.get(contractId).hasOutgoing = true;
            if (tx.balance === undefined || tx.balance === null) continue;
            // Rows are stored newest first, so of two at one time the first counts.
            const time = BigInt(tx.block_timestamp ?? 0);
            if (!latest.has(contractId) || time > latest.get(contractId).time) latest.set(contractId, { time, balance: BigInt(tx.balance) });
        }
        for (const [contractId, { balance }] of latest) {
            const token = tokens.get(contractId);
            token.balance = (token.balance ?? 0n) + balance;
        }
    }
    const exclusions = await getTokenExclusions();
    // On the list with nothing in the store: still there to be taken off it.
    for (const { contractId, symbol } of exclusions.excluded) {
        if (contractId && !tokens.has(contractId)) {
            tokens.set(contractId, { contractId, symbol, balance: null, hasOutgoing: false });
        }
    }
    const excludedIds = await getExcludedTokenIds();
    return Promise.all([...tokens.values()].map(async ({ storedDecimals, ...token }) => {
        const excluded = excludedIds.has(token.contractId);
        const entry = exclusions.excluded.find(t => t.contractId ? t.contractId === token.contractId : t.symbol === token.symbol);
        return {
            ...token,
            name: await tokenName(token),
            decimals: await resolveDecimals(token.contractId, storedDecimals),
            excluded,
            reason: !excluded ? null : entry ? entry.reason ?? 'you' : 'web-address',
        };
    }));
}

/** The name the token gives itself, where the store only has one made from its contract. */
async function tokenName({ contractId, symbol }) {
    const own = await resolveSymbol(contractId);
    return resolveDisplaySymbol(contractId, own && own !== contractId ? own : symbol ?? contractId);
}

// What the Accounts page's buttons do, as functions: the page calls them, and so
// does the AI assistant once the user has approved, so the two cannot drift.

import { fetchTransactionsFromAccountingExport, getStoredRecordsForAccount, setUpdateTime, writeConfidentialIntentsHistory, reconcileStoredConfidentialBalances } from '../storage/domainobjectstore.js';
import { refreshStoredPriceHistories } from '../pricedata/pricedata.js';
import { excludeStoredNoPriceTokens } from '../yearreport/token-exclusions.js';
import { openConfidentialSession, fetchConfidentialHistory, fetchConfidentialBalances } from '../near/intentshistory.js';

/**
 * Each account's transaction history from the gateway's accounting export,
 * merged into the store, then the stored price histories brought up to date:
 * after the transactions, so prices are as current as what they value.
 *
 * The first account that fails stops it, unless `continueOnError`: then the rest
 * is still fetched, and `failed` and `pricesError` say what was not.
 */
export async function fetchAccountsFromExport(accounts, { onProgress = () => { }, onPriceProgress = () => { }, continueOnError = false } = {}) {
    const fetched = [];
    const failed = [];
    for (const account of accounts) {
        onProgress(`Downloading transaction history for ${account} from server...`);
        const recordsBefore = (await getStoredRecordsForAccount(account)).length;
        let result;
        try {
            result = await fetchTransactionsFromAccountingExport(account, { merge: true });
        } catch (e) {
            if (!continueOnError) throw e;
            failed.push({ account, error: e?.message ?? String(e) });
            continue;
        }
        await setUpdateTime(account, 'transactions');
        fetched.push({
            account,
            newTransactions: result.newTransactionsCount,
            newTokenTransactions: result.newFtTransactionsCount,
            // The two counts above are the whole export's; this one is what it
            // added to the store.
            newRecords: Math.max(0, (await getStoredRecordsForAccount(account)).length - recordsBefore),
            stakingPools: result.stakingPools?.length || 0,
            // NEAR rows the export holds twice: copies removed where the chain
            // or the owner decided, and groups still waiting for the owner.
            nearCopiesRemoved: result.nearCopies?.removed ?? 0,
            nearCopiesUndecided: result.nearCopies?.undecided ?? 0,
        });
    }
    try {
        await excludeStoredNoPriceTokens();
    } catch (e) {
        // The data is in; the list is only a matter of what is shown.
        console.error('Could not look for tokens without a price', e);
    }
    let prices = { updated: 0, failed: [] };
    let pricesError = null;
    try {
        prices = await refreshStoredPriceHistories(onPriceProgress);
    } catch (e) {
        if (!continueOnError) throw e;
        pricesError = e?.message ?? String(e);
    }
    return { fetched, failed, pricesUpdated: prices.updated, pricesFailed: prices.failed, pricesError };
}

/**
 * The confidential intents history of one account, which only that account can
 * read, so its wallet signs: then stored, and checked against the balances the
 * intents API reports, because a truncated fetch still adds up.
 */
export async function fetchConfidentialForAccount(account, { onProgress = () => { } } = {}) {
    onProgress(`Sign the message as ${account} to read its confidential history…`);
    const session = await openConfidentialSession(account);
    onProgress(`Fetching confidential intents history for ${account}…`);
    const items = await fetchConfidentialHistory(session);
    const { total, added, updated } = await writeConfidentialIntentsHistory(account, items);
    await setUpdateTime(account, 'confidential');
    onProgress('Reconciling against the confidential ledger…');
    const mismatches = await reconcileStoredConfidentialBalances(account, await fetchConfidentialBalances(session));
    return { fetched: items.length, total, added, updated, mismatches };
}

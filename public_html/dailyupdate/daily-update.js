// The daily routine as one run: get what other devices did, load transactions
// and prices, fetch confidential histories, and save for the other devices.

import { fetchAccountsFromExport, fetchConfidentialForAccount } from '../accounts/account-actions.js';
import { getAccountId, hasFreshToken } from '../arizgateway/arizgatewayaccess.js';
import { currentDek, hasPersistedDek } from '../arizgateway/encryptionkey.js';
import { fetchAccountingUpdatedAt } from '../near/accounting-export.js';
import { getAccounts, getStoredRecordsFileInfo, getUpdateTimes, hasStoredConfidentialHistory, hasStoredRecords } from '../storage/domainobjectstore.js';
import { ensureSignedIn, hasChangesFromOtherDevices, isSyncedDevice, syncWithGateway } from '../storage/sync-actions.js';

/**
 * What an update covers.
 *
 * Only what the user has set up before: loading an account for the first time
 * starts monitoring it, which is billed, and a first synchronize or a first
 * confidential fetch is a choice made on its own page.
 *
 * @returns {Promise<{accounts: string[], loaded: string[], notLoaded: string[], confidential: string[],
 *   synced: boolean, times: Object}>}
 */
export async function planDailyUpdate() {
    const accounts = (await getAccounts()).filter((account) => account?.trim());
    const loaded = [];
    const notLoaded = [];
    const confidential = [];
    for (const account of accounts) {
        (await hasStoredRecords(account) ? loaded : notLoaded).push(account);
        if (await hasStoredConfidentialHistory(account)) confidential.push(account);
    }
    return { accounts, loaded, notLoaded, confidential, synced: await isSyncedDevice(), times: await getUpdateTimes() };
}

/** How many times the wallet will ask for a signature, if nothing is skipped. */
export async function countSignatures({ confidential, synced }) {
    let signatures = confidential.length;
    if (!hasFreshToken()) signatures += 1;
    if (synced && !currentDek()) {
        const accountId = await getAccountId();
        // The key is unlocked by signing the same message twice.
        if (!accountId || !(await hasPersistedDek(accountId))) signatures += 2;
    }
    return signatures;
}

/**
 * Is there anything new to get? Asks the gateway without downloading, and
 * without the wallet: with no valid sign-in nothing is asked. Only about
 * accounts loaded before. What confidential accounts did cannot be known
 * without a signature, so it is not part of the answer.
 *
 * @returns {Promise<{otherDevices: boolean|null, newer: string[], unknown: string[]}|null>}
 *   `newer` are accounts the gateway has changed its data for since they were
 *   loaded, `unknown` those that gave no answer. Null when nothing was asked.
 */
export async function checkForNews({ loaded, synced }, {
    updatedAt = fetchAccountingUpdatedAt,
    storedUpdatedAt = async (account) => (await getStoredRecordsFileInfo(account))?.updatedAt,
    otherDevices = hasChangesFromOtherDevices,
} = {}) {
    if (!hasFreshToken()) return null;
    const newer = [];
    const unknown = [];
    const [changes] = await Promise.all([
        synced ? otherDevices().catch(() => null) : null,
        ...loaded.map(async (account) => {
            try {
                const [there, here] = await Promise.all([updatedAt(account), storedUpdatedAt(account)]);
                if (!there || !here) unknown.push(account);
                else if (Date.parse(there) > Date.parse(here)) newer.push(account);
            } catch {
                unknown.push(account);
            }
        }),
    ]);
    return { otherDevices: changes, newer, unknown };
}

const HOUR = 3_600_000;

/**
 * Are figures from `at` worth a reminder? From an earlier day, but not from
 * just before midnight: the gateway itself looks for news every eight hours.
 */
export function isFromEarlierDay(at, now = new Date()) {
    if (!at) return true;
    return new Date(at).toDateString() !== now.toDateString() && now - new Date(at) > 8 * HOUR;
}

/** The oldest time any part of the plan was updated; null if one has no time recorded. */
export function oldestUpdate(plan) {
    const all = updateTimes(plan);
    if (all.length === 0 || all.some((at) => !at)) return null;
    return all.reduce((oldest, at) => (at < oldest ? at : oldest));
}

/** When each part of the plan was last updated; undefined where not recorded. */
export function updateTimes({ loaded, confidential, times }) {
    return [
        ...loaded.map((account) => times[account]?.transactions),
        ...confidential.map((account) => times[account]?.confidential),
    ];
}

const defaultActions = { ensureSignedIn, syncWithGateway, fetchAccountsFromExport, fetchConfidentialForAccount, getUpdateTimes };

/**
 * The time another device fetched this account's confidential history, if the
 * sync just brought it in and it was today: then there is no need to sign for
 * it again here. Null otherwise.
 */
function fetchedElsewhereToday(before, after, now = new Date()) {
    if (!after || after === before) return null;
    return new Date(after).toDateString() === now.toDateString() ? after : null;
}

/**
 * Run the plan. A step that fails or is skipped does not stop the ones after
 * it, with one exception: nothing is saved to the store when getting the other
 * devices' changes did not work, since that is the same operation.
 * Only a failed sign-in stops everything, because every step needs it.
 *
 * @param {object} plan from planDailyUpdate
 * @param {object} callbacks
 * @param {(step: string, state: 'running'|'done'|'skipped'|'failed', detail?: object) => void} callbacks.onStep
 *   steps: `get`, `transactions`, `confidential:<account>`, `save`
 * @param {(account: string, number: number, total: number) => Promise<boolean>} callbacks.askToSign
 *   before the wallet opens for an account; false skips it
 */
export async function runDailyUpdate(plan, { onStep = () => { }, askToSign = async () => true } = {}, actions = defaultActions) {
    const step = async (name, run) => {
        onStep(name, 'running');
        try {
            const { state = 'done', ...detail } = await run();
            onStep(name, state, detail);
            return state;
        } catch (e) {
            console.error(`daily update: ${name}`, e);
            onStep(name, 'failed', { error: e?.message ?? String(e) });
            return 'failed';
        }
    };
    const sync = (name) => async () => {
        const { cancelled, autoResolved } = await actions.syncWithGateway({
            onProgress: (text) => onStep(name, 'running', { text }),
        });
        return cancelled ? { state: 'skipped' } : { merged: autoResolved.length };
    };

    await actions.ensureSignedIn();

    const received = plan.synced ? await step('get', sync('get')) : null;

    if (plan.loaded.length > 0) {
        await step('transactions', async () => {
            const { fetched, failed, pricesFailed, pricesError } =
                await actions.fetchAccountsFromExport(plan.loaded, {
                    continueOnError: true,
                    onProgress: (text) => onStep('transactions', 'running', { text }),
                    onPriceProgress: (done, total) => onStep('transactions', 'running', { text: `Prices ${done} of ${total}` }),
                });
            return {
                state: failed.length > 0 || pricesError ? 'failed' : 'done',
                newRecords: fetched.reduce((sum, { newRecords }) => sum + newRecords, 0),
                failed, pricesError, pricesFailed: pricesFailed.length,
            };
        });
    }

    const times = received === 'done' ? await actions.getUpdateTimes() : plan.times;
    const elsewhere = (account) => fetchedElsewhereToday(plan.times[account]?.confidential, times[account]?.confidential);
    const toSign = plan.confidential.filter((account) => !elsewhere(account));
    for (const account of plan.confidential) {
        if (elsewhere(account)) onStep(`confidential:${account}`, 'done', { elsewhere: elsewhere(account) });
    }
    for (const [i, account] of toSign.entries()) {
        await step(`confidential:${account}`, async () => {
            if (!(await askToSign(account, i + 1, toSign.length))) return { state: 'skipped' };
            const { added, updated, mismatches } = await actions.fetchConfidentialForAccount(account, {
                onProgress: (text) => onStep(`confidential:${account}`, 'running', { text }),
            });
            return { state: mismatches.length > 0 ? 'failed' : 'done', added, updated, mismatches };
        });
    }

    if (received === 'done') {
        await step('save', sync('save'));
    } else if (received) {
        onStep('save', 'skipped', { because: 'get' });
    }
}

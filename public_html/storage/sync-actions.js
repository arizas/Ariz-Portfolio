// Synchronizing with the encrypted store, as functions: the Storage page's
// button calls them, and so does the daily update on the front page.

import { exists, git_init, git_clone, configure_user, set_remote, sync, commit_all, readdir, push, restartGitWorker, gitWorkerControlled } from './gitstorage.js';
import { modal } from '../ui/modal.js';
import { getAccessToken, getAccountId, hasFreshToken, isSignedIn, loginToArizGateway } from '../arizgateway/arizgatewayaccess.js';
import { configureEgitKey, waitForController } from '../arizgateway/encryptedsync.js';
import { currentDek, persistCurrentDek, loadPersistedDek, storeVersion } from '../arizgateway/encryptionkey.js';

/**
 * The pre-signature explainer shown before the first key unlock of a session:
 * says WHY the wallet will prompt for the same message twice, and offers to
 * remember the unlocked key on this device (with the shared-computer caveat).
 * Resolves { proceed, remember }.
 */
export async function syncUnlockPrompt() {
    return modal(/*html*/`
    <h3>Unlock encrypted sync</h3>
    <p style="text-align:left">Synchronizing uses your master key, which your wallet unlocks by signing a fixed
        message. Your wallet will ask you to sign the <b>same message twice</b>: the second signature
        confirms your wallet signs deterministically, so the very same key can be unlocked again next
        time. If your gateway session has expired you may get one more sign-in prompt.</p>
    <p style="text-align:left"><label><input type="checkbox" id="rememberdekcheckbox" />
        Remember the unlocked key on this device &mdash; future syncs need no signatures.</label><br/>
        <small>Anyone with access to this browser profile could read the stored key.
        Do not enable this on a shared computer.</small></p>
    <p>
        <button data-result="cancel">Cancel</button>
        <button data-result="continue">Continue</button>
    </p>`, {
        cancel: () => ({ proceed: false }),
        continue: (root) => ({ proceed: true, remember: root.getElementById('rememberdekcheckbox').checked }),
    });
}

/**
 * Make sure the DEK is available before a sync, prompting only when a wallet
 * unlock (signatures) is actually about to happen: an in-memory or on-device
 * key skips the modal entirely.
 * Resolves { proceed, remember, prompted }.
 */
export async function ensureDekUnlockDecision(accountId) {
    if (currentDek() || (accountId && await loadPersistedDek(accountId))) {
        return { proceed: true, remember: false, prompted: false };
    }
    const choice = await syncUnlockPrompt();
    return { proceed: !!choice?.proceed, remember: !!choice?.remember, prompted: true };
}

/**
 * Prepare the sync remote: the virtual /egit/<account> remote answered by the
 * service worker, which is registered and given the key + a fresh bearer token
 * here (before EVERY sync: the SW keeps its config in memory only and the
 * token expires). Encrypted sync is the ONLY sync — plaintext /git hosting is
 * retired (410 on the gateway). A git worker created before the SW claimed the
 * page is not intercepted (a claim() covers the page, not already-running
 * workers), so it is restarted — gitstorage tracks control at worker creation.
 */
export async function prepareSyncRemote() {
    const { remoteUrl } = await configureEgitKey();
    if (!gitWorkerControlled()) {
        await waitForController();
        await restartGitWorker();
    }
    return remoteUrl;
}

/** Signed in, with a token the gateway accepts: asks the wallet only when it has to. */
export async function ensureSignedIn() {
    if (!(await isSignedIn())) {
        await loginToArizGateway();
    }
    return getAccessToken();
}

/** Has this device synchronized (or cloned) the store before? */
export async function isSyncedDevice() {
    return exists('.git');
}

const SYNCED_VERSION_KEY = 'ariz_synced_store_version';

/** Remember which version of the store this device now has. */
async function rememberStoreVersion() {
    // Not knowing it only means the next check cannot tell.
    localStorage.removeItem(SYNCED_VERSION_KEY);
    try {
        const version = await storeVersion();
        if (version) localStorage.setItem(SYNCED_VERSION_KEY, version);
    } catch (e) {
        console.warn('could not read the store version', e);
    }
}

/**
 * Has another device saved anything since this one synchronized? Null when that
 * is not known. Never asks the wallet.
 */
export async function hasChangesFromOtherDevices() {
    const synced = localStorage.getItem(SYNCED_VERSION_KEY);
    if (!synced || !hasFreshToken()) return null;
    const version = await storeVersion();
    return version ? version !== synced : null;
}

/**
 * One synchronize: sign in, unlock the key, then commit, fetch, merge and
 * push - or clone, on a device with nothing in it.
 *
 * @param {object} [options]
 * @param {(text: string) => void} [options.onProgress] what it is doing. git
 *   says nothing until the gateway has answered, so the wait is named here.
 * @returns {Promise<{cancelled: boolean, autoResolved: string[]}>} `cancelled`
 *   when the user declined to unlock the key: nothing was sent or fetched.
 *   `autoResolved` are the paths changed on two devices, and merged.
 */
export async function syncWithGateway({ onProgress = () => { } } = {}) {
    onProgress('Signing in to the gateway…');
    const accessToken = await ensureSignedIn();
    const accountId = await getAccountId();
    // First unlock of a session: explain the double signature before the
    // wallet starts prompting, and offer to remember the key on this device.
    // Skipped when the key is already in memory or stored (then there is
    // nothing to sign).
    const unlock = await ensureDekUnlockDecision(accountId);
    if (!unlock.proceed) return { cancelled: true, autoResolved: [] };
    // Resolve the remote (and prepare the service worker for encrypted sync)
    // before configuring the worker: a first-time registration restarts the
    // git worker.
    onProgress('Preparing encrypted sync…');
    const url = await prepareSyncRemote();
    if (unlock.remember && accountId) {
        // The unlock succeeded (prepareSyncRemote obtained the DEK) - store it
        // now, as the user asked.
        await persistCurrentDek(accountId);
    }
    // Configure the worker's user + bearer token (needed before any network
    // op). git config user.* is best-effort here if there is no repo yet, so
    // it's re-applied once a repo exists below.
    const setUser = () => configure_user({ accessToken, username: accountId, useremail: accountId });
    await setUser();

    let autoResolved = [];
    if (!(await exists('.git'))) {
        if ((await readdir('.')).length === 2) {
            // empty local store -> clone the existing repo from the gateway
            onProgress('Waiting for the gateway to send your data. The first answer can take a while…');
            await git_clone(url);
            onProgress('Your data has arrived. Finishing…');
            await setUser();
        } else {
            // existing data, never a repo -> init, commit and first push
            onProgress('Saving your data for the first time…');
            await git_init();
            await setUser();
            await set_remote(url);
            await commit_all();
            await push();
        }
    } else {
        await set_remote(url);
        await commit_all();
        onProgress('Exchanging changes with the gateway. The first answer can take a while…');
        autoResolved = (await sync()).autoResolved;
    }
    await rememberStoreVersion();
    return { cancelled: false, autoResolved };
}

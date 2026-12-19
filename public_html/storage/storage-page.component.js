import { delete_local, exportAndDownloadZip } from './gitstorage.js';
import { syncWithGateway } from './sync-actions.js';
import wasmgitComponentHtml from './storage-page.component.html.js';
import { modalAlert } from '../ui/modal.js';
import { setProgressbarValue } from '../ui/progress-bar.js';
import { getAccessToken, getAccountId, requireWalletAccount, arizgatewayhost } from '../arizgateway/arizgatewayaccess.js';
import {
    obtainDek, currentDekHex, enrollWithExportedKey, NeedsEnrollmentError,
    hasPersistedDek, forgetPersistedDek,
} from '../arizgateway/encryptionkey.js';

// CLI for the encrypted store: the git-remote-egit helper (bin of the
// encrypted-git-storage package) reads the master key from EGIT_KEY and sends
// EGIT_AUTH as the Authorization header on every store request. The command
// embeds both — the key never reaches the server, but treat the command as a
// secret.
export const egitCloneCommand = (keyHex, token) =>
    `EGIT_KEY=${keyHex} EGIT_AUTH="Bearer ${token}" git clone "egit::${arizgatewayhost}/store/me" portfolio`;

// Configure an EXISTING local repo instead of cloning: adds (or repoints) an
// `ariz` remote and stores the credentials in the repo's .git/config, where
// git-remote-egit (>= 0.1.5) reads them when EGIT_KEY/EGIT_AUTH are not set —
// after this, plain `git pull ariz master` works. The key stays valid; the
// bearer token expires after ~1h, so re-copy and rerun to refresh it. Same
// secrecy caveat as the clone command: .git/config then holds your key.
export const egitRemoteCommand = (keyHex, token) =>
    `git remote add ariz "egit::${arizgatewayhost}/store/me" 2>/dev/null`
    + ` || git remote set-url ariz "egit::${arizgatewayhost}/store/me";`
    + ` git config egit.key ${keyHex} && git config egit.auth "Bearer ${token}"`;

customElements.define('storage-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.readyPromise = this.loadHTML();
        }

        async loadHTML() {
            this.shadowRoot.innerHTML = wasmgitComponentHtml;
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));

            this.accountSpan = this.shadowRoot.getElementById('gatewayaccountspan');
            this.refreshAccount();

            this.shadowRoot.getElementById('downloadzipbutton')
                .addEventListener('click', () => exportAndDownloadZip());

            this.deletelocaldatabutton = this.shadowRoot.getElementById('deletelocaldatabutton');
            this.deletelocaldatabutton.addEventListener('click', async () => {
                this.deletelocaldatabutton.disabled = true;
                await delete_local();
                location.reload();
            });

            this.syncbutton = this.shadowRoot.getElementById('syncbutton');
            this.syncbutton.addEventListener('click', () => this.synchronize());

            this.shadowRoot.getElementById('exportkeybutton')
                .addEventListener('click', () => this.exportKey());
            this.shadowRoot.getElementById('importkeybutton')
                .addEventListener('click', () => this.importKey());
            this.shadowRoot.getElementById('copyegitclonebutton')
                .addEventListener('click', () => this.copyEgitCloneCommand());
            this.shadowRoot.getElementById('copyegitremotebutton')
                .addEventListener('click', () => this.copyEgitRemoteCommand());
            this.shadowRoot.getElementById('forgetkeybutton')
                .addEventListener('click', () => this.forgetStoredKey());
            this.refreshStoredKeyStatus();

            return this.shadowRoot;
        }

        /** Show the "key stored on this device" line only when one is stored. */
        async refreshStoredKeyStatus() {
            let stored = false;
            try {
                const accountId = await getAccountId();
                stored = accountId ? await hasPersistedDek(accountId) : false;
            } catch { /* not signed in */ }
            this.shadowRoot.getElementById('storedkeystatus').style.display = stored ? '' : 'none';
        }

        async forgetStoredKey() {
            try {
                const accountId = await getAccountId();
                if (accountId) await forgetPersistedDek(accountId);
            } finally {
                await this.refreshStoredKeyStatus();
            }
        }

        async exportKey() {
            try {
                await this.requireWallet();
                await obtainDek();
                const keyHex = currentDekHex();
                this.shadowRoot.getElementById('exportedkey').textContent = keyHex;
                try { await navigator.clipboard.writeText(keyHex); } catch { /* shown for manual copy */ }
            } catch (e) {
                console.error(e);
                await modalAlert(e instanceof NeedsEnrollmentError ? 'This device needs your exported key' : 'Could not export the key', e.message ?? e);
            }
        }

        async importKey() {
            const input = this.shadowRoot.getElementById('importkeyinput');
            try {
                await this.requireWallet();
                await enrollWithExportedKey(input.value);
                input.value = '';
                await modalAlert('Key imported',
                    'This wallet key is now enrolled: from now on it unlocks the encrypted store by signing, without the exported key.');
            } catch (e) {
                console.error(e);
                await modalAlert('Could not import the key', e.message ?? e);
            }
        }

        async copyEgitCloneCommand() {
            try {
                await this.requireWallet();
                await obtainDek();
                const cmd = egitCloneCommand(currentDekHex(), await getAccessToken());
                this.shadowRoot.getElementById('egitclonecmd').textContent = cmd;
                try { await navigator.clipboard.writeText(cmd); } catch { /* shown for manual copy */ }
            } catch (e) {
                console.error(e);
                await modalAlert(e instanceof NeedsEnrollmentError ? 'This device needs your exported key' : 'Could not generate the command', e.message ?? e);
            }
        }

        async copyEgitRemoteCommand() {
            try {
                await this.requireWallet();
                await obtainDek();
                const cmd = egitRemoteCommand(currentDekHex(), await getAccessToken());
                this.shadowRoot.getElementById('egitremotecmd').textContent = cmd;
                try { await navigator.clipboard.writeText(cmd); } catch { /* shown for manual copy */ }
            } catch (e) {
                console.error(e);
                await modalAlert(e instanceof NeedsEnrollmentError ? 'This device needs your exported key' : 'Could not generate the command', e.message ?? e);
            }
        }

        async refreshAccount() {
            let accountId = null;
            try { accountId = await getAccountId(); } catch { /* not signed in */ }
            this.accountSpan.innerText = accountId || '(not signed in)';
        }

        // The encrypted-sync features sign with the WALLET; a fresh cached
        // token is not enough (it outlives the wallet session). Reconnects
        // via the wallet dialog when needed, then syncs the account display.
        async requireWallet() {
            await requireWalletAccount();
            await this.refreshAccount();
        }

        dispatchSyncEvent() {
            this.dispatchEvent(new Event('sync'));
        }

        /**
         * Say what the sync had to merge. Changing the same files on two devices
         * is normal here and needs no decision from the user - but silently
         * rewriting their files would not be honest either, so the count is
         * shown and the paths go to the console.
         */
        reportAutoResolved(autoResolved = []) {
            const status = this.shadowRoot.getElementById('syncstatus');
            if (autoResolved.length === 0) {
                status.style.display = 'none';
                return;
            }
            console.log('sync merged changes from another device in:', autoResolved);
            status.querySelector('small').innerText =
                `Merged changes made on another device in ${autoResolved.length} file(s).`;
            status.style.display = '';
        }

        async synchronize() {
            setProgressbarValue('indeterminate', 'syncing with the Ariz gateway');
            this.syncbutton.disabled = true;
            try {
                const result = await syncWithGateway({
                    onProgress: (text) => setProgressbarValue('indeterminate', text),
                });
                if (result.cancelled) return;
                this.reportAutoResolved(result.autoResolved);
                this.dispatchSyncEvent();
            } catch (e) {
                console.error(e);
                await modalAlert('Error syncing with the Ariz gateway', e);
            } finally {
                setProgressbarValue(null);
                this.syncbutton.disabled = false;
                await this.refreshAccount();
                await this.refreshStoredKeyStatus();
            }
        }
    });

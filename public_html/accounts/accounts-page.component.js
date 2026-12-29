import { setProgressbarValue } from '../ui/progress-bar.js';
import { fetchAccountsFromExport, fetchConfidentialForAccount } from './account-actions.js';
import accountsPageComponentHtml from './accounts-page.component.html.js';
import { modalAlert } from '../ui/modal.js';
import { escapeHtml } from '../util/escape-html.js';
import { safeTokenName } from '../util/token-name.js';
import { accountsconfigfile, getAccounts, setAccounts } from '../storage/domainobjectstore.js';
import { exists } from '../storage/gitstorage.js';
// Static imports on purpose — a dynamic import() breaks the single-file dist
// (see the dist guard in playwright_tests/tests/wasmgit.spec.js).
import { ConfidentialHistoryUnavailableError } from '../near/intentshistory.js';

/** Raw integer units as a decimal string, for a human-readable mismatch report. */
function formatRawAmount(raw, decimals) {
    if (decimals === undefined) return String(raw);
    const negative = raw < 0n;
    const digits = (negative ? -raw : raw).toString().padStart(decimals + 1, '0');
    const whole = digits.slice(0, digits.length - decimals);
    const fraction = decimals > 0 ? `.${digits.slice(digits.length - decimals)}` : '';
    return `${negative ? '-' : ''}${whole}${fraction}`;
}

customElements.define('accounts-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.readyPromise = this.loadHTML();
        }

        async loadHTML() {
            this.shadowRoot.innerHTML = accountsPageComponentHtml;
            this.accountsTable = this.shadowRoot.querySelector('#accountsTable');

            this.shadowRoot.querySelector('#addAccountButton').onclick = async () => {
                this.addAccountRow();
                await this.storeAccounts();
            };
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));

            this.shadowRoot.getElementById('loadfromexportbutton').addEventListener('click', async () => {
                try {
                    const result = await fetchAccountsFromExport(this.getAccounts(), {
                        onProgress: (message) => setProgressbarValue('indeterminate', message),
                        onPriceProgress: (done, total, token, currency) =>
                            setProgressbarValue(total ? done / total : 'indeterminate',
                                token ? `Updating prices: ${safeTokenName(token)} in ${currency.toUpperCase()} (${done + 1} of ${total})` : 'Updating prices'),
                    });
                    for (const fetched of result.fetched) {
                        console.log(`Loaded ${fetched.newTransactions} NEAR transactions, ${fetched.newTokenTransactions} token transactions and staking data for ${fetched.stakingPools} pools for ${fetched.account}`);
                    }
                    console.log(`Updated ${result.pricesUpdated} price histories from server`);
                    if (result.pricesFailed.length) {
                        console.warn('Price histories that could not be updated', result.pricesFailed);
                    }
                    setProgressbarValue(null);
                } catch (e) {
                    setProgressbarValue(null);
                    modalAlert('Error fetching from accounting export', e.message);
                    console.error('Error:', e);
                }

                this.dispatchChangeEvent();
            });

            if (await exists(accountsconfigfile)) {
                this.setAccounts(await getAccounts());
            }
            return this.shadowRoot;
        }

        dispatchChangeEvent() {
            this.dispatchEvent(new Event('change'));
        }

        addAccountRow(accountname) {
            const accountRowTemplate = this.shadowRoot.querySelector('#accountRowTemplate');
            this.accountsTable.appendChild(accountRowTemplate.content.cloneNode(true));
            const accountsRow = this.accountsTable.lastElementChild;
            const accountNameInput = accountsRow.querySelector('.accountname');
            if (accountname) {
                accountNameInput.value = accountname;
            }
            accountNameInput.addEventListener('change', async () => {
                await this.storeAccounts();
                this.dispatchChangeEvent();
            });
            accountsRow.querySelector('.fetchConfidentialButton').onclick = () =>
                this.fetchConfidentialForAccount(accountNameInput.value.trim());
            accountsRow.querySelector('.removeAccountButton').onclick = async () => {
                accountsRow.remove();
                await this.storeAccounts();
            };
        }

        /**
         * Fetch the confidential NEAR Intents history for one account row.
         * The 1Click API only reveals the SIGNING account's confidential
         * ledger, so the row's account signs — through the signed-in wallet
         * when that is the row's account, otherwise through a wallet picker
         * that leaves the signed-in account as it is. One signature per fetch;
         * no 1Click session is kept. The result is stored client-side only
         * (the user's git repository; it leaves the device solely via the
         * encrypted store sync).
         */
        async fetchConfidentialForAccount(account) {
            try {
                if (!account) return;
                // Proves the stored history is complete before trusting the
                // numbers it produces — a truncated fetch still adds up.
                const { fetched, total, added, updated, mismatches } = await fetchConfidentialForAccount(account, {
                    onProgress: (message) => setProgressbarValue('indeterminate', message),
                });
                setProgressbarValue(null);

                // modalAlert renders its content as HTML, and symbols come
                // from the intents token API — escape every interpolated value.
                const summary = `${fetched} item(s) fetched, ${added} new and ${updated} updated — `
                    + `${total} stored for ${escapeHtml(account)}, in your repository only, `
                    + `never on the gateway.`;
                if (mismatches.length > 0) {
                    await modalAlert('Confidential history stored, but it does not add up',
                        `${summary}<br><br>The balances derived from that history disagree with the ones `
                        + `the intents API reports, which means the stored history is incomplete:<br><br>`
                        + mismatches.map((m) => `${escapeHtml(m.symbol ?? m.assetId)}: `
                            + `derived ${formatRawAmount(m.derived, m.decimals)}, `
                            + `actual ${formatRawAmount(m.actual, m.decimals)}`).join('<br>')
                        + `<br><br>Nothing was deleted — the store only ever merges. Fetch again, and `
                        + `report this if it persists.`, { html: true });
                } else {
                    await modalAlert('Confidential history fetched',
                        `${summary}<br><br>Derived balances match the intents API exactly.`, { html: true });
                }
                this.dispatchChangeEvent();
            } catch (e) {
                setProgressbarValue(null);
                console.error(e);
                await modalAlert(
                    e instanceof ConfidentialHistoryUnavailableError
                        ? 'Confidential history not available'
                        : 'Could not fetch confidential history',
                    e.message ?? e);
            }
        }

        setAccounts(accountsArray) {
            this.accountsTable.replaceChildren([]);
            accountsArray.forEach(accountname => this.addAccountRow(accountname));
        }

        getAccounts() {
            return Array.from(this.accountsTable.querySelectorAll('.accountname')).map(e => e.value);
        }

        async storeAccounts() {
            await setAccounts(this.getAccounts());
        }
    });

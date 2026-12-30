import { requireHomeCurrency, wireHomeCurrencyLink } from '../homecurrency/home-currency.js';
import html from './yearreport-page.component.html.js';
import { getAllFungibleTokenEntries, getExcludedTokenIds, getHomeCurrency } from '../storage/domainobjectstore.js';
import { excludeNoPriceTokens } from './token-exclusions.js';
import { ALL_TOKENS } from './all-tokens-daily.js';
import { resolveDisplaySymbol } from '../near/intents-tokens.js';
import { renderMonthPeriodReportTable, getNumberFormatter, getAmountFormatter } from './yearreport-table-renderer.js';
import { escapeHtml, escapeUrlComponent } from '../util/escape-html.js';
import { safeTokenName } from '../util/token-name.js';
import { sizeToViewportBottom, onViewportLayoutChange } from '../ui/viewport-table-sizer.js';

// The attached deposit is yoctoNEAR, as a decimal string too long for a Number
// to hold exactly. This used to go through a `nearApi` global that is not
// defined anywhere in this app, so every click on the transactions button threw
// before it drew a row.
/**
 * A daily balance snapshot from the accounting export, not a transaction: it
 * carries a synthetic `block-<height>` hash — which links nowhere on an explorer
 * — and moves nothing.
 */
export function isBalanceMarker(tx) {
    const movedNothing = Number(tx?.visibleChangedBalance ?? 0) === 0
        && (tx?.delta_amount === undefined || Number(tx.delta_amount) === 0);
    return movedNothing && typeof tx?.hash === 'string' && tx.hash.startsWith('block-');
}

export function formatAttachedDeposit(yocto) {
    if (yocto === undefined || yocto === null || yocto === '') return '';
    let digits;
    try {
        digits = BigInt(yocto).toString();
    } catch {
        return '';
    }
    const padded = digits.padStart(25, '0');
    const whole = padded.slice(0, -24).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    const fraction = padded.slice(-24).replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}

// Whether this device shows the report in the home currency. On until turned
// off: without a currency there is no profit and loss.
const SHOW_CURRENCY_KEY = 'yearreport_show_currency';

/** Stops a render whose settings have changed since it started. */
class SupersededError extends Error { }

customElements.define('year-report-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.readyPromise = this.loadHTML();
        }

        async loadHTML() {
            this.shadowRoot.innerHTML = html;
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));

            this.year = new Date().getFullYear();
            this.yearSelect = this.shadowRoot.querySelector('#yearselect');
            for (let year = this.year; year >= 2020; year--) {
                const yearOption = document.createElement('option');
                yearOption.value = year;
                yearOption.textContent = `${year}`;
                if (year === this.year) {
                    yearOption.selected = true;
                }
                this.yearSelect.appendChild(yearOption);
            }
            this.yearSelect.addEventListener('change', () => {
                this.year = parseInt(this.yearSelect.value);
                this.refreshView()
            });
            this.month = 0;
            this.monthSelect = this.shadowRoot.querySelector('#monthselect');
            for (let month = 0; month < 12; month++) {
                const monthOption = document.createElement('option');
                monthOption.value = month;
                monthOption.textContent = `${new Date(2020,month,1).toLocaleDateString('en-US', {month: 'long'})}`;
                if (month === this.month) {
                    monthOption.selected = true;
                }
                this.monthSelect.appendChild(monthOption);
            }
            this.monthSelect.addEventListener('change', () => {
                this.month = parseInt(this.monthSelect.value);
                this.refreshView()
            });
            const periodLengthMonthsInput = this.shadowRoot.querySelector('#periodlengthmonths');
            this.periodLengthMonths = parseInt(periodLengthMonthsInput.value);
            periodLengthMonthsInput.addEventListener('change', () => {
                this.periodLengthMonths = parseInt(periodLengthMonthsInput.value);
                this.refreshView()
            });

            const tokenselect = this.shadowRoot.querySelector('#tokenselect');
            const tokenEntries = await getAllFungibleTokenEntries();
            this.tokenEntries = tokenEntries;
            // The other side of a swap can be one, and is not named then.
            this.excludedTokenIds = await getExcludedTokenIds();
            this.displaySymbols = new Map();
            for (const entry of tokenEntries) {
                const symboloption = document.createElement('option');
                // Use contract_id as value to ensure uniqueness
                symboloption.value = entry.contractId;
                // Display with network info for intents tokens
                symboloption.text = await resolveDisplaySymbol(entry.contractId, entry.symbol);
                // Two contracts can share a symbol — NPRO and wNEAR each exist
                // natively and inside intents. Combined, they would appear twice
                // under one name; this is the name the selector already gives them.
                this.displaySymbols.set(entry.contractId, symboloption.text);
                tokenselect.appendChild(symboloption);
            }

            this.homeCurrency = await getHomeCurrency();
            this.showCurrency = this.shadowRoot.querySelector('#showcurrency');
            this.showCurrency.addEventListener('change', () => {
                localStorage.setItem(SHOW_CURRENCY_KEY, this.showCurrency.checked ? 'on' : 'off');
                this.applySettings();
            });
            tokenselect.addEventListener('change', () => this.applySettings());
            wireHomeCurrencyLink(this.shadowRoot.querySelector('#homecurrencylink'));
            this.tokenSelect = tokenselect;
            this.shadowRoot.querySelector('#excludedtokenslink').addEventListener('click', (evt) => {
                if (!window.goToPage) return;
                evt.preventDefault();
                window.goToPage('excluded-tokens');
            });
            this.applySettings();
            // The report without values is there meanwhile.
            if (!this.homeCurrency) {
                requireHomeCurrency(this.shadowRoot.querySelector('#homecurrencysetup')).then((currency) => {
                    this.homeCurrency = currency;
                    this.applySettings();
                });
            }

            this.shadowRoot.querySelector('#print_current_token_button').addEventListener('click', () => {
                window.open(`year-report-print?token=${encodeURIComponent(this.token)}&year=${this.year}&month=${this.month}&nummonths=${this.periodLengthMonths}&currency=${this.convertToCurrency}`);
            });
            this.shadowRoot.querySelector('#print_all_tokens_button').addEventListener('click', () => {
                window.open(`yearsummary-alltokens-print?year=${this.year}&month=${this.month}&nummonths=${this.periodLengthMonths}&currency=${this.homeCurrency ?? ''}`);
            });
            this.transactionsModalElement = this.shadowRoot.querySelector('#show_transactions_modal');
            this.showTransactionsModal = new bootstrap.Modal(this.transactionsModalElement);

            return this.shadowRoot;
        }

        connectedCallback() {
            // Safe to run twice: custom elements get this on every insertion.
            this._viewportLayout ??= onViewportLayoutChange(() => this._sizeTableViewport());
        }

        disconnectedCallback() {
            this._viewportLayout?.stop();
            this._viewportLayout = undefined;
        }

        /**
         * Keep the daily-balance table filling the screen below its own top
         * edge — including after a rotation, which a height computed once at
         * render time does not survive.
         *
         * Addressed by id, not by class: the transaction modal injects a second
         * `.table-responsive` into this same shadow root.
         */
        _sizeTableViewport() {
            sizeToViewportBottom(this.shadowRoot.querySelector('#dailybalancescontainer'),
                { hasContent: this.shadowRoot.querySelector('#dailybalancestable')?.childElementCount > 0 });
        }

        /**
         * Show what the token list and the switch say. Every token together is
         * always in the home currency, since amounts of different tokens cannot
         * be added: the switch is locked on then, and gets the owner's own
         * choice back with the next single token.
         */
        applySettings() {
            const token = this.tokenSelect.value;
            const allTokens = token === ALL_TOKENS;
            const show = !!this.homeCurrency && (allTokens || localStorage.getItem(SHOW_CURRENCY_KEY) !== 'off');
            this.showCurrency.checked = show;
            this.showCurrency.disabled = allTokens || !this.homeCurrency;
            this.showCurrency.title = allTokens ? 'All tokens can only be added together in a currency' : '';
            if (this.homeCurrency) {
                this.shadowRoot.querySelector('#homecurrencyname').textContent = this.homeCurrency.toUpperCase();
            }
            return this.updateView(show ? this.homeCurrency : '', 2, token);
        }

        async updateView(convertToCurrency, numDecimals, token) {
            this.convertToCurrency = convertToCurrency;
            this.numDecimals = numDecimals;
            this.token = token;
            await this.refreshView();
        }

        /**
         * What a day was made of. With one token that is the transactions; with
         * every token it is also which tokens made up the day's figures, because
         * the whole point of the combined row is being able to take it apart.
         */
        transactionsModalBody({ transactions, decimalConversionValue, allTokens, tokenBreakdown, flows }) {
            const formatNumber = allTokens ? getAmountFormatter() : getNumberFormatter(this.convertToCurrency);
            // A token's symbol is whoever minted it writing whatever they like,
            // and it reaches this modal even for tokens with no price at all —
            // the transactions are collected before the never-priced check. The
            // table beside this one builds the same strings as text nodes for
            // exactly that reason; here they become markup, so they are escaped.
            const label = (t) => escapeHtml(this.displaySymbols?.get(t.token) ?? safeTokenName(t.symbol));

            const all = [...(transactions ?? [])]
                .sort((a, b) => Number(BigInt(a.block_timestamp) - BigInt(b.block_timestamp)));
            // The accounting export emits a daily balance marker per account per
            // token, with a synthetic hash and nothing moved. In a list meant to
            // show what happened on a day they are noise with a dead link — but
            // they are counted, so the list is not quietly shorter than the data.
            const sorted = all.filter(tx => !isBalanceMarker(tx));
            const markers = all.length - sorted.length;

            // The row says what crossed the portfolio's edge; this table says what
            // each token did. They differ by the swaps, and the difference is the
            // whole reason someone opens this — so it is stated, not left to be
            // worked out from two sets of numbers.
            const reconcile = allTokens && flows ? `
                <p class="small mb-2">
                    Crossing the portfolio's edge this day:
                    <strong>${formatNumber(flows.deposit)}</strong> in,
                    <strong>${formatNumber(flows.withdrawal)}</strong> out.
                    ${flows.internalCount ? `${flows.internalCount} swap${flows.internalCount === 1 ? '' : 's'}
                        moved about ${formatNumber(flows.internalValue)} between your own tokens and count as neither.` : ''}
                    ${flows.transferCount ? `${flows.transferCount} move${flows.transferCount === 1 ? '' : 's'}
                        of about ${formatNumber(flows.transferValue)} went between your own buckets — native, intents,
                        confidential — and count as neither.` : ''}
                    ${flows.ambiguous?.length ? `<span class="text-warning">${flows.ambiguous.length}
                        moved value both ways without the sides matching, so ${flows.ambiguous.length === 1 ? 'it is' : 'they are'}
                        counted as crossing — worth checking.</span>` : ''}
                </p>
                <p class="text-muted small mb-2">Per token below, every arrival is a deposit and every
                    departure a withdrawal, including both sides of a swap.
                    Amounts in ${(this.convertToCurrency || '').toUpperCase()}.</p>` : '';

            const breakdown = allTokens && tokenBreakdown?.length ? `
                <table class="table table-sm table-dark">
                <thead><th>Token</th><th>Received</th><th>Deposit</th><th>Withdrawal</th><th>Expense</th><th>Reward</th><th>Profit</th><th>Loss</th></thead>
                <tbody>
                ${tokenBreakdown.map(t => `<tr>
                    <td>${label(t)}${t.priced === false ? ' <span class="text-warning">(no price)</span>' : ''}</td>
                    <td>${formatNumber(t.received)}</td>
                    <td>${formatNumber(t.deposit)}</td>
                    <td>${formatNumber(t.withdrawal)}</td>
                    <td>${formatNumber(t.expense)}</td>
                    <td>${formatNumber(t.stakingReward)}</td>
                    <td>${formatNumber(t.profit ?? 0)}</td>
                    <td>${formatNumber(t.loss ?? 0)}</td>
                </tr>`).join('')}
                </tbody>
                </table>` : '';

            // Where the day's profit came from. Each disposal names the lot it
            // consumed — when it was acquired and at what price — against what
            // it fetched, and how that exit value was decided: a swap is valued
            // on the leg that can be trusted (see swap-legs.js), everything
            // else at the day's close. Without this the profit column is a
            // number with no way to check it.
            const units = (r, t) => Number(r.amount) * (t.decimalConversionValue ?? 1);
            const formatUnits = (n) => Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(n);
            const valuedBy = (r) => {
                const by = r.swap?.valuedBy;
                const who = (r.swap?.authority ?? []).map((name, i) =>
                    this.excludedTokenIds?.has(r.swap.authorityTokens?.[i]) ? 'excluded token' : escapeHtml(safeTokenName(name))).join(', ');
                if (by === 'fiat') return `the venue's fiat mark${who ? ` for ${who}` : ''}`;
                if (by === 'stablecoin') return `the ${who} leg of the swap`;
                if (by === 'destination') return `the ${who} received`;
                if (by === 'source') return `the ${who} given, at its close`;
                return "the day's close";
            };
            const realized = allTokens ? (tokenBreakdown ?? []).flatMap(t => (t.realizations ?? []).map(r => ({ t, r }))) : [];
            const realizations = realized.length ? `
                <p class="small mb-1">Realized this day — the lot each disposal consumed, its entry price, and what it fetched:</p>
                <div class="table-responsive">
                <table class="table table-sm table-dark">
                <thead><th>Token</th><th>Sold</th><th>Acquired</th><th>Entry / unit</th><th>Exit / unit</th><th>Cost</th><th>Proceeds</th><th>Profit</th><th>Loss</th><th>Exit valued by</th></thead>
                <tbody>
                ${realized.map(({ t, r }) => {
                    const u = units(r, t);
                    return `<tr>
                    <td>${label(t)}</td>
                    <td>${formatUnits(u)}</td>
                    <td>${escapeHtml(r.position?.date ?? '')}</td>
                    <td>${u > 0 ? formatNumber(r.initialConvertedValue / u) : ''}</td>
                    <td>${formatNumber(r.conversionRate)}</td>
                    <td>${formatNumber(r.initialConvertedValue)}</td>
                    <td>${formatNumber(r.convertedValue)}</td>
                    <td>${formatNumber(r.profit)}</td>
                    <td>${formatNumber(r.loss)}</td>
                    <td>${valuedBy(r)}</td>
                </tr>`; }).join('')}
                </tbody>
                </table>
                </div>` : '';

            // A transaction is shaped by which ledger it came from: native NEAR
            // rows name a signer and a receiver, fungible token rows name your
            // account and the counterparty. Combined, that has to be decided per
            // transaction rather than once for the whole table.
            const isFungible = (tx) => allTokens ? !!tx.token : !!this.token;
            const decimalsFor = (tx) => allTokens ? (tx.decimalConversionValue ?? 1) : decimalConversionValue;

            return `
                ${reconcile}
                ${breakdown}
                ${realizations}
                <div class="table-responsive">
                    <table class="table table-sm table-dark">
                    <thead>
                        <th>Time</th>
                        ${allTokens ? '<th>Token</th>' : ''}
                        <th>Counterparty</th>
                        <th>Account</th>
                        <th>Changed balance</th>
                        <th>Attached deposit</th>
                        <th></th>
                    </thead>
                    <tbody>
                    ${sorted.map(tx => `<tr>
                        <td>${new Date(Number(BigInt(tx.block_timestamp) / 1_000_000n)).toJSON().substring('yyyy-MM-dd '.length)}</td>
                        ${allTokens ? `<td>${label(tx)}</td>` : ''}
${isFungible(tx) ? `<td>${escapeHtml(tx.involved_account_id ?? '')}</td><td>${escapeHtml(tx.account_id ?? tx.affected_account_id ?? '')}</td><td>${tx.delta_amount * decimalsFor(tx)}</td>` :
                    `<td>${escapeHtml(tx.signer_id)}</td><td>${escapeHtml(tx.receiver_id)}</td><td>${tx.visibleChangedBalance}</td>`}
<td>${formatAttachedDeposit(tx.args?.deposit)}</td>
<td><a class="btn btn-light" target="_blank" href="https://nearblocks.io/txns/${escapeUrlComponent(tx.hash)}">&#128194;</a></td>
</tr>`).join('')}
                    </tbody>
                    </table>
                    </div>
                    ${markers ? `<p class="text-muted small mb-0">${markers} daily balance marker${markers === 1 ? '' : 's'} not shown — they record a balance, they do not move anything.</p>` : ''}
                `;
        }

        /**
         * Exclude the tokens the price service knows have no price, so the next
         * report does not read them at all. Only that answer: a token merely
         * unpriced this period may be one not yet listed. Returns the contract
         * ids now excluded, which the report then does not name either.
         */
        async excludeNoMarketTokens(neverPriced) {
            const noMarket = neverPriced.filter(t => t.noMarket).map(t => ({ contractId: t.token, symbol: t.symbol }));
            const added = new Set((await excludeNoPriceTokens(noMarket)).map(t => t.contractId));
            this.tokenEntries = this.tokenEntries.filter(entry => !added.has(entry.contractId));
            for (const option of [...this.tokenSelect.options]) {
                if (added.has(option.value)) option.remove();
            }
            return added;
        }

        /**
         * One render at a time, the last one with the latest settings: two at
         * once would both append their rows to the one table.
         */
        async refreshView() {
            this._stale = true;
            this._rendering ??= (async () => {
                try {
                    while (this._stale) {
                        this._stale = false;
                        try {
                            await this.renderReport();
                        } catch (e) {
                            // Whatever went wrong in an outdated report is not news.
                            if (!this._stale) throw e;
                        }
                    }
                } finally {
                    this._rendering = undefined;
                }
            })();
            return this._rendering;
        }

        async renderReport() {
            const progress = this.shadowRoot.querySelector('#reportprogress');
            await renderMonthPeriodReportTable({
                shadowRoot: this.shadowRoot,
                token: this.token,
                month: this.month,
                periodLengthMonths: this.periodLengthMonths,
                year: this.year,
                convertToCurrency: this.convertToCurrency,
                numDecimals: this.numDecimals,
                tokens: this.tokenEntries ?? [],
                excludeNoMarket: (neverPriced) => this.excludeNoMarketTokens(neverPriced),
                onProgress: (message) => { if (progress) progress.innerText = message; },
                perRowFunction: async ({
                    datestring,
                    transactionsByDate,
                    decimalConversionValue,
                    row,
                    allTokens,
                    tokenBreakdown,
                    flows
                }) => {
                    if (this._stale) throw new SupersededError();
                    row.querySelector('.show_transactions_button').addEventListener('click', () => {
                        this.transactionsModalElement.querySelector('.modal-title').textContent = `Transactions ${datestring}`;
                        this.transactionsModalElement.querySelector('.modal-body').innerHTML =
                            this.transactionsModalBody({
                                transactions: transactionsByDate[datestring],
                                decimalConversionValue, allTokens, tokenBreakdown, flows
                            });
                        this.showTransactionsModal.show();
                    });
                }
            });
            // The last token read is not news once the table is there, and left
            // standing it makes a finished report look like it is still working.
            if (progress) progress.innerText = '';
            // Once, after the table is built — not once per rendered row.
            this._sizeTableViewport();
        }
    });
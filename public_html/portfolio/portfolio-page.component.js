import { getCurrencyList } from '../pricedata/pricedata.js';
import { calculatePortfolio, calculatePortfolioSeries, calculateFlowDecomposition, DUST_THRESHOLD } from './portfolio-data.js';
import { renderPortfolioChart } from './portfolio-chart.js';
import html from './portfolio-page.component.html.js';
import { browserLocale } from '../util/locale.js';
import { escapeHtml } from '../util/escape-html.js';
import { safeTokenName } from '../util/token-name.js';

const PREFERRED_DEFAULT_CURRENCY = 'nok';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

customElements.define('portfolio-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.shadowRoot.innerHTML = html;
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));

            this.progressEl = this.shadowRoot.querySelector('#portfolio-progress');
            this.topSection = this.shadowRoot.querySelector('#top-section');
            this.summaryEl = this.shadowRoot.querySelector('#summary');
            this.chartPanel = this.shadowRoot.querySelector('#chart-panel');
            this.valueChart = this.shadowRoot.querySelector('#value-chart');
            this.holdingsEl = this.shadowRoot.querySelector('#holdings');
            this.holdingsSection = this.shadowRoot.querySelector('#holdings-section');
            this.flowsSection = this.shadowRoot.querySelector('#flows-section');
            this.flowsEl = this.shadowRoot.querySelector('#flows');
            // Seam so the panel can be tested without OPFS or the network.
            this.__calculateFlowDecomposition = calculateFlowDecomposition;
            this.__calculatePortfolioSeries = calculatePortfolioSeries;
            this.excludedNoteEl = this.shadowRoot.querySelector('#excluded-note');
            this.currencySelect = this.shadowRoot.querySelector('#currencyselect');
            this.fromMonthSelect = this.shadowRoot.querySelector('#frommonthselect');
            this.fromYearSelect = this.shadowRoot.querySelector('#fromyearselect');
            this.refreshButton = this.shadowRoot.querySelector('#refreshbutton');
            this.granularityButtons = [...this.shadowRoot.querySelectorAll('.granularity button')];

            // Chart resolution — reuses the page's currency + from-date; defaults to monthly.
            this.granularity = 'month';

            this.currencySelect.addEventListener('change', () => this.refresh());
            this.fromMonthSelect.addEventListener('change', () => this.refresh());
            this.fromYearSelect.addEventListener('change', () => this.refresh());
            // Refresh means try everything again, including whatever gave up
            // earlier in the session: a price lookup that timed out once should
            // not keep the rest of the report from ever fetching again.
            this.refreshButton.addEventListener('click', async () => {
                const { resetPriceService } = await import('../pricedata/pricedata.js');
                resetPriceService();
                this.refresh(true);
            });
            this.granularityButtons.forEach(btn => btn.addEventListener('click', () => {
                if (this.granularity === btn.dataset.granularity) return;
                this.granularity = btn.dataset.granularity;
                this.granularityButtons.forEach(b => b.classList.toggle('active', b === btn));
                this.renderChart();
            }));

            this.init();
        }

        async init() {
            const currencies = await getCurrencyList();
            currencies.forEach(currency => {
                const option = document.createElement('option');
                option.value = currency;
                option.text = currency.toUpperCase();
                this.currencySelect.appendChild(option);
            });
            if (currencies.includes(PREFERRED_DEFAULT_CURRENCY)) {
                this.currencySelect.value = PREFERRED_DEFAULT_CURRENCY;
            }

            // "From" date selectors: start of the fiscal period (IB date).
            MONTH_NAMES.forEach((name, idx) => {
                const opt = document.createElement('option');
                opt.value = String(idx);
                opt.text = name;
                this.fromMonthSelect.appendChild(opt);
            });
            const currentYear = new Date().getFullYear();
            for (let year = currentYear; year >= 2020; year--) {
                const opt = document.createElement('option');
                opt.value = String(year);
                opt.text = String(year);
                this.fromYearSelect.appendChild(opt);
            }
            // Default to the start of the current calendar/fiscal year.
            this.fromMonthSelect.value = '0';
            this.fromYearSelect.value = String(currentYear);

            await this.refresh();
        }

        getFromDate() {
            const year = parseInt(this.fromYearSelect.value, 10);
            const month = parseInt(this.fromMonthSelect.value, 10);
            const mm = String(month + 1).padStart(2, '0');
            return `${year}-${mm}-01`;
        }

        setBusy(busy, message = '') {
            this.refreshButton.disabled = busy;
            this.currencySelect.disabled = busy;
            this.progressEl.textContent = message;
            this.progressEl.hidden = !busy && !message;
        }

        async refresh(force = false) {
            const currency = this.currencySelect.value;
            if (!currency) {
                return;
            }
            const fromDate = this.getFromDate();
            this.currentCurrency = currency;
            this.currentFromDate = fromDate;
            this.setBusy(true, force ? 'Recalculating portfolio …' : 'Loading portfolio …');
            try {
                const portfolio = await calculatePortfolio(currency, fromDate, msg => this.setBusy(true, msg), { force });
                this.render(portfolio);
                this.setBusy(false, '');
                // Value-over-time chart reuses the (now cached) heavy computation.
                await this.renderChart(force);
                await this.renderFlows(force);
            } catch (e) {
                console.error('Failed to calculate portfolio', e);
                this.setBusy(false, '');
                this.topSection.hidden = false;
                this.summaryEl.hidden = true;
                this.chartPanel.hidden = true;
                this.holdingsSection.hidden = false;
                this.holdingsEl.innerHTML =
                    `<div class="alert alert-danger">Could not calculate portfolio: ${escapeHtml(e.message)}</div>`;
            }
        }

        async renderChart(force = false) {
            if (!this.currentCurrency) {
                return;
            }
            this.topSection.hidden = false;
            this.chartPanel.hidden = false;
            this.valueChart.innerHTML = '<div class="chart-empty">Building value history …</div>';
            try {
                const data = await this.__calculatePortfolioSeries(
                    this.currentCurrency, this.currentFromDate, this.granularity, () => {}, { force });
                const money = makeMoneyFormatter(this.currentCurrency.toUpperCase());
                renderPortfolioChart(this.valueChart, data, { formatMoney: money, formatDate: formatDate });
            } catch (e) {
                // This used to draw. getEODPriceMap swallowed everything and
                // handed back an empty map, which reads as a price of zero on
                // every day — a chart of the portfolio being worth nothing,
                // with nothing on it to say otherwise. Refusing is the right
                // answer; refusing while naming the cause is a better one, and
                // the two causes have different remedies.
                console.error('Failed to build value history', e);
                const why = e?.name === 'SignatureRequiredError'
                    ? 'Sign in to the Ariz gateway to load price history.'
                    : e?.name === 'PriceServiceNotAnsweringError'
                        ? e.message
                        : 'Could not load value history.';
                this.valueChart.innerHTML = `<div class="chart-empty">${escapeHtml(why)}</div>`;
            }
        }

        render(portfolio) {
            const cur = portfolio.currency.toUpperCase();
            const money = makeMoneyFormatter(cur);
            const fromLabel = formatDate(portfolio.fromDate);
            // "Now" is when the spot prices were set, which a cached page can be
            // well past.
            this.nowLabel = portfolio.pricesAsOf != null ? formatDateTime(portfolio.pricesAsOf) : 'Now';
            const realizedClass = portfolio.totalRealized >= 0 ? 'gain' : 'loss';
            const unrealClass = portfolio.totalUnrealized >= 0 ? 'gain' : 'loss';
            const resultClass = portfolio.totalResult >= 0 ? 'gain' : 'loss';
            const pctText = portfolio.totalUnrealizedPct == null ? '' : formatSignedPct(portfolio.totalUnrealizedPct);

            const hasStaking = portfolio.stakedAmount > 1e-9;
            const totalNow = hasStaking ? portfolio.totalWithStaked : portfolio.totalValue;
            const openingNow = hasStaking ? portfolio.ibWithStaked : portfolio.ibValue;

            // In a non-USD currency the unrealized P/L also carries currency (FX)
            // effects on USD-denominated assets, so it isn't a plain FX multiple of
            // the USD figure. Make that explicit.
            const unrealCap = cur === 'USD'
                ? 'market change on current holdings'
                : `market change · incl. currency (FX) effects in ${cur}`;

            const heroSub = hasStaking
                ? `<div class="hero-sub">${money(portfolio.totalValue)} liquid <span class="muted">+</span> ${money(portfolio.stakedValue || 0)} staked <span class="muted">(${formatTokenAmount(portfolio.stakedAmount)} NEAR)</span></div>`
                : '';

            this.topSection.hidden = false;
            this.summaryEl.hidden = false;
            this.summaryEl.innerHTML = `
                ${portfolio.pricesUnavailable ? `
                <div class="card-surface price-warning" role="alert">
                    ⚠ Couldn't reach the price service, so current values are unavailable.
                    Cost basis and realized P/L below are from cached price history.
                    Try <strong>Refresh</strong> in a moment.
                </div>` : ''}
                <div class="card-surface hero-card">
                    <div class="label">Total value${portfolio.pricesAsOf != null ? '' : ' now'}${hasStaking ? ' <span class="muted">(incl. staked)</span>' : ''}${portfolio.pricesAsOf != null ? ` <span class="muted">· prices as of ${escapeHtml(this.nowLabel)}</span>` : ''}</div>
                    <div class="hero-value">${money(totalNow)}</div>
                    ${heroSub}
                </div>

                <div class="section-label">Result this fiscal year · since ${escapeHtml(fromLabel)}</div>
                <div class="result-grid">
                    <div class="card-surface metric-card">
                        <div class="label">Realized</div>
                        <div class="value ${realizedClass}">${formatSigned(portfolio.totalRealized, money)}</div>
                        <div class="cap">swaps and sales · net of fees and slippage</div>
                    </div>
                    <div class="card-surface metric-card">
                        <div class="label">Unrealized</div>
                        <div class="value ${unrealClass}">${formatSigned(portfolio.totalUnrealized, money)}${pctText ? ` <span class="metric-pct ${unrealClass}">${pctText}</span>` : ''}</div>
                        <div class="cap">${unrealCap}</div>
                    </div>
                    <div class="card-surface metric-card result">
                        <div class="label ${resultClass}">= Result</div>
                        <div class="value ${resultClass}">${formatSigned(portfolio.totalResult, money)}</div>
                        <div class="cap ${resultClass}">realized + unrealized</div>
                    </div>
                </div>
                <div class="footnote">Realized is net of gas, fees and slippage — every swap counts as a disposal (FIFO). Verify before reporting.</div>

                <div class="section-label">Balance</div>
                <div class="card-surface balance-card">
                    <div>
                        <div class="label">Opening · ${escapeHtml(fromLabel)}</div>
                        <div class="bal-value">${money(openingNow)}</div>
                    </div>
                    <div class="bal-arrow">&rarr;</div>
                    <div>
                        <div class="label">${escapeHtml(this.nowLabel)}${hasStaking ? ' · incl. staked' : ''}</div>
                        <div class="bal-value">${money(totalNow)}</div>
                    </div>
                </div>
            `;

            // Holdings (liquid), with a dedicated staked row on top when present.
            this.holdingsSection.hidden = false;
            // Only what is held now. A token sold out of still has its realized
            // result in the total above, and in the year report; as a card here
            // it read "value unknown", since nothing asks for the price of a
            // zero balance.
            const held = portfolio.holdings.filter(h => h.amount > DUST_THRESHOLD);
            const maxValue = Math.max(1, ...held.map(h => h.value ?? 0));
            const stakedUnrealizedHtml = portfolio.stakedUnrealized != null
                ? `<span class="${portfolio.stakedUnrealized >= 0 ? 'gain' : 'loss'}">${formatSigned(portfolio.stakedUnrealized, money)}</span>`
                : '<span class="muted">not realized</span>';
            const stakedRow = hasStaking ? `
                <div class="holding-card">
                    <div>
                        <div class="holding-head">
                            <span class="holding-symbol">NEAR — staked</span>
                            <span class="flag">staking</span>
                        </div>
                        <div class="holding-amount">${formatTokenAmount(portfolio.stakedAmount)} NEAR ${portfolio.stakedValue != null ? `@ ${money(portfolio.stakedValue / portfolio.stakedAmount)}` : ''}</div>
                        ${portfolio.stakedCostBasis > 0 ? `<div class="holding-amount">Cost basis: ${money(portfolio.stakedCostBasis)}</div>` : ''}
                    </div>
                    <div class="holding-values">
                        <div class="holding-value">${portfolio.stakedValue != null ? money(portfolio.stakedValue) : '<span class="muted">value unknown</span>'}</div>
                        <div class="holding-pl">${stakedUnrealizedHtml}</div>
                    </div>
                </div>
            ` : '';
            this.holdingsEl.innerHTML = stakedRow + held
                .map(h => this.renderHolding(h, money, maxValue))
                .join('');

            // Excluded staking note
            const excludedHoldings = held.filter(h => h.excluded);
            if (excludedHoldings.length > 0) {
                const names = excludedHoldings.map(h => safeTokenName(h.displaySymbol)).join(', ');
                this.excludedNoteEl.hidden = false;
                this.excludedNoteEl.innerHTML =
                    `Excluded from total (treated as staking): ${escapeHtml(names)} `
                    + `– value ${money(portfolio.excludedValue)}.`;
            } else {
                this.excludedNoteEl.hidden = true;
            }
        }

        // Where the money came from. The page shows opening and now but cannot
        // say how much of the difference was deposited and how much was earned —
        // the difference between doubling your money and adding to it.
        async renderFlows(force = false) {
            if (!this.currentCurrency) return;
            const cur = this.currentCurrency.toUpperCase();
            const money = makeMoneyFormatter(cur);
            const signed = v => formatSigned(v, money);
            let r;
            try {
                r = await this.__calculateFlowDecomposition(
                    this.currentCurrency, this.currentFromDate, () => {}, { force });
            } catch (e) {
                console.error('Failed to decompose flows', e);
                this.flowsSection.hidden = true;
                return;
            }
            this.flowsSection.hidden = false;

            if (!r.ok) {
                // A token with a hole in its price history and a token whose
                // history could not be fetched produce the same refusal, and
                // only one of them is the token's doing. "No price on the day
                // for USDC" sends the reader looking for a gap that is not
                // there, when the answer is that nobody is signed in.
                const unreachable = r.historyUnavailable ?? {};
                const why = unreachable.signature
                    ? 'Your Ariz gateway session has expired, so price history could not be loaded. Sign in again and refresh.'
                    : unreachable.gateway
                        ? `Price history could not be loaded: ${unreachable.gateway}`
                        : '';
                const whyRow = why ? `<div class="flow-warn">${escapeHtml(why)}</div>` : '';

                // Refuse rather than guess. An unpriced flow does not make the
                // answer approximate, it makes it wrong in a way that looks fine.
                if (r.reason === 'unpriced-flows') {
                    const names = escapeHtml([...new Set(r.unpriced.map(u => safeTokenName(u.symbol || u.token)))].join(', '));
                    this.flowsEl.innerHTML = `
                        <div class="flows-body">
                            ${whyRow}
                            <div class="flow-warn">Not calculated — no price on the day for ${names}.
                            Splitting the change needs every movement priced on the day it happened;
                            guessing at one would shift everything that follows.</div>
                        </div>`;
                    return;
                }
                // Name the transactions and the sides. The usual cause is one leg
                // priced from the wrong asset, and the symbols are how anyone
                // would see that — a bare "does not match" is not actionable.
                const rows = (r.suspect ?? []).slice(0, 8).map(x => `
                    <div class="flow-row">
                        <span class="flow-label">${escapeHtml(x.date ?? '')} ·
                            ${escapeHtml(x.outTokens.map(safeTokenName).join(', '))} &rarr; ${escapeHtml(x.inTokens.map(safeTokenName).join(', '))}</span>
                        <span class="amount">${money(x.outValue)} &rarr; ${money(x.inValue)}
                            <span class="muted">(${(x.gap * 100).toFixed(0)} % apart)</span></span>
                    </div>`).join('');
                this.flowsEl.innerHTML = `
                    <div class="flows-body">
                        <div class="flow-warn">
                            Not calculated — ${r.suspect.length} transaction${r.suspect.length === 1 ? '' : 's'}
                            moved value both in and out, but the two sides are too far apart to be a swap.
                            Either it carried a transfer as well, or one side is priced from the wrong asset.
                        </div>
                        ${rows}
                        ${r.suspect.length > 8 ? `<div class="footnote">and ${r.suspect.length - 8} more.</div>` : ''}
                    </div>`;
                return;
            }

            const added = r.netFlow;
            const change = r.closing - r.opening;
            const row = (label, value, cls = '') => `
                <div class="flow-row ${cls}">
                    <span class="flow-label">${label}</span>
                    <span class="amount">${value}</span>
                </div>`;
            // A note under these figures earns its place only if it changes how far
            // the reader should trust them. How many swaps were recognised does
            // not: swaps never appear in the rows above, so saying they were
            // excluded can only suggest something is missing that is not. That
            // belongs where the reader can see both — the year report's combined
            // view, which shows every token's own deposits beside the total.
            //
            // What is left is what was left out, or could not be valued.
            const caveats = [
                r.ignoredNoMarket.length
                    ? `Tokens with no market anywhere are left out: ${escapeHtml(r.ignoredNoMarket.map(safeTokenName).join(', '))}.` : '',
                r.immaterial?.length
                    ? `${r.immaterial.length} movement${r.immaterial.length === 1 ? '' : 's'} in `
                    + `${escapeHtml([...new Set(r.immaterial.map(u => safeTokenName(u.symbol || u.token)))].join(', '))} had no price on the day, `
                    + `worth at most ${money(r.immaterial.reduce((a, u) => a + Math.abs(u.estimatedValue ?? 0), 0))} together — `
                    + `too little to change the split.` : '',
                r.transactionCosts?.length
                    ? `Gas on ${r.transactionCosts.length} transaction${r.transactionCosts.length === 1 ? '' : 's'} is inside `
                    + `the value change rather than shown as a cost of its own.` : '',
            ].filter(Boolean);

            const rec = r.reconciliation;
            const recNote = rec?.available && !rec.agrees ? `
                <div class="flow-warn">
                    The figures above may be wrong by as much as ${money(Math.abs(rec.difference))}.
                    They are worked out twice, by routes that share almost nothing, and this time the
                    two do not agree — so do not rely on the split between what you added and what you
                    earned until they do.
                </div>` : '';

            this.flowsEl.innerHTML = `
                <div class="flows-body">
                    ${row(`Opening · ${escapeHtml(formatDate(r.fromDate))}`, money(r.opening))}
                    ${r.deposits ? row('Added in', signed(r.deposits)) : ''}
                    ${r.income ? row('Income received', signed(r.income)) : ''}
                    ${r.withdrawals ? row('Taken out', signed(-r.withdrawals)) : ''}
                    ${row('Added, net', signed(added), 'sum')}
                    ${r.rewards ? row('Rewards received', signed(r.rewards)) : ''}
                    ${row('Value change', signed(r.valueChange ?? r.gain))}
                    ${row(escapeHtml(this.nowLabel ?? 'Now'), money(r.closing), 'sum')}
                    <div class="flow-lead">
                        Of the <strong>${money(Math.abs(change))}</strong>
                        ${change >= 0 ? 'increase' : 'decrease'},
                        <strong>${money(Math.abs(added))}</strong> was ${added >= 0 ? 'money you added' : 'money you took out'}${r.rewards
                            ? `, <strong>${money(Math.abs(r.rewards))}</strong> was paid to you as rewards, and
                               <strong>${money(Math.abs(r.valueChange))}</strong> is what your holdings
                               ${r.valueChange >= 0 ? 'gained' : 'lost'} in value`
                            : ` and <strong>${money(Math.abs(r.gain))}</strong> ${r.gain >= 0 ? 'was earned' : 'was lost'}`}.
                    </div>
                    ${r.rewards ? `<div class="footnote">Rewards are received and are yours; a change in value is
                        neither received nor certain, and can go the other way tomorrow.</div>` : ''}
                    ${caveats.length ? `<div class="footnote">${caveats.join(' ')}</div>` : ''}
                    ${recNote}
                </div>`;
        }

        renderHolding(h, money, maxValue) {
            const amountText = `${formatTokenAmount(h.amount)} ${escapeHtml(safeTokenName(h.symbol))}`;
            const priceText = h.price != null ? `@ ${money(h.price)}` : '';
            const valueText = h.value != null ? money(h.value) : '<span class="muted">value unknown</span>';

            let plText = '';
            if (h.excluded) {
                plText = '<span class="muted">staking</span>';
            } else if (h.unrealized != null) {
                const cls = h.unrealized >= 0 ? 'gain' : 'loss';
                const pct = h.unrealizedPct == null ? '' : ` (${formatSignedPct(h.unrealizedPct)})`;
                plText = `<span class="${cls}">${formatSigned(h.unrealized, money)}${pct}</span>`;
            } else {
                plText = '<span class="muted">—</span>';
            }

            // Realized (period) line — only when there is something realized.
            let realizedText = '';
            if (!h.excluded && Math.abs(h.realized) > 1e-9) {
                const cls = h.realized >= 0 ? 'gain' : 'loss';
                realizedText = `<div class="holding-pl">Realized: <span class="${cls}">${formatSigned(h.realized, money)}</span></div>`;
            }

            // Opening balance line — only when there was an opening balance for this token.
            let ibText = '';
            if (h.ibAmount > 1e-9) {
                const ibVal = h.ibValue != null ? money(h.ibValue) : '–';
                ibText = `<div class="holding-amount">Opening: ${ibVal}</div>`;
            }

            const flags = [];
            if (h.priceMissing) flags.push('<span class="flag">no price</span>');
            if (h.missingCostBasis) flags.push('<span class="flag">no cost basis</span>');
            const flagsHtml = flags.length ? ` ${flags.join(' ')}` : '';

            const barPct = h.value != null && !h.excluded ? Math.round((h.value / maxValue) * 100) : 0;

            return `
                <div class="holding-card${h.excluded ? ' excluded' : ''}">
                    <div>
                        <div class="holding-head">
                            <span class="holding-symbol">${escapeHtml(h.displaySymbol)}</span>${flagsHtml}
                        </div>
                        <div class="holding-amount">${amountText} ${priceText}</div>
                        ${ibText}
                    </div>
                    <div class="holding-values">
                        <div class="holding-value">${valueText}</div>
                        <div class="holding-pl">${plText}</div>
                        ${realizedText}
                    </div>
                    <div class="alloc-bar"><span style="width:${barPct}%"></span></div>
                </div>
            `;
        }
    }
);

function makeMoneyFormatter(currencyUpper) {
    // Some "currencies" from the provider are crypto (BTC, ETH) and not valid ISO
    // currency codes, so format as a plain number with the code appended.
    // Follow the app-wide convention of using the browser locale for numbers.
    const numberFormatter = new Intl.NumberFormat(browserLocale(), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
    return (value) => `${numberFormatter.format(value ?? 0)} ${currencyUpper}`;
}

function formatTokenAmount(amount) {
    const abs = Math.abs(amount);
    const maxDecimals = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
    return new Intl.NumberFormat(browserLocale(), {
        minimumFractionDigits: 0,
        maximumFractionDigits: maxDecimals
    }).format(amount);
}

function formatSigned(value, money) {
    const sign = value > 0 ? '+' : '';
    return `${sign}${money(value)}`;
}

function formatSignedPct(pct) {
    const sign = pct > 0 ? '+' : '';
    return `${sign}${pct.toFixed(1)} %`;
}

function formatDateTime(millis) {
    // epoch millis -> 'dd.MM.yyyy HH:mm', local time
    const t = new Date(millis);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(t.getDate())}.${pad(t.getMonth() + 1)}.${t.getFullYear()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

function formatDate(isoDate) {
    // 'yyyy-MM-dd' -> 'dd.MM.yyyy'
    const [y, m, d] = String(isoDate).split('-');
    return `${d}.${m}.${y}`;
}

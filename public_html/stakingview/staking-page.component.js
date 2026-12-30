import { getEODPrice } from '../pricedata/pricedata.js';
import { getStakingAccounts } from '../near/stakingpool.js';

import { getAccounts, getHomeCurrency, getStakingRewardsForAccountAndPool } from '../storage/domainobjectstore.js';
import { sizeToViewportBottom, onViewportLayoutChange } from '../ui/viewport-table-sizer.js';
import { requireHomeCurrency, wireHomeCurrencyLink } from '../homecurrency/home-currency.js';
import html from './staking-page.component.html.js';

// Whether this device shows rewards in the home currency rather than in NEAR.
const SHOW_CURRENCY_KEY = 'staking_show_currency';
const NUM_DECIMALS = 2;

customElements.define('staking-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.readyPromise = this.loadHTML();
        }

        async loadHTML() {
            this.shadowRoot.innerHTML = html;
            this.stakingRewardsTable = this.shadowRoot.getElementById('stakingrewardstable');
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));

            const accountselect = this.shadowRoot.querySelector('#accountselect');
            await Promise.all((await getAccounts()).map(async account => {
                const accountoption = document.createElement('option');
                accountoption.value = account;
                accountoption.text = account;
                accountselect.appendChild(accountoption);
            }));

            this.accountSelect = accountselect;
            accountselect.addEventListener('change', () => this.updateView(accountselect.value));

            this.showCurrency = this.shadowRoot.querySelector('#showcurrency');
            this.homeCurrency = await getHomeCurrency();
            this.nameHomeCurrency();
            this.showCurrency.checked = !!this.homeCurrency && localStorage.getItem(SHOW_CURRENCY_KEY) === 'on';
            this.showCurrency.addEventListener('change', () => this.changeCurrency());
            wireHomeCurrencyLink(this.shadowRoot.querySelector('#homecurrencylink'));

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
         * Keep the rewards table filling the screen below its own top edge —
         * including after a rotation, which a height computed once at render
         * time does not survive.
         */
        _sizeTableViewport() {
            sizeToViewportBottom(this.shadowRoot.querySelector('.table-responsive'),
                { hasContent: this.stakingRewardsTable?.childElementCount > 0 });
        }

        nameHomeCurrency() {
            if (!this.homeCurrency) return;
            this.shadowRoot.querySelector('#homecurrencyname').textContent = this.homeCurrency.toUpperCase();
        }

        async changeCurrency() {
            const setup = this.shadowRoot.querySelector('#homecurrencysetup');
            setup.replaceChildren();
            if (this.showCurrency.checked && !this.homeCurrency) {
                this.homeCurrency = await requireHomeCurrency(setup);
                this.nameHomeCurrency();
            }
            localStorage.setItem(SHOW_CURRENCY_KEY, this.showCurrency.checked ? 'on' : 'off');
            await this.showRewards();
        }

        async updateView(account) {
            this.stakingPool = undefined;
            this.showRewards();
            const stakingAccounts = await getStakingAccounts(account);
            // Another account was chosen while this one was read.
            if (account !== this.accountSelect.value) return;
            const stakingPoolOptionTemplate = this.shadowRoot.getElementById('stakingpoolselectoption');
            const stakingPoolSelect = this.shadowRoot.getElementById('stakingpoolselect');
            stakingPoolSelect.replaceChildren();
            stakingAccounts.forEach(stakingAccount => {
                const option = stakingPoolOptionTemplate.cloneNode(true).content;
                option.querySelector('input').id = stakingAccount;
                option.querySelector('label').htmlFor = stakingAccount;
                option.querySelector('label').textContent = stakingAccount;
                option.querySelector('input').addEventListener('click', () => {
                    this.stakingPool = stakingAccount;
                    this.showRewards();
                });
                stakingPoolSelect.appendChild(option);
            });
        }

        /** The chosen pool's rewards, in NEAR or the home currency. */
        async showRewards() {
            // Only the latest call may write: prices can take a while to arrive.
            const run = this._run = {};
            const total = this.shadowRoot.querySelector('#totalEarnings');
            this.stakingRewardsTable.replaceChildren();
            total.textContent = '';
            if (!this.stakingPool) return;

            const currency = this.showCurrency.checked ? this.homeCurrency : undefined;
            const rewards = await getStakingRewardsForAccountAndPool(this.accountSelect.value, this.stakingPool);
            const template = this.shadowRoot.querySelector('#stakingrewardrowtemplate');
            let totalEarnings = 0;
            for (const reward of rewards) {
                const date = reward.timestamp.substring(0, 'yyyy-MM-dd'.length);
                const rate = currency ? await getEODPrice(currency, date) : 1;
                if (run !== this._run) return;
                const row = template.cloneNode(true).content;
                row.querySelector('.stakingrewardrow_datetime').textContent = date;
                for (const field of ['balance', 'earnings', 'deposit', 'withdrawal']) {
                    row.querySelector(`.stakingrewardrow_${field}`).textContent = (rate * reward[field] / 1e+24).toFixed(NUM_DECIMALS);
                }
                totalEarnings += rate * reward.earnings / 1e+24;
                this.stakingRewardsTable.appendChild(row);
            }
            if (run !== this._run) return;
            total.textContent = totalEarnings.toFixed(NUM_DECIMALS);
            // The table only has rows to scroll from here on.
            this._sizeTableViewport();
        }
    });

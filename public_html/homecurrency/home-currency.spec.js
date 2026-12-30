// The home currency is asked for once and used by every page that values things.
import './home-currency-page.component.js';
import '../portfolio/portfolio-page.component.js';
import '../stakingview/staking-page.component.js';
import '../yearreport/yearreport-page.component.js';
import { groupCurrencies, suggestCurrency } from './home-currency.js';
import { ALL_TOKENS } from '../yearreport/all-tokens-daily.js';
import { getNumberFormatter } from '../yearreport/yearreport-table-renderer.js';
import { clearPortfolioCache } from '../portfolio/portfolio-data.js';
import { clearPriceHistoryCache, setSkipFetchingPrices } from '../pricedata/pricedata.js';
import {
    getHomeCurrency, setAccounts, setCurrencyList, setHistoricalPriceData, setHomeCurrency, writeStakingData, writeTransactions,
} from '../storage/domainobjectstore.js';

const ME = 'home-currency.near';
const POOL = 'pool.poolv1.near';
const YEAR = new Date().getUTCFullYear();
const ns = (day) => String(BigInt(Date.UTC(YEAR - 1, 5, day)) * 1_000_000n);
const PREFERENCES = ['yearreport_show_currency', 'staking_show_currency'];

async function until(condition, what) {
    for (let n = 0; n < 200; n++) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`timed out waiting for ${what}`);
}

describe('home currency', () => {
    const realFetch = window.fetch;
    const realBootstrap = window.bootstrap;
    const RealResizeObserver = window.ResizeObserver;
    let page;

    before(async () => {
        window.bootstrap = { Modal: class { show() { } } };
        // Sizing the tables is not under test, and Mocha fails a test for the
        // browser's harmless notice that a resize took two rounds.
        window.ResizeObserver = class { observe() { } disconnect() { } };
        window.fetch = async (url) => (String(url).includes('nopricetokens') || String(url).includes('chaindefuser')
            ? new Response('[]', { status: 200 }) : new Response('{}', { status: 404 }));
        await setAccounts([ME]);
        await setCurrencyList(['btc', 'eur', 'nok', 'sats', 'usd']);
        await writeTransactions(ME, [
            { hash: 'out', block_height: 101, block_timestamp: ns(2), signer_id: ME, receiver_id: 'shop.near', balance: '6000000000000000000000000' },
            { hash: 'in', block_height: 100, block_timestamp: ns(1), signer_id: 'friend.near', receiver_id: ME, balance: '10000000000000000000000000' },
        ]);
        await writeStakingData(ME, POOL, [{ timestamp: `${YEAR - 1}-06-02T00:00:00Z`, balance: 5e24, earnings: 2e24, deposit: 0, withdrawal: 0 }]);
        const prices = {};
        for (let t = Date.UTC(YEAR - 1, 0, 1); t <= Date.now(); t += 86400000) {
            const date = new Date(t).toJSON().slice(0, 10);
            prices[date] = date < `${YEAR - 1}-06-02` ? 30 : 40;
        }
        await setHistoricalPriceData('NEAR', 'nok', prices);
        for (const token of ['', 'NEAR']) setSkipFetchingPrices(token, 'nok');
        clearPriceHistoryCache();
    });
    beforeEach(async () => {
        await setHomeCurrency(undefined);
        PREFERENCES.forEach((key) => localStorage.removeItem(key));
    });
    afterEach(() => page?.remove());
    after(async () => {
        window.fetch = realFetch;
        window.bootstrap = realBootstrap;
        window.ResizeObserver = RealResizeObserver;
        PREFERENCES.forEach((key) => localStorage.removeItem(key));
        await writeTransactions(ME, []);
        await setAccounts([]);
        clearPortfolioCache();
        clearPriceHistoryCache();
    });

    const open = (name) => {
        page = document.createElement(name);
        document.body.append(page);
        return page.shadowRoot;
    };
    const choose = async (root, currency) => {
        await until(() => root.querySelector('#homecurrencyselect')?.disabled === false, 'the currency list');
        root.querySelector('#homecurrencyselect').value = currency;
        root.querySelector('#homecurrencyselect').dispatchEvent(new Event('change'));
        root.querySelector('#savehomecurrency').click();
    };

    it('is suggested from the locale, and listed with money first', () => {
        const all = ['btc', 'eur', 'nok', 'sats', 'usd'];
        expect(suggestCurrency(all, 'nb-NO')).to.equal('nok');
        expect(suggestCurrency(all, 'nb')).to.equal('nok');
        expect(suggestCurrency(all, 'de-DE')).to.equal('eur');
        expect(suggestCurrency(all, 'da-DK')).to.equal('usd');
        expect(suggestCurrency(all, 'en-US@posix')).to.equal('usd');
        expect(suggestCurrency([], 'nb-NO')).to.equal(undefined);
        expect(groupCurrencies(all)).to.deep.equal({ fiat: ['eur', 'nok', 'usd'], other: ['btc', 'sats'] });
    });

    it('is saved on its own page, and not before the owner says so', async () => {
        const root = open('home-currency-page');
        await until(() => root.querySelector('#homecurrencyselect')?.disabled === false, 'the currency list');
        expect(root.querySelector('#homecurrencyselect').value).to.not.equal('');
        expect(await getHomeCurrency()).to.equal(undefined);
        await choose(root, 'nok');
        await until(() => root.textContent.includes('now NOK'), 'the confirmation');
        expect(await getHomeCurrency()).to.equal('nok');
        expect(root.querySelector('#savehomecurrency').disabled).to.equal(true);
    });

    it('is asked for by the portfolio the first time, which then uses it', async () => {
        let root = open('portfolio-page');
        await until(() => root.querySelector('#homecurrencyselect'), 'the question');
        expect(root.querySelector('#summary').hidden).to.equal(true);
        await choose(root, 'nok');
        await until(() => root.querySelector('.hero-value')?.textContent.includes('NOK'), 'the portfolio');
        page.remove();

        root = open('portfolio-page');
        await until(() => root.querySelector('.hero-value')?.textContent.includes('NOK'), 'the portfolio');
        expect(!!root.querySelector('#homecurrencyselect')).to.equal(false);
        expect(root.querySelector('#homecurrencylink').textContent).to.equal('NOK');
    });

    describe('in the year report', () => {
        const settled = async (root) => {
            await until(() => page.tokenSelect && root.querySelector('#showcurrency'), 'the page');
            await page.readyPromise;
            await page._rendering;
        };
        const set = async (root, selector, change) => {
            const element = root.querySelector(selector);
            change(element);
            element.dispatchEvent(new Event('change'));
            await page._rendering;
        };

        it('is on by default, can be turned off, and is remembered', async () => {
            await setHomeCurrency('nok');
            let root = open('year-report-page');
            await settled(root);
            expect(root.querySelector('#homecurrencyname').textContent).to.equal('NOK');
            expect(page.convertToCurrency).to.equal('nok');
            await set(root, '#yearselect', (e) => { e.value = YEAR - 1; });
            // 4 NEAR bought at 30 and spent at 40.
            expect(root.querySelector('#totalprofit').textContent).to.include('40');

            await set(root, '#showcurrency', (e) => { e.checked = false; });
            expect(page.convertToCurrency).to.equal('');
            expect(root.querySelector('#totalprofit').textContent).to.equal('');
            page.remove();

            root = open('year-report-page');
            await settled(root);
            expect(root.querySelector('#showcurrency').checked).to.equal(false);
            expect(page.convertToCurrency).to.equal('');
        });

        it('is always used for all tokens, without forgetting the choice for one', async () => {
            await setHomeCurrency('nok');
            localStorage.setItem('yearreport_show_currency', 'off');
            const root = open('year-report-page');
            await settled(root);
            const toggle = root.querySelector('#showcurrency');
            await set(root, '#tokenselect', (e) => { e.value = ALL_TOKENS; });
            expect(page.convertToCurrency).to.equal('nok');
            expect([toggle.checked, toggle.disabled]).to.deep.equal([true, true]);
            await set(root, '#tokenselect', (e) => { e.value = ''; });
            expect(page.convertToCurrency).to.equal('');
            expect([toggle.checked, toggle.disabled]).to.deep.equal([false, false]);
        });

        it('is asked for, with the report in tokens meanwhile', async () => {
            const root = open('year-report-page');
            await settled(root);
            expect(root.querySelector('#dailybalancestable').children.length).to.be.greaterThan(0);
            expect(root.querySelector('#showcurrency').disabled).to.equal(true);
            await choose(root, 'nok');
            await until(() => page.convertToCurrency === 'nok', 'the currency to be used');
            await page._rendering;
            expect(root.querySelector('#showcurrency').checked).to.equal(true);
        });

        it('draws one report when settings change faster than it renders', async () => {
            await setHomeCurrency('nok');
            const root = open('year-report-page');
            await settled(root);
            const year = root.querySelector('#yearselect');
            for (const value of [YEAR - 1, YEAR, YEAR - 1]) {
                year.value = value;
                year.dispatchEvent(new Event('change'));
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            await page._rendering;
            const dates = [...root.querySelectorAll('.dailybalancerow_datetime')].map((e) => e.textContent);
            expect(dates.length).to.be.greaterThan(2);
            expect(dates).to.deep.equal([...new Set(dates)]);
            expect(dates.every((date) => date.startsWith(YEAR - 1))).to.equal(true);
        });
    });

    it('is a switch on staking rewards, off by default, that updates the open pool', async () => {
        const root = open('staking-page');
        await page.readyPromise;
        const total = () => root.querySelector('#totalEarnings').textContent;
        const account = root.querySelector('#accountselect');
        account.value = ME;
        account.dispatchEvent(new Event('change'));
        await until(() => root.querySelector('#stakingpoolselect input'), 'the pool');
        root.querySelector('#stakingpoolselect input').click();
        await until(() => total() === '2.00', 'the rewards in NEAR');

        root.querySelector('#showcurrency').click();
        await choose(root, 'nok');
        await until(() => total() === '80.00', 'the rewards in NOK');
        expect(root.querySelector('.stakingrewardrow_balance').textContent).to.equal('200.00');
        root.querySelector('#showcurrency').click();
        await until(() => total() === '2.00', 'the rewards in NEAR again');
    });

    it('may be one Intl does not know', () => {
        expect(getNumberFormatter('sats')(1234.5)).to.match(/50 SATS$/);
        expect(getNumberFormatter('sats')(undefined)).to.equal('');
    });
});

// The Portfolio page and the year report are two views of one store. On the same
// day, at the same daily prices, they must hold and be worth the same.
import { calculatePortfolio, calculatePortfolioSeries, calculateFlowDecomposition, clearPortfolioCache, pickValuationDate } from './portfolio-data.js';
import { allTokensReport } from '../yearreport/all-tokens-collect.js';
import { clearPriceHistoryCache, __setRateTokensForTests } from '../pricedata/pricedata.js';
import { clearMemoryCache } from '../storage/token-metadata-cache.js';
import { writeFile } from '../storage/gitstorage.js';
import {
    getAllFungibleTokenEntries, setAccounts, setHistoricalPriceData, setTokenExclusions,
    writeFungibleTokenTransactions, writeStakingData, writeTransactions,
} from '../storage/domainobjectstore.js';

const ME = 'me.near';
const POOL = 'pool.poolv1.near';
const STNEAR = 'nep141:lst-pool.near';
const DAY = 86_400_000;
const today = new Date().toISOString().slice(0, 10);
const day = (back) => new Date(Date.parse(today) - back * DAY).toISOString().slice(0, 10);
const at = (back) => Date.parse(day(back)) + DAY / 2;
const ns = (back, seconds = 0) => String(BigInt(at(back) + seconds * 1000) * 1_000_000n);
const near = (n) => String(BigInt(n) * 10n ** 24n);
const FROM = day(60);

describe('the portfolio against the year report', () => {
    const realFetch = window.fetch;

    async function prices(newestBack) {
        const map = (price) => Object.fromEntries(
            Array.from({ length: 101 - newestBack }, (_, i) => [day(i + newestBack), price + (100 - i - newestBack) / 100]));
        await setHistoricalPriceData('NEAR', 'nok', map(20));
        await setHistoricalPriceData('lst-pool.near', 'nok', map(21));
        clearPriceHistoryCache();
        clearPortfolioCache();
    }

    before(async () => {
        // A live price far from the daily one: nothing here may be valued at it.
        window.fetch = async (url) => new Response(String(url).includes('/current')
            ? JSON.stringify({ NEAR: { nok: 999 }, 'lst-pool.near': { nok: 999 } }) : '[]', { status: 200 });
        await setAccounts([ME]);
        await setTokenExclusions({ excluded: [], kept: [] });
        await writeFile('token-metadata.json', JSON.stringify({ 'lst-pool.near': { symbol: 'stNEAR', decimals: 24 } }));
        clearMemoryCache();
        __setRateTokensForTests(['lst-pool.near']);
        // 1000 NEAR in, all staked but 100, unstaked again, 800 of it into stNEAR.
        await writeTransactions(ME, [
            { hash: 'late', block_height: 60, block_timestamp: ns(0, -43_000), signer_id: 'friend.near', receiver_id: ME, balance: near(777) },
            { hash: 'swap', block_height: 50, block_timestamp: ns(20), signer_id: ME, receiver_id: 'intents.near', balance: near(200) },
            { hash: 'unstake', block_height: 40, block_timestamp: ns(25), signer_id: ME, receiver_id: POOL, balance: near(1000) },
            { hash: 'stake', block_height: 30, block_timestamp: ns(50), signer_id: ME, receiver_id: POOL, balance: near(100) },
            { hash: 'in', block_height: 20, block_timestamp: ns(55), signer_id: 'friend.near', receiver_id: ME, balance: near(1000) },
        ].map((tx) => ({ action_kind: 'TRANSFER', args: {}, ...tx })));
        await writeStakingData(ME, POOL, [
            { timestamp: new Date(at(25)).toJSON(), balance: 0, block_height: 40, deposit: 0, withdrawal: 900e24, earnings: 0, hash: 'unstake' },
            { timestamp: new Date(at(50)).toJSON(), balance: 900e24, block_height: 30, deposit: 900e24, withdrawal: 0, earnings: 0, hash: 'stake' },
        ]);
        await writeFungibleTokenTransactions(ME, [{
            transaction_hash: 'swap', block_height: 50, block_timestamp: ns(20), account_id: ME, involved_account_id: 'intents.near',
            delta_amount: near(760), balance: near(760), ft: { contract_id: STNEAR, symbol: 'stNEAR', decimals: 24 },
        }]);
    });
    beforeEach(() => prices(1));
    after(async () => {
        window.fetch = realFetch;
        __setRateTokensForTests(null);
        await writeFungibleTokenTransactions(ME, []);
        await writeTransactions(ME, []);
        await writeStakingData(ME, POOL, []);
        await setHistoricalPriceData('NEAR', 'nok', {});
        await setHistoricalPriceData('lst-pool.near', 'nok', {});
        await writeFile('token-metadata.json', '{}');
        clearMemoryCache();
        await setAccounts([]);
        clearPriceHistoryCache();
        clearPortfolioCache();
    });

    const report = async (to) => allTokensReport({
        tokens: await getAllFungibleTokenEntries(), convertToCurrency: 'nok',
        periodStartDate: new Date(FROM), periodEndDate: new Date(to),
    });

    it('is worth what the year report says for the day it is valued on', async () => {
        const portfolio = await calculatePortfolio('nok', FROM);
        const row = (await report(portfolio.valuationDate)).rows.find((r) => r.date === portfolio.valuationDate);
        expect(portfolio.valuationDate < today).to.equal(true);
        expect(portfolio.totalWithStaked).to.be.greaterThan(20_000);
        expect(portfolio.totalWithStaked).to.be.closeTo(row.totalBalance, 0.01);
    });

    it('no longer counts NEAR as staked once it is unstaked', async () => {
        const portfolio = await calculatePortfolio('nok', FROM);
        expect(portfolio.stakedAmount).to.equal(0);
        expect(portfolio.holdings.find((h) => h.token === '').amount).to.be.closeTo(200, 1e-6);
        const { series } = await calculatePortfolioSeries('nok', FROM, 'day');
        const on = (date) => series.find((s) => s.date === date);
        expect(on(day(30)).staked).to.be.greaterThan(0);
        expect(on(day(24)).staked).to.equal(0);
        expect(series.at(-1).date).to.equal(portfolio.valuationDate);
        expect(series.at(-1).total).to.be.closeTo(portfolio.totalWithStaked, 0.01);
    });

    it('counts a liquid-staking token as a holding, and buying it as a swap', async () => {
        const portfolio = await calculatePortfolio('nok', FROM);
        const stnear = portfolio.holdings.find((h) => h.token === STNEAR);
        expect(stnear.amount).to.be.closeTo(760, 1e-6);
        expect(portfolio.totalValue).to.be.greaterThan(stnear.value);
        const flows = await calculateFlowDecomposition('nok', FROM);
        const { flowTotals } = await report(portfolio.valuationDate);
        expect(flows.ok).to.equal(true);
        expect(flows.withdrawals).to.be.closeTo(0, 0.01);
        expect(flows.withdrawals).to.be.closeTo(flowTotals.withdrawal, 0.01);
        expect(flows.deposits).to.be.closeTo(flowTotals.deposit, 0.01);
        expect(flows.reconciliation.agrees).to.equal(true);
    });

    it('shows a liquid-staking token as staked, without counting it twice', async () => {
        const portfolio = await calculatePortfolio('nok', FROM);
        const stnear = portfolio.holdings.find((h) => h.token === STNEAR);
        const near = portfolio.holdings.find((h) => h.token === '');
        expect(portfolio.liquidStakingValue).to.be.closeTo(stnear.value, 1e-6);
        expect(portfolio.liquidStakingNear).to.be.closeTo(stnear.value / near.price, 1e-6);
        expect(stnear.stakedNear).to.be.closeTo(stnear.value / near.price, 1e-6);
        expect(near.stakedNear).to.equal(null);
        const { series } = await calculatePortfolioSeries('nok', FROM, 'day');
        for (const back of [10, 1]) {
            const point = series.find((s) => s.date === day(back));
            expect(point.liquid).to.be.greaterThan(0);
            expect(point.staked).to.be.greaterThan(point.liquid);
        }
        expect(series.at(-1).staked).to.be.closeTo(stnear.value, 0.01);
        expect(series.at(-1).total).to.be.closeTo(portfolio.totalWithStaked, 0.01);
    });

    it('steps back to the last day that has prices, and still matches that row', async () => {
        await prices(3);
        const portfolio = await calculatePortfolio('nok', FROM);
        const row = (await report(day(1))).rows.find((r) => r.date === day(3));
        expect(portfolio.valuationDate).to.equal(day(3));
        expect(portfolio.pricesUnavailable).to.equal(false);
        expect(portfolio.totalWithStaked).to.be.closeTo(row.totalBalance, 0.01);
    });

    it('opens with what the day before closed with in the year report', async () => {
        // Held as tokens at the one, partly in a staking pool at the other.
        for (const back of [15, 40]) {
            const { ibWithStaked } = await calculatePortfolio('nok', day(back));
            const row = (await report(day(1))).rows.find((r) => r.date === day(back + 1));
            expect(ibWithStaked).to.be.greaterThan(10_000);
            expect(ibWithStaked).to.be.closeTo(row.totalBalance, 0.01);
        }
    });

    it('has as its result only what was gained in the period', async () => {
        // Nothing moved in the last fifteen days, so the result is the whole change.
        const quiet = await calculatePortfolio('nok', day(15));
        expect(quiet.ibUnrealized).to.not.be.closeTo(0, 1);
        expect(quiet.totalResult).to.be.closeTo(quiet.totalWithStaked - quiet.ibWithStaked, 0.01);
        // Unstaked and swapped in this one: still nothing crossed the edge.
        const busy = await calculatePortfolio('nok', day(40));
        expect(busy.totalResult).to.be.closeTo(busy.totalWithStaked - busy.ibWithStaked, 0.01);
    });

    it('opens a period that starts after the last priced day at that day\'s value', async () => {
        const portfolio = await calculatePortfolio('nok', today);
        expect(portfolio.ibWithStaked).to.be.closeTo(portfolio.totalWithStaked, 0.01);
        expect(portfolio.totalRealized).to.equal(0);
    });
});

describe('which day the portfolio is valued on', () => {
    const days = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
    const token = (id, balance = 1) => ({ token: id, dailyBalances: Object.fromEntries(days.map((d) => [d, { totalBalance: balance }])) });
    const priced = (table) => async (id, date) => (table[id]?.includes(date) ? 10 : 0);

    it('is the last completed day, never today', async () => {
        expect(await pickValuationDate([token('')], priced({ '': days }), '2026-12-31'))
            .to.deep.equal({ valuationDate: '2026-12-30', pricesUnavailable: false });
    });

    it('is one day for every token: the newest they all have a price on', async () => {
        const { valuationDate } = await pickValuationDate([token(''), token('a.near')],
            priced({ '': days, 'a.near': ['2026-12-28', '2026-12-29'] }), '2026-12-31');
        expect(valuationDate).to.equal('2026-12-29');
    });

    it('is not held back by a token without prices, or one no longer held', async () => {
        const { valuationDate } = await pickValuationDate([token(''), token('scam.near'), token('sold.near', 0)],
            priced({ '': days, 'sold.near': ['2026-12-28'] }), '2026-12-31');
        expect(valuationDate).to.equal('2026-12-30');
    });

    it('says so when nothing held has a price', async () => {
        expect(await pickValuationDate([token('')], priced({}), '2026-12-31'))
            .to.deep.equal({ valuationDate: '2026-12-30', pricesUnavailable: true });
    });
});

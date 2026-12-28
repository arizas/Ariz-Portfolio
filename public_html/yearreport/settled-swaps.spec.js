import { pairSettledSwaps } from './settled-swaps.js';
import { calculateYearReportData, calculateProfitLoss } from './yearreportdata.js';
import { allTokensReport } from './all-tokens-collect.js';
import {
    setAccounts, setExpenseAccounts, setReceivedAccounts, setHistoricalPriceData, writeFungibleTokenTransactions, writeTransactions,
} from '../storage/domainobjectstore.js';
import { setSkipFetchingPrices, clearPriceHistoryCache } from '../pricedata/pricedata.js';

const COIN = 'nep141:coin.fake.near';
const USDC = 'nep141:usdc.fake.near';
const DEPOSIT = 'd'.repeat(64);
const OTHER_DEPOSIT = 'e'.repeat(64);
const FT = { [COIN]: { contract_id: COIN, symbol: 'ZEC', decimals: 6 }, [USDC]: { contract_id: USDC, symbol: 'USDC', decimals: 6 } };

const row = (hash, time, token, delta, party, balance = 0) => ({
    transaction_hash: hash, block_timestamp: (BigInt(Date.parse(time)) * 1_000_000n).toString(), account_id: 'acct.near',
    delta_amount: String(delta * 1e6), balance: String(balance * 1e6), involved_account_id: party, ft: FT[token], args: {},
});
const pairs = (rows) => [...pairSettledSwaps({ 'acct.near': rows }).swapKeys];

describe('swaps settled as two transactions', () => {
    const gave = row('gave', '2024-05-02T10:00:00Z', COIN, -10, DEPOSIT);
    const got = row('got', '2024-05-02T10:00:05Z', USDC, 420, 'solver.near');

    it('ties what arrived to the deposit just before it', () => {
        expect(pairs([got, gave])).to.deep.equal([['gave', 'gave'], ['got', 'gave']]);
    });

    it('needs a deposit address, another token, and the right order and time', () => {
        expect(pairs([got, { ...gave, involved_account_id: 'friend.near' }])).to.deep.equal([]);
        expect(pairs([{ ...got, ft: FT[COIN] }, gave])).to.deep.equal([]);
        expect(pairs([row('got', '2024-05-02T09:59:55Z', USDC, 420, 'solver.near'), gave])).to.deep.equal([]);
        expect(pairs([row('got', '2024-05-02T10:05:00Z', USDC, 420, 'solver.near'), gave])).to.deep.equal([]);
        expect(pairs([{ ...got, involved_account_id: '' }, gave])).to.deep.equal([]);
    });

    it('is not fooled by a move into the confidential account', () => {
        const shielded = { ...row(`confidential:${DEPOSIT}:in`, '2024-05-02T10:00:03Z', COIN, 10, ''), ft: { ...FT[COIN], contract_id: `confidential:${COIN}` } };
        expect(pairs([got, shielded, gave])).to.deep.equal([]);
    });

    it('gives each of two quick trades its own arrival', () => {
        const rows = [
            row('got2', '2024-05-02T10:00:45Z', USDC, 210, 'solver.near'),
            row('gave2', '2024-05-02T10:00:40Z', COIN, -5, OTHER_DEPOSIT),
            got, gave,
        ];
        expect(Object.fromEntries(pairs(rows))).to.deep.equal({ gave: 'gave', got: 'gave', gave2: 'gave2', got2: 'gave2' });
    });

    it('knows a refund from a fill', () => {
        const back = row('back', '2024-05-02T10:00:06Z', COIN, 10, DEPOSIT);
        const { swapKeys, refunds } = pairSettledSwaps({ 'acct.near': [back, gave] });
        expect([...refunds]).to.deep.equal([['back', 'gave']]);
        expect(swapKeys.size).to.equal(0);
    });
});

describe('year report on a swap settled as two transactions', () => {
    const report = async (token) => (await calculateProfitLoss((await calculateYearReportData(token)).dailyBalances, 'NOK', token)).dailyBalances['2024-05-02'];
    const bought = row('bought', '2024-05-01T10:00:00Z', COIN, 10, 'friend.near', 10);

    before(async () => {
        const realFetch = window.fetch;
        window.fetch = async (url, init) => (String(url) === 'https://1click.chaindefuser.com/v0/tokens'
            ? new Response(JSON.stringify(Object.values(FT).map(ft => ({ assetId: ft.contract_id, symbol: ft.symbol, decimals: ft.decimals, blockchain: 'near' }))),
                { status: 200, headers: { 'content-type': 'application/json' } })
            : realFetch(url, init));
        await setHistoricalPriceData('ZEC', 'NOK', { '2024-05-01': 100, '2024-05-02': 400 });
        await setHistoricalPriceData('USDC', 'NOK', { '2024-05-01': 10, '2024-05-02': 10 });
        for (const token of ['ZEC', 'USDC', 'NEAR']) setSkipFetchingPrices(token, 'NOK');
        clearPriceHistoryCache();
        await setReceivedAccounts({});
        await setExpenseAccounts({});
        await setAccounts(['acct.near']);
        await writeTransactions('acct.near', []);
    });
    after(() => setAccounts([]));

    it('sells for what came back, and moves nothing in or out of the portfolio', async () => {
        await writeFungibleTokenTransactions('acct.near', [
            row('got', '2024-05-02T10:00:05Z', USDC, 420, 'unknown-solver.near', 420),
            row('gave', '2024-05-02T10:00:00Z', COIN, -10, DEPOSIT, 0),
            bought,
        ]);
        const sold = await report(COIN);
        // 420 USDC is 4200, not the 4000 the coin closed at.
        expect(sold.profit).to.be.closeTo(3200, 0.01);
        expect(sold.realizations[0].swap.valuedBy).to.equal('stablecoin');
        const { flowTotals } = await allTokensReport({
            tokens: [{ contractId: COIN, symbol: 'ZEC' }, { contractId: USDC, symbol: 'USDC' }],
            periodStartDate: new Date('2024-05-02'), periodEndDate: new Date('2024-05-02'), convertToCurrency: 'NOK',
        });
        expect(flowTotals).to.deep.equal({ deposit: 0, withdrawal: 0 });
    });

    it('keeps the day price when the two sides are worth very different amounts', async () => {
        await writeFungibleTokenTransactions('acct.near', [
            row('got', '2024-05-02T10:00:05Z', USDC, 40, 'unknown-solver.near', 40),
            row('gave', '2024-05-02T10:00:00Z', COIN, -10, DEPOSIT, 0),
            bought,
        ]);
        expect((await report(COIN)).profit).to.be.closeTo(3000, 0.01);
    });

    it('realizes nothing on a trade that failed and was refunded', async () => {
        await writeFungibleTokenTransactions('acct.near', [
            row('back', '2024-05-02T10:00:06Z', COIN, 10, DEPOSIT, 10),
            row('gave', '2024-05-02T10:00:00Z', COIN, -10, DEPOSIT, 0),
            bought,
        ]);
        const day = await report(COIN);
        expect(day.withdrawal).to.equal(0);
        expect(day.profit ?? 0).to.equal(0);
    });
});

import { setHistoricalPriceData } from "../storage/domainobjectstore.js";
import { getEODPrice, getEODPriceMap, fetchHistoricalPricesFromArizGateway, clearPriceHistoryCache, __resetNoPriceTokens, __setRateTokensForTests, priceKeyFor, setSkipFetchingPrices, refreshStoredPriceHistories, isKnownNoPriceToken } from "./pricedata.js";
import { cacheTokenMetadata } from "../storage/token-metadata-cache.js";
import { mockWalletAuthenticationData, mockArizGatewayAccess } from "../arizgateway/arizgatewayaccess.spec.js";

describe('pricedata from Ariz gateway', () => {
    before(async function () {
        mockWalletAuthenticationData();
        await mockArizGatewayAccess();
    });
    it('should get NOK NEAR price data for day', async function () {
        await fetchHistoricalPricesFromArizGateway({currency: 'NOK', todate: '2024-05-30'});

        expect(await getEODPrice('NOK', '2021-02-23')).to.be.closeTo(32.04, 0.1);
        expect(await getEODPrice('NOK', '2022-01-16')).to.be.closeTo(169.67, 0.7);
        expect(await getEODPrice('NOK', '2023-12-25')).to.be.closeTo(38.79, 0.2);
        expect(await getEODPrice('NOK', '2023-12-27')).to.be.closeTo(43.64, 0.1);
        expect(await getEODPrice('NOK', '2024-02-29')).to.be.closeTo(41.2, 0.1);
        expect(await getEODPrice('NOK', '2024-03-01')).to.be.closeTo(41.1, 0.2);
        expect(await getEODPrice('NOK', '2024-03-26')).to.be.closeTo(79.92, 0.05);
    });
    it('should get price data for day', async function () {
        await fetchHistoricalPricesFromArizGateway({currency: 'USD', todate: '2024-05-30'});
        expect(await getEODPrice('USD', '2024-01-01')).to.be.closeTo(3.65425834, 0.00001);
    });
    it('loads a missing price automatically, without prompting', async function () {
        // GOODTOKEN is not in the gateway no-price set and has history available.
        // It must load silently - no "fetch price data?" modal.
        __resetNoPriceTokens();
        expect(await getEODPrice('NOK', '2024-01-01', 'GOODTOKEN')).to.be.closeTo(1.23, 0.0001);
        expect(document.querySelector('common-modal')).to.equal(null);
    });
    it('returns 0 without prompting for a token the gateway reports as having no price', async function () {
        // Gateway /api/prices/nopricetokens returns ["scamtoken"] (cached fixture).
        __resetNoPriceTokens();
        expect(await getEODPrice('NOK', '2024-01-01', 'SCAMTOKEN')).to.equal(0);
        expect(document.querySelector('common-modal')).to.equal(null);
    });
    it('treats an unknown token whose history comes back empty as unavailable, and does not refetch', async function () {
        // Not in the no-price set yet: it auto-fetches once (no prompt), gets an
        // empty history, returns 0, and the next date must not fetch again.
        __resetNoPriceTokens();
        expect(await getEODPrice('NOK', '2024-01-01', 'NEWSCAM')).to.equal(0);
        expect(await getEODPrice('NOK', '2024-01-02', 'NEWSCAM')).to.equal(0);
        expect(document.querySelector('common-modal')).to.equal(null);
    });
});

describe('price history is merged, never replaced', () => {
    before(async function () {
        mockWalletAuthenticationData();
        await mockArizGatewayAccess();
    });

    // A single missing date triggers a whole-history fetch, and the gateway
    // answers with whatever its own cache holds for that token — which can be far
    // less than what is already stored locally. Overwriting cost one real store
    // 4 252 days of BTC history, replaced by 19, the first time a 2026 BTC
    // transaction asked for a date the local file did not have.
    it('keeps dates the gateway did not return', async function () {
        const { getHistoricalPriceData, setHistoricalPriceData } =
            await import('../storage/domainobjectstore.js');

        const deepHistory = { '2014-07-18': 100, '2019-01-01': 200, '2024-01-01': 300 };
        await setHistoricalPriceData('NEAR', 'NOK', deepHistory);

        // The mocked gateway answers with its own (recent) window.
        await fetchHistoricalPricesFromArizGateway({ currency: 'NOK', todate: '2024-05-30' });

        const after = await getHistoricalPriceData('NEAR', 'NOK');
        for (const [date, price] of Object.entries(deepHistory)) {
            expect(after[date], `lost ${date}`).to.equal(price);
        }
        // And it did gain whatever the gateway had.
        expect(Object.keys(after).length).to.be.greaterThan(Object.keys(deepHistory).length);
    });

    it('is idempotent — a second fetch changes nothing', async function () {
        const { getHistoricalPriceData } = await import('../storage/domainobjectstore.js');
        await fetchHistoricalPricesFromArizGateway({ currency: 'NOK', todate: '2024-05-30' });
        const first = await getHistoricalPriceData('NEAR', 'NOK');
        await fetchHistoricalPricesFromArizGateway({ currency: 'NOK', todate: '2024-05-30' });
        const second = await getHistoricalPriceData('NEAR', 'NOK');
        expect(second).to.deep.equal(first);
    });
});

// A report asks for one date at a time out of a file holding every date. Summed
// over every token for a year that is thousands of reads of the same file, so the
// parse is held for the session.
describe('a price history is read once per session', () => {
    before(async function () {
        mockWalletAuthenticationData();
        await mockArizGatewayAccess();
        clearPriceHistoryCache();
    });

    it('serves later dates without re-reading storage', async function () {
        const { setHistoricalPriceData } = await import('../storage/domainobjectstore.js');
        await setHistoricalPriceData('CACHED', 'NOK', { '2024-01-01': 10, '2024-01-02': 20 });
        clearPriceHistoryCache();

        expect(await getEODPrice('NOK', '2024-01-01', 'CACHED')).to.equal(10);

        // Written behind the cache's back. Still the cached parse, because that is
        // what "read once" means — and why the writer has to invalidate.
        await setHistoricalPriceData('CACHED', 'NOK', { '2024-01-01': 999, '2024-01-02': 999 });
        expect(await getEODPrice('NOK', '2024-01-02', 'CACHED')).to.equal(20);

        clearPriceHistoryCache();
        expect(await getEODPrice('NOK', '2024-01-02', 'CACHED')).to.equal(999);
    });

    // The same object now goes to every caller, so one that wrote into it would
    // change what every later reader sees. Frozen, it throws at the write instead.
    it('hands out a history that cannot be written into', async function () {
        const { setHistoricalPriceData } = await import('../storage/domainobjectstore.js');
        await setHistoricalPriceData('FROZEN', 'NOK', { '2024-01-01': 10 });
        clearPriceHistoryCache();

        const map = await getEODPriceMap('NOK', 'FROZEN');
        expect(() => { map['2024-01-01'] = 0; }).to.throw();
    });
});

describe('a token priced by its contract, not its ticker', () => {
    // lst-pool.near calls itself stNEAR, exactly like Meta Pool's token. By
    // ticker the two are one price; by contract they are not.
    const DATE = '2026-09-28';
    before(async () => {
        __setRateTokensForTests(['lst-pool.near']);
        await setHistoricalPriceData('stNEAR', 'NOK', { [DATE]: 75.84 });
        await setHistoricalPriceData('lst-pool.near', 'NOK', { [DATE]: 51.67 });
        setSkipFetchingPrices('stNEAR', 'NOK');
        setSkipFetchingPrices('lst-pool.near', 'NOK');
        clearPriceHistoryCache();
    });
    after(() => __setRateTokensForTests(null));

    it('is keyed by its contract in every bucket', async () => {
        expect(await priceKeyFor('lst-pool.near')).to.equal('lst-pool.near');
        expect(await priceKeyFor('nep141:lst-pool.near')).to.equal('lst-pool.near');
        expect(await priceKeyFor('confidential:nep141:lst-pool.near')).to.equal('lst-pool.near');
        expect(await priceKeyFor('nep141:wrap.near')).to.equal(null);
    });

    it('takes the contract price, not the ticker price', async () => {
        expect(await getEODPrice('NOK', DATE, 'nep141:lst-pool.near')).to.equal(51.67);
        expect(await getEODPrice('NOK', DATE, 'confidential:nep141:lst-pool.near')).to.equal(51.67);
        expect(await getEODPrice('NOK', DATE, 'stNEAR')).to.equal(75.84);
        const map = await getEODPriceMap('NOK', 'nep141:lst-pool.near');
        expect(map[DATE]).to.equal(51.67);
    });
});

// Native USDC's contract is an implicit account, with no .near suffix. Behind the
// confidential: prefix it was not recognised as a contract, so its price was
// looked up under the raw id and the whole position was valued at 0.
describe('a confidential token is priced like the same asset outside the ledger', () => {
    const DATE = '2026-10-12';
    const USDC = '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1';
    const ids = [USDC, `nep141:${USDC}`, `confidential:nep141:${USDC}`];
    let realFetch;
    before(async () => {
        realFetch = window.fetch;
        // The gateway's no-price set, holding the raw id an earlier failed
        // lookup left there.
        window.fetch = (url, ...rest) => String(url).includes('/api/prices/nopricetokens')
            ? Promise.resolve(new Response(JSON.stringify([`confidential:nep141:${USDC}`])))
            : realFetch(url, ...rest);
        mockWalletAuthenticationData();
        __resetNoPriceTokens();
        __setRateTokensForTests([]);
        await cacheTokenMetadata(USDC, { symbol: 'USDC', decimals: 6, name: 'USDC' });
        await setHistoricalPriceData('USDC', 'NOK', { [DATE]: 9.56 });
        clearPriceHistoryCache();
    });
    after(() => {
        window.fetch = realFetch;
        __resetNoPriceTokens();
        __setRateTokensForTests(null);
    });

    for (const id of ids) {
        it(`${id.replace(USDC, '<native USDC>')} has the price of USDC`, async () => {
            expect(await getEODPrice('NOK', DATE, id)).to.equal(9.56);
            expect((await getEODPriceMap('NOK', id))[DATE]).to.equal(9.56);
            expect(await getEODPrice('USD', DATE, id)).to.equal(1);
            expect(await isKnownNoPriceToken(id)).to.equal(false);
        });
    }
});

describe('the rate-token listing when the gateway cannot be asked', () => {
    // A failed listing is not kept for the session, and the last listing this
    // browser saw stands in meanwhile.
    it('falls back to what it remembered', async () => {
        localStorage.setItem('ariz_rate_tokens', JSON.stringify(['lst-pool.near']));
        __setRateTokensForTests(null);
        // The test gateway route serves the listing, so this is the success path
        // writing the memory; the remembered value is what a failure returns.
        expect(await priceKeyFor('nep141:lst-pool.near')).to.equal('lst-pool.near');
        expect(JSON.parse(localStorage.getItem('ariz_rate_tokens'))).to.deep.equal(['lst-pool.near']);
        __setRateTokensForTests(null);
        localStorage.removeItem('ariz_rate_tokens');
    });
});

// A missing date fetches the whole history, and the session latch forgets on
// reload: every visit to the year report re-downloaded every token whose report
// asked for a date the gateway does not have.
describe('a hole in a history is not asked for again', () => {
    let historyRequests;
    let realFetch;
    before(async function () {
        mockWalletAuthenticationData();
        await mockArizGatewayAccess();
        __resetNoPriceTokens();
    });
    beforeEach(() => {
        historyRequests = 0;
        realFetch = window.fetch;
        window.fetch = (url, ...rest) => {
            if (String(url).includes('/api/prices/history')) historyRequests++;
            return realFetch(url, ...rest);
        };
    });
    afterEach(() => { window.fetch = realFetch; });

    it('does not fetch for a date older than the newest it holds', async function () {
        await setHistoricalPriceData('HOLEY', 'NOK', { '2024-01-01': 10, '2024-01-03': 30 });
        clearPriceHistoryCache();
        expect(await getEODPrice('NOK', '2024-01-02', 'HOLEY')).to.equal(0);
        expect(historyRequests).to.equal(0);
    });

    it('still fetches for a date after the newest it holds', async function () {
        await setHistoricalPriceData('STALE', 'NOK', { '2024-01-01': 10 });
        clearPriceHistoryCache();
        expect(await getEODPrice('NOK', '2024-01-05', 'STALE')).to.equal(50);
        expect(historyRequests).to.equal(1);
    });
});

// "Load from server" is where a hole is filled: the report no longer asks for
// a date older than the newest it holds.
describe('load from server brings the stored prices up to date', () => {
    before(async function () {
        mockWalletAuthenticationData();
        await mockArizGatewayAccess();
        __resetNoPriceTokens();
    });

    it('fills a hole the report would not ask for', async function () {
        await setHistoricalPriceData('REFRESHME', 'NOK', { '2024-01-01': 10, '2024-01-03': 30 });
        clearPriceHistoryCache();
        expect(await getEODPrice('NOK', '2024-01-02', 'REFRESHME')).to.equal(0);

        const result = await refreshStoredPriceHistories(() => {}, { histories: [{ token: 'REFRESHME', currency: 'nok' }] });

        expect(result).to.deep.equal({ updated: 1, failed: [] });
        expect(await getEODPrice('NOK', '2024-01-02', 'REFRESHME')).to.equal(20);
    });

    // Every gateway request used to put "Loading data from Ariz gateway" on the
    // bar, so the refresh's own "Updating prices" never stayed long enough to read.
    it('leaves the progress bar saying what it is updating', async function () {
        const { setProgressbarValue } = await import('../ui/progress-bar.js');
        await setHistoricalPriceData('REFRESHME', 'NOK', { '2024-01-01': 10 });
        await refreshStoredPriceHistories((done, total, token, currency) => {
            if (token) setProgressbarValue(done / total, `Updating prices: ${token} in ${currency.toUpperCase()}`);
        }, { histories: [{ token: 'REFRESHME', currency: 'nok' }] });
        const text = document.querySelector('progress-bar').shadowRoot.querySelector('.progress-text').textContent;
        setProgressbarValue(null);
        expect(text).to.include('Updating prices: REFRESHME in NOK');
    });

    it('passes over a token the gateway knows has no price', async function () {
        // The gateway's no-price set holds "scamtoken" (cached fixture).
        const result = await refreshStoredPriceHistories(() => {}, { histories: [{ token: 'SCAMTOKEN', currency: 'nok' }] });
        expect(result).to.deep.equal({ updated: 0, failed: [] });
    });

    it('lists each stored history once, whatever the casing of its directory', async function () {
        const { listStoredPriceHistories } = await import('../storage/domainobjectstore.js');
        await setHistoricalPriceData('REFRESHME', 'NOK', { '2024-01-01': 10 });
        await setHistoricalPriceData('REFRESHME', 'USD', { '2024-01-01': 1 });
        const mine = (await listStoredPriceHistories()).filter(h => h.token.toUpperCase() === 'REFRESHME');
        expect(mine.map(h => h.currency).sort()).to.deep.equal(['nok', 'usd']);
    });

    // The listing has . and .. in it, and .. is the store's root. Taken for a
    // token, it made accounts.json and currencylist.json price files, and the
    // refresh asked the gateway for basetoken=.. — one answer away from
    // writing prices over the account list.
    it('lists no history outside the price directory', async function () {
        const { listStoredPriceHistories } = await import('../storage/domainobjectstore.js');
        const { writeFile } = await import('../storage/gitstorage.js');
        // The in-memory store does not resolve .. the way the real filesystem
        // does, so the root's file is put where pricehistory/.. finds it.
        await writeFile('pricehistory/../accounts.json', JSON.stringify(['test.near']));
        await setHistoricalPriceData('REFRESHME', 'NOK', { '2024-01-01': 10 });
        const tokens = (await listStoredPriceHistories()).map(h => h.token);
        expect(tokens.filter(t => t.startsWith('.'))).to.deep.equal([]);
    });
});

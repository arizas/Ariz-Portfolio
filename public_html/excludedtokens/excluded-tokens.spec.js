// Excluded tokens are shown on the Excluded tokens page and nowhere else, and a
// hostile token name is text on every page. One store, every page that shows
// tokens.
import './excluded-tokens-page.component.js';
import { formatBalance } from './excluded-tokens-page.component.js';
import '../counterparties/counterparties-page.component.js';
import '../portfolio/portfolio-page.component.js';
import '../transactions/transactions-page.component.js';
import '../yearreport/yearreport-page.component.js';
import '../yearreport/yearreport-print.component.js';
import '../yearreport/yearsummary-alltokens-print.component.js';
import { calculatePortfolio, clearPortfolioCache } from '../portfolio/portfolio-data.js';
import { createDataSession } from '../dataagent/data-api.js';
import { setSkipFetchingPrices } from '../pricedata/pricedata.js';
import { clearMemoryCache } from '../storage/token-metadata-cache.js';
import { writeFile } from '../storage/gitstorage.js';
import {
    getReceivedAccounts, getTokenExclusions, setAccounts, setCurrencyList, setHomeCurrency, setReceivedAccounts, setTokenExclusions, writeAccountingRecords,
    writeFungibleTokenTransactions, writeTransactions,
} from '../storage/domainobjectstore.js';

const ME = 'me.near';
const SCAM = 'Claim at https://event.refinances.online';
// Harmless when parsed, visible in the DOM if it is.
const MARKUP = '<b class="injected">MOON</b>"\'';
const TOKENS = [
    { id: 'good.near', symbol: 'GOOD', from: 'friend.near' },
    { id: 'markup.near', symbol: MARKUP, from: 'friend.near' },
    { id: 'scam-airdrop.near', symbol: SCAM, from: 'scammer.near' },
    { id: 'chosen.near', symbol: 'CHOSEN', from: 'chooser.near' },
];
const ns = (day) => String(BigInt(Date.UTC(new Date().getUTCFullYear(), 0, day)) * 1_000_000n);
const HIDDEN = [/scam-airdrop/, /scammer\.near/, /refinances/, /CHOSEN/, /chosen\.near/, /chooser\.near/];

function expectNoneHidden(text, where) {
    for (const pattern of HIDDEN) expect(pattern.test(text), `${pattern} on ${where}`).to.equal(false);
}
// A boolean, not the element: a failure carrying a DOM node takes the runner down.
function expectInert(root, where) {
    expect(!!root.querySelector('.injected'), `markup from a name was parsed on ${where}`).to.equal(false);
}
async function until(condition, what) {
    for (let n = 0; n < 200; n++) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${what}`);
}

describe('excluded tokens', () => {
    const realFetch = window.fetch;
    const realBootstrap = window.bootstrap;

    before(async () => {
        window.bootstrap = { Modal: class { show() { } } };
        window.fetch = async (url) => (String(url).includes('nopricetokens') || String(url).includes('chaindefuser')
            ? new Response('[]', { status: 200 }) : new Response('{}', { status: 404 }));
        await setAccounts([ME]);
        await setCurrencyList(['usd']);
        await setHomeCurrency('usd');
        await writeFile('token-metadata.json', JSON.stringify(Object.fromEntries(
            TOKENS.map(({ id, symbol }) => [id, { symbol, decimals: 2 }]))));
        clearMemoryCache();
        for (const token of ['', 'NEAR', ...TOKENS.flatMap(({ id, symbol }) => [id, symbol])]) setSkipFetchingPrices(token, 'usd');
        await writeFungibleTokenTransactions(ME, TOKENS.map(({ id, symbol, from }, i) => ({
            transaction_hash: `hash${i}`, block_height: 110 + i, block_timestamp: ns(2), account_id: ME, involved_account_id: from,
            delta_amount: '1234567', balance: '1234567', ft: { contract_id: id, symbol, decimals: 2 },
        })));
        await writeTransactions(ME, [
            // The scammer's call, which moved none of the account's NEAR.
            { hash: 'hash2', block_height: 112, block_timestamp: ns(2), signer_id: 'scammer.near', receiver_id: 'scam-airdrop.near', balance: '5000000000000000000000000' },
            { hash: 'near0', block_height: 100, block_timestamp: ns(1), signer_id: 'friend.near', receiver_id: ME, balance: '5000000000000000000000000' },
        ]);
        await writeAccountingRecords(ME, {
            version: 2, accountId: ME, metadata: {},
            records: TOKENS.map(({ id, from }, i) => ({
                block_height: 110 + i, block_timestamp: new Date(Number(BigInt(ns(2)) / 1_000_000n)).toJSON(), token_id: id,
                amount: '1234567', balance_before: '0', balance_after: '1234567', counterparty: from, tx_hash: `hash${i}`,
            })),
        });
    });
    beforeEach(() => setTokenExclusions({ excluded: [{ contractId: 'chosen.near', symbol: 'CHOSEN' }], kept: [] }));
    after(async () => {
        window.fetch = realFetch;
        window.bootstrap = realBootstrap;
        await writeFungibleTokenTransactions(ME, []);
        await writeTransactions(ME, []);
        await setAccounts([]);
        await setReceivedAccounts({});
        await setTokenExclusions({ excluded: [], kept: [] });
        clearPortfolioCache();
    });

    describe('on their own page', () => {
        let page;
        const row = (id) => page.shadowRoot.querySelector(`[data-contract-id="${id}"]`);
        beforeEach(async () => {
            page = document.createElement('excluded-tokens-page');
            await page.readyPromise;
        });

        it('are listed with balance and reason, apart from the others, as text', () => {
            const excluded = page.shadowRoot.querySelector('#excludedlist');
            expect(excluded.children.length).to.equal(2);
            expect(row('scam-airdrop.near').textContent).to.include('hxxps[:]//event[.]').and.to.include('Balance: 12\u202f345.67')
                .and.to.include('web address');
            expect(row('chosen.near').textContent).to.include('Excluded by you');
            expect(excluded.contains(row('good.near'))).to.equal(false);
            expect(row('markup.near').querySelector('.token-name').textContent).to.equal(MARKUP);
            expectInert(page.shadowRoot, 'the excluded tokens page');
            expect(page.shadowRoot.querySelectorAll('#lists a').length).to.equal(0);
        });

        it('can be included again, and others excluded', async () => {
            row('scam-airdrop.near').querySelector('button').click();
            await until(() => row('scam-airdrop.near').querySelector('button').textContent === 'Exclude', 'the token to be included');
            expect((await getTokenExclusions()).kept).to.deep.equal(['scam-airdrop.near']);
            row('good.near').querySelector('button').click();
            await until(() => row('good.near').querySelector('button').textContent === 'Include again', 'the token to be excluded');
            expect((await getTokenExclusions()).excluded.map((t) => t.contractId)).to.deep.equal(['chosen.near', 'good.near']);
        });
    });

    it('shows balances exactly', () => {
        expect(formatBalance(null, 2)).to.equal('–');
        expect(formatBalance(0n, 24)).to.equal('0');
        expect(formatBalance(5n, 2)).to.equal('0.05');
        expect(formatBalance(-1234567800n, 2)).to.equal('-12\u202f345\u202f678');
        expect(formatBalance(1234n, 0)).to.equal('1\u202f234');
    });

    it('are not in the portfolio, also when the list changes after it was computed', async () => {
        const from = `${new Date().getUTCFullYear()}-01-01`;
        const tokens = async () => (await calculatePortfolio('usd', from)).holdings.map((h) => h.token);
        expect(await tokens()).to.have.members(['', 'good.near', 'markup.near']);
        await setTokenExclusions({ excluded: [], kept: [] });
        expect(await tokens()).to.include('chosen.near');

        await setTokenExclusions({ excluded: [{ contractId: 'chosen.near', symbol: 'CHOSEN' }], kept: [] });
        const page = document.createElement('portfolio-page');
        document.body.append(page);
        try {
            await until(() => page.shadowRoot.querySelectorAll('.holding-card').length > 0, 'the holdings');
            expect(page.shadowRoot.textContent).to.include('GOOD').and.to.include(MARKUP);
            expectNoneHidden(page.shadowRoot.textContent, 'the portfolio page');
            expectInert(page.shadowRoot, 'the portfolio page');
        } finally {
            page.remove();
        }
    });

    it('are not on the transactions page', async () => {
        const page = document.createElement('transactions-page');
        await page.readyPromise;
        await page.updateView(ME);
        const text = page.shadowRoot.textContent;
        expect(text).to.include('good.near').and.to.include('markup.near');
        expectNoneHidden(text, 'the transactions page');
        expectInert(page.shadowRoot, 'the transactions page');
    });

    it('are not on the counterparties page, and saving it keeps what their senders were classified as', async () => {
        await setReceivedAccounts({ 'chooser.near': { description: 'kept' } });
        const page = document.createElement('counterparties-page');
        await page.readyPromise;
        const body = page.shadowRoot.getElementById('counterpartyTableBody');
        expect(body.textContent).to.include('friend.near').and.to.include('MOON');
        expectNoneHidden(body.textContent, 'the counterparties page');
        expectInert(body, 'the counterparties page');
        await page.save();
        expect(await getReceivedAccounts()).to.deep.equal({ 'chooser.near': { description: 'kept' } });
    });

    it('are not on the year report page', async () => {
        const page = document.createElement('year-report-page');
        document.body.append(page);
        try {
            const select = page.shadowRoot.querySelector('#tokenselect');
            await until(() => [...select.options].some((o) => o.value === 'markup.near') && page.tokenSelect, 'the token list');
            const text = [...select.options].map((o) => `${o.value} ${o.text}`).join('\n');
            expect(text).to.include('good.near').and.to.include('MOON');
            expectNoneHidden(text, 'the year report page');
            expectInert(page.shadowRoot, 'the year report page');
            await page.updateView('usd', 2, select.querySelector('option').value);
            expectNoneHidden(page.shadowRoot.textContent, 'the year report');
        } finally {
            page.remove();
        }
    });

    it('are not in the print of every token', async () => {
        const search = new URLSearchParams(location.search);
        for (const [key, value] of Object.entries({ year: new Date().getUTCFullYear(), month: 0, nummonths: 12, currency: '' })) search.set(key, value);
        const before = location.href;
        history.replaceState(null, '', `?${search}`);
        let print;
        try {
            print = document.createElement('yearsummary-alltokens-print');
        } finally {
            history.replaceState(null, '', before);
        }
        const text = () => print.shadowRoot.getElementById('summarytablebody').textContent;
        await until(() => text().includes('MOON'), 'the print');
        // Read in the store's order, so an excluded one after it needs a moment.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(text()).to.include('GOOD');
        expectNoneHidden(text(), 'the print');
        expectInert(print.shadowRoot, 'the print');
    });

    it('are not in what the assistant reads, but for their contracts on the exclude list', async () => {
        const { api } = createDataSession();
        for (const dataset of ['records', 'ftTransactions']) {
            const { rows } = await api.query({ dataset, account: ME });
            expect(rows.length, dataset).to.equal(2);
            expectNoneHidden(JSON.stringify(rows), dataset);
        }
        expect((await api.query({ dataset: 'tokenExclusions' })).rows).to.have.deep.members([
            { status: 'excluded', contractId: 'chosen.near', reason: undefined },
            { status: 'excluded', contractId: 'scam-airdrop.near', reason: undefined },
        ]);
    });
});

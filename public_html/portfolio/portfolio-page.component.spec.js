import './portfolio-page.component.js';

// The element wires its shadow-DOM references in the constructor, so the render
// methods can be exercised on a detached instance with no FIFO pass, no OPFS and
// no network.
function makePage(decomposition) {
    const el = document.createElement('portfolio-page');
    el.currentCurrency = 'nok';
    el.currentFromDate = '2026-01-01';
    el.__calculateFlowDecomposition = async () => decomposition;
    return el;
}

const base = {
    ok: true, currency: 'nok', fromDate: '2026-01-01',
    opening: 155541, closing: 303974,
    deposits: 120000, income: 2400, withdrawals: 10000,
    netFlow: 112400, gain: 36033, yieldReceived: 0,
    stakingRewards: 0, rewards: 0, valueChange: 36033,
    internal: [], ignoredNoMarket: [],
    reconciliation: { available: true, agrees: true, difference: 0 },
};

describe('where the money came from', () => {
    it('answers whether the money was added or earned', async () => {
        const el = makePage(base);
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(el.flowsSection.hidden).to.equal(false);
        expect(text).to.include('was money you added');
        expect(text).to.include('was earned');
    });

    // "Earned" covered two things that are not alike: rewards you were paid,
    // and the price moving. On one real year seven eighths of it was price,
    // under one word that reads as income.
    it('separates what was paid to you from what merely changed in value', async () => {
        const el = makePage({ ...base, rewards: 11511.62, valueChange: 80951.29, gain: 92462.91 });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('Rewards received');
        expect(text).to.include('Value change');
        expect(text).to.include('was paid to you as rewards');
        expect(text).to.include('gained');
    });

    it('says rewards are yours and a change in value is not certain', async () => {
        const el = makePage({ ...base, rewards: 500, valueChange: 35533 });
        await el.renderFlows();
        expect(el.flowsEl.textContent.replace(/\s+/g, ' '))
            .to.include('neither received nor certain');
    });

    it('keeps the plain wording when nothing was paid out', async () => {
        const el = makePage(base);
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.not.include('Rewards received');
        expect(text).to.include('was earned');
    });

    it('names a fall in value as a loss', async () => {
        const el = makePage({ ...base, rewards: 300, valueChange: -4000, gain: -3700 });
        await el.renderFlows();
        expect(el.flowsEl.textContent.replace(/\s+/g, ' ')).to.include('lost in value');
    });

    it('shows the pieces that make up the change', async () => {
        const el = makePage(base);
        await el.renderFlows();
        const text = el.flowsEl.textContent;
        expect(text).to.include('Opening');
        expect(text).to.include('Added in');
        expect(text).to.include('Income received');
        expect(text).to.include('Taken out');
        expect(text).to.include('Added, net');
        expect(text).to.include('Value change');
    });

    it('leaves out rows that are zero', async () => {
        const el = makePage({ ...base, income: 0, withdrawals: 0 });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.not.include('Income received');
        expect(el.flowsEl.textContent).to.not.include('Taken out');
    });

    // How many swaps were recognised does not change how far to trust the rows
    // above — swaps never appear in them, so saying they were excluded can only
    // suggest something is missing that is not. It belongs in the year report's
    // combined view, where the reader can see both.
    it('does not report its own bookkeeping', async () => {
        const el = makePage({ ...base, internal: [{}, {}, {}, {}], transfers: [{}, {}] });
        await el.renderFlows();
        const text = el.flowsEl.textContent;
        expect(text).to.not.include('recognised and excluded');
        expect(text).to.not.include('between your own buckets');
    });

    it('still says what was left out of the figures', async () => {
        const el = makePage({ ...base, ignoredNoMarket: ['SCAM'] });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('left out');
        expect(el.flowsEl.textContent).to.include('SCAM');
    });

    // Gas is deductible, and today it is buried in the value change rather than
    // shown as a cost. Saying so is the difference between a figure a reader can
    // use and one they cannot.
    it('says where gas ended up', async () => {
        const el = makePage({ ...base, transactionCosts: [{ symbol: 'NEAR', value: 0.4 }] });
        await el.renderFlows();
        expect(el.flowsEl.textContent.replace(/\s+/g, ' '))
            .to.include('inside the value change rather than shown as a cost');
    });

    // The row itself says rewards were received; repeating the mechanics under
    // it told the reader nothing about whether to trust the number.
    it('says rewards are yours and a value change is not certain', async () => {
        const el = makePage({ ...base, yieldReceived: 250, rewards: 250, valueChange: 35783 });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('Rewards received');
        expect(text).to.include('neither received nor certain');
    });

    it('names tokens it ignored for having no market', async () => {
        const el = makePage({ ...base, ignoredNoMarket: ['SCAM', 'LONK'] });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('SCAM, LONK');
    });

    it('reads a fall as money taken out plus a loss', async () => {
        const el = makePage({
            ...base, opening: 300000, closing: 200000,
            deposits: 0, income: 0, withdrawals: 60000, netFlow: -60000, gain: -40000,
        });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('decrease');
        expect(text).to.include('was money you took out');
        expect(text).to.include('was lost');
    });
});

describe('when it will not answer', () => {
    it('refuses rather than guessing at an unpriced movement', async () => {
        const el = makePage({
            ok: false, reason: 'unpriced-flows',
            unpriced: [{ token: 'nbtc.bridge.near', symbol: 'BTC', date: '2026-07-08', units: 1 }],
        });
        await el.renderFlows();
        expect(el.flowsSection.hidden).to.equal(false);
        expect(el.flowsEl.textContent).to.include('Not calculated');
        expect(el.flowsEl.textContent).to.include('BTC');
    });

    // A hole in a token's price history and a gateway that would not answer
    // produce the same refusal, and only one of them is the token's doing.
    // Blaming BTC when nobody is signed in sends the reader looking for a gap
    // that is not there.
    it('says the session expired rather than blaming the token', async () => {
        const el = makePage({
            ok: false, reason: 'unpriced-flows',
            unpriced: [{ token: 'nbtc.bridge.near', symbol: 'BTC', date: '2026-07-08', units: 1 }],
            historyUnavailable: { signature: true },
        });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('session has expired');
        expect(el.flowsEl.textContent).to.include('Sign in again');
    });

    it('says what the gateway did when it was the gateway', async () => {
        const el = makePage({
            ok: false, reason: 'unpriced-flows',
            unpriced: [{ token: 'nbtc.bridge.near', symbol: 'BTC', date: '2026-07-08', units: 1 }],
            historyUnavailable: { gateway: 'Ariz gateway did not answer /api/prices/history within 12 s' },
        });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('did not answer');
    });

    // Nothing to explain when the prices were there all along: the token really
    // does have a gap, and an extra line would only muddy that.
    it('says nothing about the gateway when the gateway was fine', async () => {
        const el = makePage({
            ok: false, reason: 'unpriced-flows',
            unpriced: [{ token: 'nbtc.bridge.near', symbol: 'BTC', date: '2026-07-08', units: 1 }],
        });
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('BTC');
        expect(el.flowsEl.textContent).to.not.include('session has expired');
    });

    // The chart used to draw here. getEODPriceMap swallowed everything and
    // handed back an empty map, which reads as a price of zero on every day —
    // a picture of the portfolio being worth nothing, with nothing on it to say
    // otherwise. Refusing is right; the two causes have different remedies, so
    // the refusal names which one it is.
    it('names the signature it is waiting for instead of drawing zeros', async () => {
        const el = document.createElement('portfolio-page');
        el.currentCurrency = 'nok';
        el.currentFromDate = '2026-01-01';
        el.__calculatePortfolioSeries = async () => {
            const e = new Error('Sign in to the Ariz gateway to load /api/prices/history');
            e.name = 'SignatureRequiredError';
            throw e;
        };
        await el.renderChart();
        expect(el.valueChart.textContent).to.include('Sign in to the Ariz gateway');
    });

    it('repeats what the gateway said when the gateway went quiet', async () => {
        const el = document.createElement('portfolio-page');
        el.currentCurrency = 'nok';
        el.currentFromDate = '2026-01-01';
        el.__calculatePortfolioSeries = async () => {
            const e = new Error('Ariz gateway did not answer /api/prices/history within 12 s');
            e.name = 'PriceServiceNotAnsweringError';
            throw e;
        };
        await el.renderChart();
        expect(el.valueChart.textContent).to.include('did not answer');
    });

    // A bare "does not match" is not actionable. The usual cause is one side
    // priced from the wrong asset, so the refusal has to name the sides.
    it('names the transactions it could not tell apart from a swap', async () => {
        const el = makePage({
            ok: false, reason: 'ambiguous-swap',
            suspect: [{
                swapKey: 'x', date: '2026-05-02', gap: 0.9,
                inValue: 1000, outValue: 100, net: 900, legs: 2,
                outTokens: ['MOON'], inTokens: ['NEAR'],
            }],
        });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('Not calculated');
        expect(text).to.include('too far apart to be a swap');
        expect(text).to.include('2026-05-02');
        expect(text).to.include('MOON');
        expect(text).to.include('NEAR');
        expect(text).to.include('90 % apart');
    });

    it('caps how many it lists and says how many more there are', async () => {
        const suspect = Array.from({ length: 11 }, (_, i) => ({
            swapKey: `k${i}`, date: '2026-05-02', gap: 0.9, inValue: 10, outValue: 1,
            outTokens: ['A'], inTokens: ['B'],
        }));
        const el = makePage({ ok: false, reason: 'ambiguous-swap', suspect });
        await el.renderFlows();
        expect(el.flowsEl.querySelectorAll('.flow-row').length).to.equal(8);
        expect(el.flowsEl.textContent).to.include('and 3 more');
    });

    // A disagreement is shown rather than hidden, and does not guess at a cause.
    // The one that shipped this warning for a while turned out to be the check's
    // own blind spot, not the figures — see the one-sided movements above.
    it('surfaces a disagreement with the FIFO ledger', async () => {
        const el = makePage({
            ...base,
            reconciliation: { available: true, agrees: false, difference: -4200 },
        });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('may be wrong by as much as');
        expect(text).to.include('do not rely on the split');
    });

    it('says nothing about reconciliation when the two agree', async () => {
        const el = makePage(base);
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.not.include('may be wrong by as much as');
    });

    it('hides itself when the calculation throws', async () => {
        const el = document.createElement('portfolio-page');
        el.currentCurrency = 'nok';
        el.currentFromDate = '2026-01-01';
        el.__calculateFlowDecomposition = async () => { throw new Error('offline'); };
        await el.renderFlows();
        expect(el.flowsSection.hidden).to.equal(true);
    });
});

describe('movements it could not price but could bound', () => {
    it('says what was skipped and what it could be worth at most', async () => {
        const el = makePage({
            ...base,
            immaterial: [
                { token: 'npro.nearmobile.near', symbol: 'NPRO', date: '2026-08-19', units: 20, estimatedValue: 40 },
                { token: 'aa-harvest-moon.near', symbol: 'MOON', date: '2026-08-19', units: 100, estimatedValue: 2.3 },
            ],
        });
        await el.renderFlows();
        const text = el.flowsEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('2 movements in NPRO, MOON had no price on the day');
        expect(text).to.include('too little to change the split');
    });

    it('says nothing when everything was priced', async () => {
        const el = makePage(base);
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.not.include('had no price on the day');
    });
});

describe('gas', () => {
    it('counts the transactions gas was paid on', async () => {
        const el = makePage({ ...base, transactionCosts: [{ symbol: 'NEAR', value: 0.4 }, { symbol: 'NEAR', value: 0.2 }] });
        await el.renderFlows();
        expect(el.flowsEl.textContent.replace(/\s+/g, ' ')).to.include('Gas on 2 transactions');
    });
});

// The year report's combined view shows the same two figures, computed by the
// same code. Putting the two pages side by side, the numbers matched and the
// words did not, which makes one look like a different measurement.
describe('the same figure is called the same thing', () => {
    it('uses the words the combined year report uses', async () => {
        const el = makePage(base);
        await el.renderFlows();
        const text = el.flowsEl.textContent;
        expect(text).to.include('Added in');
        expect(text).to.include('Taken out');
        expect(text).to.not.include('Deposits in');
        expect(text).to.not.include('Withdrawals out');
    });
});

// "Now" was the page's word for figures it did not date.
describe('which day the figures are from', () => {
    const portfolio = {
        currency: 'nok', fromDate: '2026-01-01', valuationDate: '2026-12-30',
        totalValue: 1000, totalWithStaked: 1000, ibValue: 800, ibWithStaked: 950, stakedAmount: 0,
        totalRealized: 0, totalUnrealized: 200, unrealizedChange: 150, totalResult: 150, totalUnrealizedPct: 25,
        holdings: [],
    };

    it('dates the total and the balance by the day they are valued on', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio);
        const text = el.summaryEl.textContent.replace(/\s+/g, ' ');
        expect(text).to.include('Total value · 30.12.2026');
        expect(text).to.include('daily prices of 30.12.2026');
        expect(text).to.not.match(/\bnow\b/i);
    });

    it('shows the change in unrealized as the period\'s, and names the rest', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio);
        const card = el.summaryEl.querySelectorAll('.metric-card')[1];
        expect(card.querySelector('.value').textContent.replace(/\D/g, '')).to.equal('15000');
        expect(card.querySelector('.cap').textContent).to.match(/200.00 NOK since purchase/);
    });

    it('opens with what was staked then, also when nothing is staked now', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio);
        const opening = el.summaryEl.querySelector('.balance-card .bal-value').textContent;
        expect(opening.replace(/\D/g, '')).to.equal('95000');
    });

    it('carries the day into where the money came from', async () => {
        const el = makePage(base);
        el.render(portfolio);
        await el.renderFlows();
        expect(el.flowsEl.textContent).to.include('30.12.2026');
    });
});

describe('what is shown as staked', () => {
    const digits = (el) => el.textContent.replace(/[^\d+]/g, '');
    const portfolio = (over) => ({
        currency: 'nok', fromDate: '2026-01-01', valuationDate: '2026-12-30', holdings: [],
        totalValue: 1000, totalCost: 0, totalUnrealized: 0, unrealizedChange: 0, totalUnrealizedPct: null, totalRealized: 0, totalResult: 0,
        ibValue: 0, ibWithStaked: 0, totalWithStaked: 1000, stakedAmount: 0, stakedValue: 0, ...over,
    });
    const stnear = {
        token: 'nep141:lst-pool.near', symbol: 'stNEAR', displaySymbol: 'stNEAR', amount: 38, price: 10.5, value: 400,
        costBasis: 400, unrealized: 0, unrealizedPct: 0, realized: 0, ibAmount: 0, ibValue: 0, liquidStaking: true, stakedNear: 40,
    };

    it('splits a liquid-staking token out of the liquid part, on its own card only', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio({ holdings: [stnear], liquidStakingValue: 400, liquidStakingNear: 40 }));
        expect(digits(el.summaryEl.querySelector('.hero-sub'))).to.match(/^60000\+4000040/);
        expect(el.holdingsEl.querySelectorAll('.holding-card').length).to.equal(1);
        expect(el.holdingsEl.textContent).to.include('NEAR staked');
    });

    it('adds it to what is in a staking pool', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio({ holdings: [stnear], liquidStakingValue: 400, liquidStakingNear: 40, stakedAmount: 10, stakedValue: 100, totalWithStaked: 1100 }));
        expect(digits(el.summaryEl.querySelector('.hero-sub'))).to.match(/^60000\+5000050/);
        expect(el.holdingsEl.querySelectorAll('.holding-card').length).to.equal(1);
        expect(el.holdingsEl.querySelectorAll('.holding-line').length).to.equal(2);
    });

    it('says nothing about staking when nothing is staked', () => {
        const el = document.createElement('portfolio-page');
        el.render(portfolio({ liquidStakingValue: 0, liquidStakingNear: 0 }));
        expect(el.summaryEl.querySelector('.hero-sub')).to.equal(null);
    });
});

describe('which holdings get a card', () => {
    const holding = over => ({
        token: 'nep141:x.near', symbol: 'X', displaySymbol: 'X',
        amount: 1, price: 10, value: 10, costBasis: 5, unrealized: 5, unrealizedPct: 100,
        priceMissing: false, missingCostBasis: false, realized: 0,
        ibAmount: 0, ibCostBasis: 0, ibValue: 0, ...over,
    });
    const render = holdings => {
        const el = document.createElement('portfolio-page');
        el.render({
            currency: 'nok', fromDate: '2026-01-01', valuationDate: '2026-12-30', holdings,
            totalValue: 10, totalCost: 5, totalUnrealized: 5, unrealizedChange: 5, totalUnrealizedPct: 100,
            totalRealized: 4746.53, totalResult: 4751.53,
            ibValue: 0, ibWithStaked: 0, totalWithStaked: 10, stakedAmount: 0,
        });
        return el;
    };

    it('leaves out a token sold out of, and keeps its realized result in the total', () => {
        const el = render([
            holding({ displaySymbol: 'HELD' }),
            holding({ displaySymbol: 'SOLD', amount: 0, price: null, value: null, unrealized: null, realized: 4746.53 }),
            holding({ displaySymbol: 'OPENED', amount: 0, price: null, value: null, unrealized: null, ibAmount: 1, ibValue: 1047.04 }),
        ]);
        const symbols = [...el.holdingsEl.querySelectorAll('.holding-symbol')].map(e => e.textContent);
        expect(symbols).to.deep.equal(['HELD']);
        expect(el.summaryEl.textContent.replace(/\D/g, '')).to.include('474653');
    });

    it('keeps a token that is held but has no price', () => {
        const el = render([holding({ displaySymbol: 'nZHIPU', amount: 3.0173, price: null, value: null, unrealized: null, priceMissing: true })]);
        expect(el.holdingsEl.textContent).to.include('nZHIPU');
        expect(el.holdingsEl.textContent).to.include('no price');
    });
});

describe('the holdings overview', () => {
    const holding = over => ({
        token: 'x.near', symbol: 'X', displaySymbol: 'X', amount: 1, price: 10, value: 10, costBasis: 10,
        unrealized: 0, unrealizedPct: 0, priceMissing: false, missingCostBasis: false, realized: 0,
        ibAmount: 0, ibCostBasis: 0, ibValue: 0, ...over,
    });
    const TLO = 'confidential:nep141:eth-0x0f38f1ce62776d4a0038bc6cac66877a5687383b.omft.near';
    const holdings = [
        holding({ token: 'nep141:lst-pool.near', symbol: 'stNEAR', displaySymbol: 'stNEAR ( NEAR Intents )', amount: 97, value: 5000, costBasis: 7000, unrealized: -2000, liquidStaking: true, stakedNear: 100 }),
        holding({ token: TLO, symbol: 'TLO', displaySymbol: 'TLO ( Confidential )', amount: 300, value: 3000, costBasis: 2900, unrealized: 100 }),
        holding({ token: 'confidential:nep141:wrap.near', symbol: 'wNEAR', displaySymbol: 'wNEAR ( Confidential )', amount: 30, value: 1500, costBasis: 1000, unrealized: 500, realized: -40 }),
        holding({ token: '', symbol: 'NEAR', displaySymbol: 'NEAR', amount: 10, value: 494, costBasis: 100, unrealized: 394, realized: 900, ibAmount: 5, ibValue: 60 }),
        holding({ token: 'eth.near', symbol: 'ETH', displaySymbol: 'ETH', value: 4 }),
        holding({ token: 'npro.near', symbol: 'NPRO', displaySymbol: 'NPRO', value: 2 }),
        holding({ token: 'zec.near', symbol: 'ZEC', displaySymbol: 'ZEC', amount: 0, price: null, value: null, unrealized: null, costBasis: 0, realized: 140 }),
    ];
    const render = (list = holdings, over = {}) => {
        const el = document.createElement('portfolio-page');
        el.render({
            currency: 'nok', fromDate: '2026-01-01', valuationDate: '2026-12-30', holdings: list,
            totalValue: 10000, totalCost: 0, totalUnrealized: 0, unrealizedChange: 0, totalUnrealizedPct: null,
            totalRealized: 1000, totalResult: 1000, ibValue: 0, ibWithStaked: 0, totalWithStaked: 10000, stakedAmount: 0, ...over,
        });
        return el;
    };
    const text = (node) => node.textContent.replace(/\s+/g, ' ');
    const digits = (node) => node.textContent.replace(/[^\d-]/g, '');

    it('puts one asset together from every place it is kept', () => {
        const [near] = render().holdingsEl.querySelectorAll('.holding-card');
        expect(near.querySelector('.holding-symbol').textContent).to.equal('NEAR');
        expect(text(near.querySelector('.holding-amount'))).to.include('140 NEAR');
        expect(digits(near.querySelector('.holding-value'))).to.equal('699400');
        expect(digits(near.querySelector('.holding-cost'))).to.equal('810000');
        expect(near.querySelectorAll('.holding-line').length).to.equal(3);
    });

    it('takes a staking pool with it', () => {
        const el = render(holdings, { stakedAmount: 20, stakedValue: 1000, stakedCostBasis: 800, stakedUnrealized: 200, totalWithStaked: 11000 });
        const [near] = el.holdingsEl.querySelectorAll('.holding-card');
        expect(digits(near.querySelector('.holding-value'))).to.equal('799400');
        expect(text(near.querySelector('.holding-amount'))).to.include('160 NEAR');
    });

    it('says what a gain is measured from, and what was paid', () => {
        const tlo = render().holdingsEl.querySelectorAll('.holding-card')[1];
        expect(text(tlo)).to.include('since purchase');
        expect(digits(tlo.querySelector('.holding-cost'))).to.equal('290000');
        expect(text(tlo)).to.include('Taler USDC');
    });

    it('draws the bar as the part of the portfolio, not of the largest holding', () => {
        const el = render();
        const widths = [...el.holdingsEl.querySelectorAll(':scope > .holding-card .alloc-bar > span')].map(s => s.style.width);
        expect(widths).to.deep.equal(['69.9%', '30%']);
        expect(text(el.holdingsEl)).to.include('69.9 % of total');
    });

    it('folds the small ones together, and only when there are several', () => {
        const small = render().holdingsEl.querySelector('.small-holdings');
        expect(text(small.querySelector('summary'))).to.include('Other (2)');
        expect(digits(small.querySelector('summary'))).to.equal('2600');
        expect(small.querySelectorAll('.holding-card').length).to.equal(2);
        expect(render(holdings.slice(0, 5)).holdingsEl.querySelector('.small-holdings')).to.equal(null);
    });

    it('never folds away a holding without a price', () => {
        const el = render([...holdings, holding({ displaySymbol: 'LOST', price: null, value: null, unrealized: null, priceMissing: true })]);
        const own = [...el.holdingsEl.querySelectorAll(':scope > .holding-card')].map(text);
        expect(own.some(t => t.includes('LOST') && t.includes('value unknown'))).to.equal(true);
    });

    it('lists the realized result apart, sold-out tokens too, adding up to the total', () => {
        const el = render();
        expect(text(el.holdingsEl)).to.not.include('Realized');
        const rows = [...el.realizedEl.querySelectorAll('.flow-row')].map(r => [text(r.children[0]), Number(digits(r.children[1])) / 100]);
        expect(rows.map(r => r[0]).slice(0, 3)).to.deep.equal(['NEAR', 'ZEC', 'wNEAR ( Confidential )']);
        expect(rows.slice(0, -1).reduce((t, r) => t + r[1], 0)).to.be.closeTo(rows.at(-1)[1], 0.01);
        expect(render([holding()]).realizedSection.hidden).to.equal(true);
    });
});

import { separatePortfolioTransfers, bucketOf, baseAsset, CUSTODY_VENUES, GATEWAY_VENUES } from './portfolio-transfers.js';

const move = (over) => ({ date: '2026-08-19', kind: 'deposit', units: 1, counterparties: [], ...over });

describe('which bucket a token lives in', () => {
    it('tells the three apart', () => {
        expect(bucketOf('')).to.equal('native');
        expect(bucketOf('npro.nearmobile.near')).to.equal('native');
        expect(bucketOf('nep141:npro.nearmobile.near')).to.equal('intents');
        expect(bucketOf('confidential:nep141:npro.nearmobile.near')).to.equal('confidential');
    });

    it('sees one asset under all three', () => {
        expect(baseAsset('npro.nearmobile.near')).to.equal('npro.nearmobile.near');
        expect(baseAsset('nep141:npro.nearmobile.near')).to.equal('npro.nearmobile.near');
        expect(baseAsset('confidential:nep141:npro.nearmobile.near')).to.equal('npro.nearmobile.near');
        expect(baseAsset('')).to.equal('near');
    });
});

describe('carrying an asset between your own buckets', () => {
    // The real case: SOL 0.26225103 left intents under one transaction hash and
    // arrived in confidential under a synthesised one. Counted as a flow it read
    // as 189,62 added and 189,62 taken out on a day nothing crossed the edge.
    it('recognises the same units leaving one bucket and arriving in another', () => {
        const out = move({ token: 'nep141:sol.omft.near', symbol: 'SOL', kind: 'withdrawal', units: 0.26225103 });
        const into = move({ token: 'confidential:nep141:sol.omft.near', symbol: 'SOL', units: 0.26225103 });
        const { internal, external } = separatePortfolioTransfers([out, into]);
        expect(external).to.have.lengthOf(0);
        expect(internal).to.have.lengthOf(1);
        expect(internal[0].reason).to.equal('bucket-transfer');
        expect(internal[0].from).to.equal('intents');
        expect(internal[0].to).to.equal('confidential');
    });

    // Values drift between two sides at end-of-day prices; unit counts do not.
    // Matching on value is a coincidence waiting to be wrong.
    it('will not pair two different amounts of the same asset', () => {
        const out = move({ token: 'nep141:sol.omft.near', kind: 'withdrawal', units: 0.26225103 });
        const into = move({ token: 'confidential:nep141:sol.omft.near', units: 0.3 });
        expect(separatePortfolioTransfers([out, into]).external).to.have.lengthOf(2);
    });

    it('will not pair two different assets', () => {
        const out = move({ token: 'nep141:npro.nearmobile.near', kind: 'withdrawal', units: 5 });
        const into = move({ token: 'confidential:nep141:sol.omft.near', units: 5 });
        expect(separatePortfolioTransfers([out, into]).external).to.have.lengthOf(2);
    });

    it('will not pair two movements in the same bucket', () => {
        const out = move({ token: 'nep141:sol.omft.near', kind: 'withdrawal', units: 5 });
        const into = move({ token: 'nep141:sol.omft.near', units: 5 });
        expect(separatePortfolioTransfers([out, into]).external).to.have.lengthOf(2);
    });

    it('will not pair across days', () => {
        const out = move({ token: 'nep141:sol.omft.near', kind: 'withdrawal', units: 5 });
        const into = move({ token: 'confidential:nep141:sol.omft.near', units: 5, date: '2026-08-20' });
        expect(separatePortfolioTransfers([out, into]).external).to.have.lengthOf(2);
    });

    // Two legs, not three: a third movement of the same size is a separate event.
    it('pairs each leg only once', () => {
        const out = move({ token: 'nep141:sol.omft.near', kind: 'withdrawal', units: 5 });
        const inA = move({ token: 'confidential:nep141:sol.omft.near', units: 5 });
        const inB = move({ token: 'confidential:nep141:sol.omft.near', units: 5 });
        const { internal, external } = separatePortfolioTransfers([out, inA, inB]);
        expect(internal).to.have.lengthOf(1);
        expect(external).to.have.lengthOf(1);
    });
});

describe('who was on the other side', () => {
    // Every confidential movement in a real store names intents.near: the
    // confidential bucket only ever exchanges with the intents one. That needs
    // just the one leg, which is what makes it work when the other side sits in
    // a bucket this report does not cover.
    it('counts value arriving from your own venue as internal', () => {
        const m = move({ token: 'confidential:nep141:eth-0xa0b8.omft.near', symbol: 'USDC', kind: 'deposit', units: 121.35, counterparties: ['intents.near'] });
        const { internal, external } = separatePortfolioTransfers([m]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('own-venue');
    });

    // Withdrawing USDC from intents to an exchange and moving USDC from intents
    // into the confidential bucket are the same shape with the same
    // counterparty. Only the first left. Judged by counterparty alone, three
    // real withdrawals to an exchange disappeared from a real store, each one
    // confirmed by the receiving address on chain.
    it('will not call an outgoing leg internal on the counterparty alone', () => {
        const m = move({ token: 'nep141:eth-0xa0b8.omft.near', symbol: 'USDC', kind: 'withdrawal', units: 1622.05, counterparties: ['intents.near'] });
        expect(separatePortfolioTransfers([m]).external).to.have.lengthOf(1);
    });

    // Corroborated, it is internal again: the value is seen arriving.
    it('accepts an outgoing leg once the value is seen arriving elsewhere', () => {
        const out = move({ token: 'nep141:eth-0xa0b8.omft.near', symbol: 'USDC', kind: 'withdrawal', units: 1622.05, counterparties: ['intents.near'] });
        const into = move({ token: 'confidential:nep141:eth-0xa0b8.omft.near', symbol: 'USDC', kind: 'deposit', units: 1622.05, counterparties: ['intents.near'] });
        const { internal, external } = separatePortfolioTransfers([out, into]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('bucket-transfer');
    });

    it('leaves a transfer to someone else alone', () => {
        const m = move({ token: '', kind: 'withdrawal', units: 10, counterparties: ['someone-else.near'] });
        expect(separatePortfolioTransfers([m]).external).to.have.lengthOf(1);
    });

    // A batched transaction touching both is not a move to your own venue.
    it('needs every counterparty to be one of yours', () => {
        const m = move({ kind: 'withdrawal', units: 10, counterparties: ['intents.near', 'someone-else.near'] });
        expect(separatePortfolioTransfers([m]).external).to.have.lengthOf(1);
    });

    it('says nothing about a movement with no counterparty recorded', () => {
        const m = move({ kind: 'withdrawal', units: 10, counterparties: [] });
        expect(separatePortfolioTransfers([m]).external).to.have.lengthOf(1);
    });

    // Income and yield carry no counterparty list and must not be swallowed.
    it('leaves income and yield where they are', () => {
        const income = move({ kind: 'income', units: 27.8, symbol: 'NPRO' });
        const spend = move({ kind: 'expense', units: 1 });
        expect(separatePortfolioTransfers([income, spend]).external).to.have.lengthOf(2);
    });
});

describe('the order the two rules run in', () => {
    // The pairing has to go first. Its two legs are the same movement seen
    // twice; if the counterparty rule took one of them away, the other would be
    // left looking like a flow with nothing to pair against.
    it('pairs legs before judging them by counterparty', () => {
        const out = move({ token: 'nep141:sol.omft.near', symbol: 'SOL', kind: 'withdrawal', units: 0.26225103, counterparties: ['51e8f94d'] });
        const into = move({ token: 'confidential:nep141:sol.omft.near', symbol: 'SOL', units: 0.26225103, counterparties: ['intents.near'] });
        const { internal, external } = separatePortfolioTransfers([out, into]);
        expect(external).to.have.lengthOf(0);
        expect(internal).to.have.lengthOf(1);
        expect(internal[0].reason).to.equal('bucket-transfer');
    });
});

// Against a real store these two carried a large share of "taken out" and some
// of "added in" that never went anywhere: NEAR wrapped into wNEAR, and NEAR
// staked with a liquid staking pool and unstaked again.
describe('contracts that hold your value in another form', () => {
    const out = (over) => ({ date: '2026-02-10', kind: 'withdrawal', units: 6000.001, token: '', symbol: 'NEAR', counterparties: [], ...over });

    // Unwrapping and unstaking bring value back from a contract that was
    // holding it, so the arrival is internal whatever else is going on.
    it('does not call unwrapping NEAR a deposit', () => {
        const { internal, external } = separatePortfolioTransfers([out({ kind: 'deposit', counterparties: ['wrap.near'] })]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('own-venue');
    });

    it('does not call unstaking a deposit', () => {
        expect(separatePortfolioTransfers([out({ kind: 'deposit', counterparties: ['meta-pool.near'] })]).external).to.have.lengthOf(0);
    });

    // Nothing reaches the outside world through the wNEAR contract, so unlike a
    // gateway this one carries no doubt in either direction.
    it('does not call wrapping NEAR a withdrawal', () => {
        const { internal, external } = separatePortfolioTransfers([out({ counterparties: ['wrap.near'] })]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('own-venue');
    });

    it('does not call staking a withdrawal either', () => {
        expect(separatePortfolioTransfers([out({ counterparties: ['meta-pool.near'] })]).external).to.have.lengthOf(0);
    });

    // wNEAR is NEAR under another name, so the two legs of a wrap pair up even
    // when only one of them names the contract.
    it('sees wNEAR and NEAR as one asset', () => {
        expect(baseAsset('wrap.near')).to.equal('near');
        expect(baseAsset('nep141:wrap.near')).to.equal('near');
        expect(baseAsset('confidential:nep141:wrap.near')).to.equal('near');
    });

    it('pairs NEAR leaving with wNEAR arriving in another bucket', () => {
        const leaving = out({ units: 1272.4411 });
        const arriving = { date: '2026-02-10', kind: 'deposit', units: 1272.4411, token: 'nep141:wrap.near', symbol: 'wNEAR', counterparties: [] };
        const { internal, external } = separatePortfolioTransfers([leaving, arriving]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('bucket-transfer');
    });

    // An exchange you sold on is not a venue: the position is not yours after.
    it('still counts a transfer to somewhere else', () => {
        expect(separatePortfolioTransfers([out({ counterparties: ['some-exchange.near'] })]).external).to.have.lengthOf(1);
    });
});

// NEAR Intents books the asset going out and the asset coming in as two
// transactions, so the hash cannot tie them together. They land seconds apart
// because one intent execution produced both: nine and a half seconds and
// sixteen blocks, in the case this was written for.
describe('a trade settled as two transactions', () => {
    const T0 = 1787142611537000000n;
    // Nanoseconds, built from milliseconds so a fractional second survives.
    const at = (seconds) => String(T0 + BigInt(Math.round(seconds * 1000)) * 1_000_000n);
    const price = (token) => ({
        'nep141:npro.nearmobile.near': 1.9192,
        'nep141:sol.omft.near': 723.031,
        'confidential:nep141:sol.omft.near': 723.031,
    }[token] ?? null);

    // Implicit accounts are 64 hex characters, and the rule reads all of them,
    // so the fixtures carry a full id rather than the readable prefix.
    const implicit = (prefix) => prefix.padEnd(64, 'a');

    // Implicit accounts on both sides: a named solver is settled by the
    // market-maker rule before this one, so it would not exercise the pairing.
    const gave = { date: '2026-08-19', kind: 'withdrawal', units: 96.877202, token: 'nep141:npro.nearmobile.near', symbol: 'NPRO', counterparties: [implicit('540927c5')], at: at(0) };
    const got = { date: '2026-08-19', kind: 'deposit', units: 0.26225103, token: 'nep141:sol.omft.near', symbol: 'SOL', counterparties: [implicit('51e8f94d')], at: at(9.5) };

    it('pairs two legs that landed seconds apart', () => {
        const { internal, external } = separatePortfolioTransfers([gave, got], { price });
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('venue-trade');
        expect(internal[0].secondsApart).to.be.closeTo(9.5, 0.01);
    });

    // The same SOL moved on to the confidential bucket thirteen minutes later.
    // That is a different event and must not be swallowed into the trade.
    it('leaves legs that landed far apart alone', () => {
        const later = { ...got, at: at(3600) };
        expect(separatePortfolioTransfers([gave, later], { price }).external).to.have.lengthOf(2);
    });

    // Paying with native NEAR means wrapping it first, so the payment leaves one
    // bucket and the purchase arrives in another, minutes later. A real trade
    // put 254 seconds between them.
    it('pairs a payment in one bucket with a purchase in another', () => {
        const wrapped = { date: '2026-02-10', kind: 'withdrawal', units: 6000.000974, token: '', symbol: 'NEAR', counterparties: ['wrap.near'], at: at(0) };
        const bought = { date: '2026-02-10', kind: 'deposit', units: 5913.439411, token: 'nep141:usdc.near', symbol: 'USDC', counterparties: [implicit('6247d9c6')], at: at(254) };
        const withPrice = (token) => ({ '': 9.43, 'nep141:usdc.near': 9.51 }[token] ?? null);
        const { internal, external } = separatePortfolioTransfers([wrapped, bought], { price: withPrice });
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('venue-trade');
    });

    // The purchased USDC left for an exchange nine minutes later, identical to
    // the last decimal. Cancelling that pair would erase a real withdrawal —
    // it is the same asset, so it is never considered.
    it('never cancels a purchase against a withdrawal of the same asset', () => {
        const bought = { date: '2026-02-10', kind: 'deposit', units: 5913.439411, token: 'nep141:usdc.near', symbol: 'USDC', counterparties: [implicit('6247d9c6')], at: at(0) };
        const sentOut = { date: '2026-02-10', kind: 'withdrawal', units: 5913.439411, token: 'nep141:usdc.near', symbol: 'USDC', counterparties: [implicit('c172b566')], at: at(544) };
        const withPrice = () => 9.51;
        const { internal, external } = separatePortfolioTransfers([bought, sentOut], { price: withPrice });
        expect(internal.filter(i => i.reason === 'venue-trade')).to.have.lengthOf(0);
        expect(external).to.have.lengthOf(2);
    });

    // Value gets a veto, not a vote: an mt_transfer to someone else's intents
    // account is a real transfer out, and the owner of this code makes them.
    it('will not pair two legs of wildly different size', () => {
        const tiny = { ...got, units: 0.001 };
        expect(separatePortfolioTransfers([gave, tiny], { price }).external).to.have.lengthOf(2);
    });

    it('leaves a lone transfer out where it is', () => {
        expect(separatePortfolioTransfers([gave], { price }).external).to.have.lengthOf(1);
    });

    it('will not pair the same asset with itself — that is a transfer, not a trade', () => {
        const sameAsset = { ...got, token: 'nep141:npro.nearmobile.near', symbol: 'NPRO', units: 96.877202, kind: 'deposit' };
        const { internal } = separatePortfolioTransfers([gave, sameAsset], { price });
        expect(internal.every(i => i.reason !== 'venue-trade')).to.equal(true);
    });

    // Time and value alone are weak evidence. Withdrawing to an exchange and
    // being paid by somebody else four minutes later fits every other test the
    // rule applies — and cancelling the two would remove a real withdrawal and a
    // real deposit from the figures at once, silently, in the same stroke.
    it('will not pair two flows that neither side settled inside a venue', () => {
        const toExchange = { date: '2026-08-19', kind: 'withdrawal', units: 96.877202, token: 'nep141:npro.nearmobile.near', symbol: 'NPRO', counterparties: ['some-exchange.near'], at: at(0) };
        const fromAFriend = { date: '2026-08-19', kind: 'deposit', units: 0.26225103, token: 'nep141:sol.omft.near', symbol: 'SOL', counterparties: ['a-friend.near'], at: at(240) };
        const { internal, external } = separatePortfolioTransfers([toExchange, fromAFriend], { price });
        expect(internal.filter(i => i.reason === 'venue-trade')).to.have.lengthOf(0);
        expect(external).to.have.lengthOf(2);
    });

    // One side inside a venue is not enough either. A named venue leg never
    // reaches this rule — the counterparty rules above claim it first — so what
    // arrives here is an implicit address, and an implicit address on its own
    // proves nothing: a 1Click deposit address and a bridge payout look alike.
    it('will not pair a venue leg with a leg that went somewhere else', () => {
        const toExchange = { ...gave, counterparties: ['some-exchange.near'] };
        const { internal, external } = separatePortfolioTransfers([toExchange, got], { price });
        expect(internal.filter(i => i.reason === 'venue-trade')).to.have.lengthOf(0);
        expect(external).to.have.lengthOf(2);
    });

    // Nothing recorded on the other side of an INTENTS leg means the intents
    // contract itself settled it — the transfers API names nobody for a fill
    // minted into the account or burned out of it — so it still pairs. (A
    // native or confidential leg with nobody named stays unjudged; see below.)
    it('pairs an intents leg with no counterparty, which the venue itself settled', () => {
        const anonymous = { ...gave, counterparties: [] };
        expect(separatePortfolioTransfers([anonymous, got], { price }).external).to.have.lengthOf(0);
    });

    it('does nothing without prices, rather than pairing on time alone', () => {
        expect(separatePortfolioTransfers([gave, got]).external).to.have.lengthOf(2);
    });

    it('takes the closest leg in time when several could match', () => {
        const near = { ...got, at: at(5) };
        const far = { ...got, at: at(100) };
        const { internal, external } = separatePortfolioTransfers([gave, far, near], { price });
        expect(internal[0].secondsApart).to.be.closeTo(5, 0.01);
        expect(external).to.have.lengthOf(1);
    });
});

// The distinction that lets a wrap go both ways while a bridge does not.
describe('custody against gateway', () => {
    it('keeps the bridge out of the custody set', () => {
        expect(CUSTODY_VENUES.has('wrap.near')).to.equal(true);
        expect(CUSTODY_VENUES.has('meta-pool.near')).to.equal(true);
        expect(CUSTODY_VENUES.has('intents.near')).to.equal(false);
        expect(GATEWAY_VENUES.has('intents.near')).to.equal(true);
    });

    // A transaction touching both is not a pure custody move.
    it('needs every counterparty to be custody before letting a leg out', () => {
        const m = { date: '2026-02-10', kind: 'withdrawal', units: 10, token: '', symbol: 'NEAR',
            counterparties: ['wrap.near', 'intents.near'] };
        expect(separatePortfolioTransfers([m]).external).to.have.lengthOf(1);
    });
});

// The trade rule catches a swap whose legs land seconds apart. It cannot catch
// one whose payment was already, correctly, called internal — NEAR wrapped on
// its way into intents — leaving only the purchase, looking like a gift. On a
// real store that was a quarter of "added in", with no counterpart within a
// day.
describe('trading with a market maker', () => {
    const leg = (over) => ({ date: '2026-03-17', kind: 'deposit', units: 1888.4, token: 'nep141:usdc.near', symbol: 'USDC', counterparties: ['solver-multichain-asset.near'], ...over });

    it('is not money arriving from outside', () => {
        const { internal, external } = separatePortfolioTransfers([leg()]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].reason).to.equal('market-maker');
    });

    it('is not money leaving either — a solver is not an exchange', () => {
        expect(separatePortfolioTransfers([leg({ kind: 'withdrawal' })]).external).to.have.lengthOf(0);
    });

    it('knows the solvers by name', () => {
        for (const s of ['solver-priv-liq.near', 'solver-ref.near', 'crux-solver.near']) {
            expect(separatePortfolioTransfers([leg({ counterparties: [s] })]).external).to.have.lengthOf(0);
        }
    });

    // A person's intents account is a 64-character implicit address. A rule wide
    // enough to cover those would hide a genuine transfer from someone.
    it('leaves an implicit account counted', () => {
        const implicit = '540927c5958c199e9a9c40f51bfc1ecb3e228429c17c17faef74a921b1eb3adb';
        expect(separatePortfolioTransfers([leg({ counterparties: [implicit] })]).external).to.have.lengthOf(1);
    });

    it('leaves a solver it has never heard of counted, rather than guessing', () => {
        expect(separatePortfolioTransfers([leg({ counterparties: ['some-new-solver.near'] })]).external).to.have.lengthOf(1);
    });

    it('needs every counterparty to be a market maker', () => {
        expect(separatePortfolioTransfers([leg({ counterparties: ['solver-ref.near', 'someone.near'] })]).external).to.have.lengthOf(1);
    });

    // Income and yield are classified before this and must not be swallowed.
    it('leaves income alone even from a solver', () => {
        expect(separatePortfolioTransfers([leg({ kind: 'income' })]).external).to.have.lengthOf(1);
    });
});

// petersalomonsen.near, 2026-09-28. The confidential ledger's staking: 300
// wNEAR unshielded to intents at 15:01, 700 more at 16:30, and 687.8 stNEAR
// credited from intents at 16:31. The intents-side wNEAR never appears in the
// data. Read one-to-one, the 700 alone is 32 % short of the stNEAR and the 300
// is ninety minutes away; the row showed 50 774 kroner taken out and the
// stNEAR as a lone arrival.
describe('one trade paid in instalments', () => {
    const ns = iso => (BigInt(new Date(iso).getTime()) * 1000000n).toString();
    const price = (token) => ({ 'confidential:nep141:wrap.near': 50.77, 'nep141:lst-pool.near': 75.84, 'nep141:usdc.near': 10.15 })[token] ?? null;
    const lot = (units, iso) => move({ date: '2026-09-28', kind: 'withdrawal', token: 'confidential:nep141:wrap.near', symbol: 'wNEAR', units, counterparties: ['intents.near'], at: ns(iso) });
    const bought = move({ date: '2026-09-28', kind: 'deposit', token: 'nep141:lst-pool.near', symbol: 'stNEAR', units: 687.8144, counterparties: ['intents.near'], at: ns('2026-09-28T16:31:38Z') });

    it('adds the lots up to the arrival', () => {
        const { internal, external } = separatePortfolioTransfers([lot(300, '2026-09-28T15:01:38Z'), lot(700, '2026-09-28T16:30:47Z'), bought], { price });
        expect(external).to.have.lengthOf(0);
        const trade = internal.find(t => t.reason === 'venue-trade');
        expect(trade.instalments).to.equal(2);
        expect(trade.units).to.equal(1000);
        expect(trade.movements).to.have.lengthOf(3);
    });

    it('takes the smallest set that adds up, not every departure of the day', () => {
        const unrelated = lot(10, '2026-09-28T09:00:00Z');
        const { internal, external } = separatePortfolioTransfers([unrelated, lot(300, '2026-09-28T15:01:38Z'), lot(700, '2026-09-28T16:30:47Z'), bought], { price });
        expect(internal.find(t => t.reason === 'venue-trade').instalments).to.equal(2);
        // The unrelated lot is judged on its own: a departure through a gateway
        // needs corroboration, so it stays a withdrawal.
        expect(external).to.deep.equal([unrelated]);
    });

    it('will not make a trade of lots that do not add up', () => {
        const { internal, external } = separatePortfolioTransfers([lot(300, '2026-09-28T15:01:38Z'), bought], { price });
        expect(internal.find(t => t.reason === 'venue-trade')).to.equal(undefined);
        expect(external).to.have.lengthOf(1);
    });

    it('does not look past the day, or at lots that came after', () => {
        const yesterday = move({ ...lot(1000, '2026-09-27T23:50:00Z'), date: '2026-09-27' });
        const later = lot(1000, '2026-09-28T17:00:00Z');
        expect(separatePortfolioTransfers([yesterday, bought], { price }).internal.find(t => t.reason === 'venue-trade')).to.equal(undefined);
        expect(separatePortfolioTransfers([later, bought], { price }).internal.find(t => t.reason === 'venue-trade')).to.equal(undefined);
    });

    it('needs every leg to have been settled by someone who trades', () => {
        const toSomeone = { ...lot(1000, '2026-09-28T16:00:00Z'), counterparties: ['friend.near'] };
        expect(separatePortfolioTransfers([toSomeone, bought], { price }).internal.find(t => t.reason === 'venue-trade')).to.equal(undefined);
    });
});

// The transfers API reports a credit minted into the account by the intents
// contract with no counterparty at all. On 2026-09-28 the two stNEAR purchases
// arrived so, and the first — recovered later than the second — could not pair
// with the 300 wNEAR unshielded ten seconds before it, however exactly the
// values matched.
describe('an intents leg with nobody named on the other side', () => {
    const ns = iso => (BigInt(new Date(iso).getTime()) * 1000000n).toString();
    const price = (token) => ({ 'confidential:nep141:wrap.near': 50.77, 'nep141:lst-pool.near': 51.68 })[token] ?? null;
    const unshield = move({ date: '2026-09-28', kind: 'withdrawal', token: 'confidential:nep141:wrap.near', symbol: 'wNEAR', units: 300, counterparties: ['intents.near'], at: ns('2026-09-28T15:01:38Z') });
    const bought = move({ date: '2026-09-28', kind: 'deposit', token: 'nep141:lst-pool.near', symbol: 'stNEAR', units: 294.79, counterparties: [], at: ns('2026-09-28T15:01:48Z') });

    it('is settled inside the venue, so it pairs', () => {
        const { internal, external } = separatePortfolioTransfers([unshield, bought], { price });
        expect(external).to.have.lengthOf(0);
        expect(internal.find(t => t.reason === 'venue-trade').movements).to.have.lengthOf(2);
    });

    it('is still not judged on its own', () => {
        // Alone, with nothing to pair against, it is neither called internal nor
        // dropped: the counterparty rule has nothing to go on.
        const { internal, external } = separatePortfolioTransfers([bought], { price });
        expect(internal).to.have.lengthOf(0);
        expect(external).to.deep.equal([bought]);
    });

    it('does not extend to a native or confidential leg without a counterparty', () => {
        const native = move({ date: '2026-09-28', kind: 'deposit', token: '', symbol: 'NEAR', units: 300, counterparties: [], at: ns('2026-09-28T15:01:48Z') });
        const { internal } = separatePortfolioTransfers([unshield, native], { price: t => (t === '' ? 50.77 : price(t)) });
        expect(internal.find(t => t.reason === 'venue-trade')).to.equal(undefined);
    });
});

// near.com shields NEAR by sending it to a 1Click deposit address, an implicit
// account, and crediting wNEAR in the confidential bucket. The credit carries
// that address as its swap key; the public leg names it as counterparty.
describe('sending to your own confidential deposit address', () => {
    const ADDRESS = '234a7933380a48e5b2b6ada06425d900b926b2c85f8f99259bdc119e43d92dba';
    // The real day: the native balance also paid gas, and the confidential leg
    // is stamped when the quote was made — 21 seconds before the NEAR was sent.
    const sent = (over) => ({ date: '2026-10-12', kind: 'withdrawal', token: '', symbol: 'NEAR',
        units: 400.00711498953746, counterparties: [ADDRESS], at: '1792163701551000000', ...over });
    const credited = (over) => ({ date: '2026-10-12', kind: 'deposit', token: 'confidential:nep141:wrap.near',
        symbol: 'wNEAR', units: 400, counterparties: ['intents.near'], swapKey: `confidential:${ADDRESS}`,
        at: '1792163680640000000', ...over });

    it('is a move between your own buckets, gas and quote time notwithstanding', () => {
        const { internal, external } = separatePortfolioTransfers([sent(), credited()]);
        expect(external).to.have.lengthOf(0);
        expect(internal).to.have.lengthOf(1);
        expect(internal[0].reason).to.equal('confidential-deposit-address');
        expect(internal[0].from).to.equal('native');
        expect(internal[0].to).to.equal('confidential');
    });

    it('still counts a transfer to some other implicit account', () => {
        // The credit landed hours later: not this transfer's other side.
        const { external } = separatePortfolioTransfers([sent({ counterparties: ['ab'.repeat(32)] }), credited({ at: '1792180000000000000' })]);
        expect(external.map(m => m.symbol)).to.deep.equal(['NEAR']);
    });

    it('pairs each confidential credit only once', () => {
        const { external } = separatePortfolioTransfers([sent(), sent({ units: 1 }), credited()]);
        expect(external).to.have.lengthOf(1);
    });
});

// Since November 2026 near.com shields NEAR through one deposit address it
// keeps for the account, and credits the confidential bucket under another
// 1Click address, so the two sides share no address. The real days:
describe("sending NEAR to near.com's deposit address for your account", () => {
    const NEARCOM = 'b7884184059a1f6df339f85918affd1e1df896564dc2efe78eb2c9ebfe2df15f';
    const sent = (over) => ({ date: '2026-11-06', kind: 'withdrawal', token: '', symbol: 'NEAR',
        units: 40.0071149895375, counterparties: [NEARCOM], swapKey: '2j4rYku2dfvBw6KRjqcbiSXKhGSUho6KiUi8LyvZwENS',
        at: '1793957970533000000', ...over });
    const credited = (over) => ({ date: '2026-11-06', kind: 'deposit', token: 'confidential:nep141:wrap.near',
        symbol: 'wNEAR', units: 40, counterparties: ['intents.near'],
        swapKey: 'confidential:744839201b1fe3539cb8f8e8670c8d471770528d2dc56cc96b04c821a4f3a494',
        at: '1793957986450000000', ...over });

    it('is a move between your own buckets, not money taken out', () => {
        const { internal, external } = separatePortfolioTransfers([sent(), credited()]);
        expect(external).to.have.lengthOf(0);
        expect(internal).to.have.lengthOf(1);
        expect(internal[0].reason).to.equal('nearcom-deposit-address');
        expect(internal[0].depositAddress).to.equal(NEARCOM);
        expect(internal[0].movements).to.have.lengthOf(2);
    });

    it('also on 2026-11-20, 30 NEAR fourteen seconds before the credit', () => {
        const { external } = separatePortfolioTransfers([
            sent({ date: '2026-11-20', units: 30.0008349895375, at: '1795184296941000000' }),
            credited({ date: '2026-11-20', units: 30, at: '1795184311059000000' }),
        ]);
        expect(external).to.have.lengthOf(0);
    });

    it('is not a credit larger than what was sent', () => {
        const { external } = separatePortfolioTransfers([sent(), credited({ units: 40.1 })]);
        expect(external.map(m => m.symbol)).to.deep.equal(['NEAR']);
    });

    it('is not a credit short by more than gas', () => {
        const { external } = separatePortfolioTransfers([sent({ units: 40.5 }), credited()]);
        expect(external.map(m => m.symbol)).to.include('NEAR');
    });

    it('is not a credit hours away', () => {
        const { external } = separatePortfolioTransfers([sent(), credited({ at: '1793975986450000000' })]);
        expect(external.map(m => m.symbol)).to.include('NEAR');
    });

    it('is not NEAR sent to a named account', () => {
        const { external } = separatePortfolioTransfers([sent({ counterparties: ['someone.near'] }), credited()]);
        expect(external.map(m => m.symbol)).to.include('NEAR');
    });

    it('pairs each credit only once', () => {
        const { external } = separatePortfolioTransfers([sent(), sent({ at: '1793957975000000000' }), credited()]);
        expect(external.map(m => m.symbol)).to.deep.equal(['NEAR']);
    });
});

// One move, counted both as money taken out and as money added.
describe('carrying NEAR between the account and intents, less gas', () => {
    const at = (seconds) => String(1779710400000000000n + BigInt(Math.round(seconds * 1000)) * 1000000n);
    const implicit = 'ab'.repeat(32);
    const native = (over) => move({ date: '2026-05-25', token: '', symbol: 'NEAR', at: at(0), ...over });
    const intents = (over) => move({ date: '2026-05-25', token: 'nep141:wrap.near', symbol: 'wNEAR', at: at(1), ...over });
    const externals = (...legs) => separatePortfolioTransfers(legs).external.length;

    it('is one move on the way in', () => {
        const { internal, external } = separatePortfolioTransfers([
            native({ kind: 'withdrawal', units: 500.0022213433654 }), intents({ units: 500 })]);
        expect(external).to.have.lengthOf(0);
        expect(internal).to.have.lengthOf(1);
        expect(internal[0].from).to.equal('native');
        expect(internal[0].to).to.equal('intents');
    });

    it('and on the way out, though intents names a deposit address', () => {
        const { internal, external } = separatePortfolioTransfers([
            intents({ kind: 'withdrawal', units: 2.0004489342, counterparties: [implicit] }),
            native({ units: 2 })]);
        expect(external).to.have.lengthOf(0);
        expect(internal[0].from).to.equal('intents');
        expect(internal[0].to).to.equal('native');
    });

    it('is not more arriving than left, or less by more than gas', () => {
        expect(externals(native({ kind: 'withdrawal', units: 500 }), intents({ units: 500.005 }))).to.equal(2);
        expect(externals(native({ kind: 'withdrawal', units: 500 }), intents({ units: 499.9 }))).to.equal(2);
    });

    it('is not a movement hours away', () => {
        expect(externals(native({ kind: 'withdrawal', units: 500.0022 }), intents({ units: 500, at: at(7200) }))).to.equal(2);
    });

    it('is not NEAR sent to or received from somebody', () => {
        expect(externals(native({ kind: 'withdrawal', units: 500.0022, counterparties: ['friend.near'] }), intents({ units: 500 }))).to.equal(2);
        expect(externals(native({ units: 2, counterparties: ['friend.near'] }),
            intents({ kind: 'withdrawal', units: 2.0004, counterparties: [implicit] }))).to.equal(2);
    });

    it('does not take two amounts smaller than gas for one another', () => {
        expect(externals(native({ kind: 'withdrawal', units: 0.009 }), intents({ units: 0.001 }))).to.equal(2);
    });

    it('pairs each leg only once', () => {
        expect(externals(native({ kind: 'withdrawal', units: 500.0022 }), intents({ units: 500 }), intents({ units: 500, at: at(2) }))).to.equal(1);
    });
});

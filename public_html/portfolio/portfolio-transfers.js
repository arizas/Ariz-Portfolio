// Moving money between your own buckets is not a flow either.
//
// flow-decomposition.js recognises a swap by its transaction: two legs under one
// hash, removed whole. That leaves a second way to move value without any of it
// crossing the portfolio's edge — carrying an asset from one bucket to another.
// Native NEAR, the intents contract and a confidential address are three places
// the same portfolio keeps its money, and a move between them arrives as a
// withdrawal in one token's pass and a deposit in another's, under two
// different transactions. The hash cannot tie those together.
//
// On one real day the row read four times the money in and eight times the
// money out, on a day when almost nothing crossed the edge at all.
//
// Two signals, both structural. Neither compares values — a pair that merely
// adds up is a coincidence waiting to be wrong, and end-of-day prices make two
// sides of the same move differ anyway.

/**
 * Contracts that can only ever give the value back to you. Sending NEAR to
 * wrap.near returns wNEAR one for one; sending it to a staking pool returns
 * stNEAR, and later NEAR again. There is no way to reach the outside world
 * through one of these, so a movement in either direction stayed inside.
 */
export const CUSTODY_VENUES = new Set([
    'wrap.near',
    'meta-pool.near',
]);

/**
 * Contracts that hold your balance *and* can send it out of the portfolio.
 * intents.near is both: moving USDC from intents into the confidential bucket
 * and withdrawing it to an exchange are the same shape with the same
 * counterparty, and only the second left. So value arriving from one of these
 * came from inside, and value going to one is not decidable from the
 * counterparty alone — it has to be corroborated.
 */
export const GATEWAY_VENUES = new Set([
    'intents.near',
]);

/** Every account that holds this portfolio's own balance. */
export const PORTFOLIO_VENUES = new Set([...CUSTODY_VENUES, ...GATEWAY_VENUES]);

/**
 * Market makers inside NEAR Intents. Value moving between you and one of these
 * is the two halves of a trade: you never receive a gift from a solver, and you
 * cannot reach an exchange through one either.
 *
 * The trade rule below already catches a swap whose two legs land seconds
 * apart. It cannot catch one whose payment was something this report has
 * already, correctly, called internal — NEAR wrapped into wNEAR on its way into
 * intents, for instance. Then only the purchase is left, looking like money
 * someone gave you. On one real store that was a quarter of everything counted
 * as "added in", with no counterpart anywhere within a day.
 *
 * Named accounts only, deliberately. Another person's intents account is a
 * 64-character implicit address, and a rule broad enough to cover those would
 * hide a genuine transfer from someone. A solver this list does not know stays
 * counted, which is the visible failure rather than the quiet one.
 */
export const TRADING_COUNTERPARTIES = new Set([
    'solver-multichain-asset.near',
    'solver-multichain-asset-escrow.near',
    'solver-priv-liq.near',
    'solver-priv-liq-2.near',
    'solver-ref.near',
    'crux-solver.near',
]);

/**
 * Tokens that are one asset wearing two names. wNEAR is NEAR — wrapping is a
 * change of form, not of ownership — so a movement of one pairs with a movement
 * of the other.
 */
const SAME_ASSET = new Map([
    ['wrap.near', 'near'],
]);

const CONFIDENTIAL = 'confidential:';
// What the native side of a shield, or of a move to or from intents, may pay on
// top of the amount credited:
// gas for one transfer, with room to spare (0.0071 and 0.0008 NEAR seen).
const SHIELD_GAS_ALLOWANCE = 0.01;
// How far apart the two sides of a shield may land (14 and 16 s seen; the
// confidential side can also be stamped first, at quote time).
const SHIELD_WINDOW_SECONDS = 300;
const INTENTS = /^nep(141|245):/;

/** Which of the portfolio's buckets a token id belongs to. */
export function bucketOf(token) {
    if (typeof token !== 'string' || token === '') return 'native';
    if (token.startsWith(CONFIDENTIAL)) return 'confidential';
    return INTENTS.test(token) ? 'intents' : 'native';
}

/**
 * The asset underneath the bucket. `npro.nearmobile.near`,
 * `nep141:npro.nearmobile.near` and `confidential:nep141:npro.nearmobile.near`
 * are one asset in three places.
 */
export function baseAsset(token) {
    if (typeof token !== 'string' || token === '') return 'near';
    let id = token.startsWith(CONFIDENTIAL) ? token.slice(CONFIDENTIAL.length) : token;
    id = id.replace(INTENTS, '');
    return SAME_ASSET.get(id) ?? id;
}

/**
 * Split movements that already survived swap recognition into the ones that
 * only moved between the portfolio's own buckets and the ones that left it.
 *
 * @param {object[]} movements  external legs from separateSwaps
 * @param {object} [options]
 * @param {Set<string>} [options.venues]  accounts holding this portfolio's money
 * @param {number} [options.unitTolerance]  relative slack when matching units
 * @returns {{internal: object[], external: object[]}} `internal` is one entry
 *   per recognised transfer, carrying the legs it was decided from
 */
/**
 * Does this leg's other side sit inside a venue?
 *
 * A trade is settled by someone who trades: the intents contract, a named
 * solver, or another participant's intents account, which is a 64-character
 * implicit address. A transfer from a person is a named account that is none of
 * those.
 *
 * The distinction is what stops two unrelated real flows from being paired.
 * Without it, withdrawing to an exchange and receiving something else from
 * somebody else minutes later is indistinguishable from one trade, and both
 * disappear.
 */
function tradedInsideAVenue(movement, venues, traders) {
    const parties = movement.counterparties ?? [];
    // An intents balance that changed with nobody named on the other side was
    // changed by the intents contract itself — a fill minted into the account,
    // a burn out of it. The transfers API reports those with no counterparty,
    // and the stNEAR bought ten seconds after an unshield arrived exactly so:
    // settled inside the venue, with nothing to say who by. The native and
    // confidential buckets carry no such implication, and stay unjudged.
    if (!parties.length) return bucketOf(movement.token) === 'intents';
    return parties.every(p =>
        venues.has(p) || traders.has(p) || (p.length === 64 && /^[a-f0-9]+$/.test(p)));
}

export function separatePortfolioTransfers(movements = [], {
    venues = PORTFOLIO_VENUES, custody = CUSTODY_VENUES,
    traders = TRADING_COUNTERPARTIES, unitTolerance = 1e-6,
    price = null, tradeWindowSeconds = 600, tradeTolerance = 0.25,
} = {}) {
    const internal = [];
    const taken = new Set();

    const movable = movements.filter(m => m.kind === 'deposit' || m.kind === 'withdrawal');

    // 0. Sent to the deposit address of your own confidential deposit. Shielding
    //    from near.com hands out a 1Click deposit address — an implicit account —
    //    and the confidential credit carries that address as its swap key. The
    //    public leg names it as its counterparty. That is one address seen from
    //    both sides, not a resemblance, so neither units nor time are asked:
    //    the native leg also paid gas (400.00711 NEAR left, 400 wNEAR arrived),
    //    and the confidential leg is stamped when the quote was made, before the
    //    NEAR was even sent.
    const confidentialByAddress = new Map();
    for (const m of movable) {
        if (bucketOf(m.token) !== 'confidential' || typeof m.swapKey !== 'string') continue;
        if (!m.swapKey.startsWith(CONFIDENTIAL)) continue;
        const address = m.swapKey.slice(CONFIDENTIAL.length);
        if (!confidentialByAddress.has(address)) confidentialByAddress.set(address, []);
        confidentialByAddress.get(address).push(m);
    }
    for (const sent of movable) {
        if (bucketOf(sent.token) === 'confidential' || taken.has(sent)) continue;
        for (const party of sent.counterparties ?? []) {
            const credited = (confidentialByAddress.get(party) ?? [])
                .find(c => !taken.has(c) && c.kind !== sent.kind);
            if (!credited) continue;
            taken.add(sent); taken.add(credited);
            const from = sent.kind === 'withdrawal' ? sent : credited;
            const to = sent.kind === 'withdrawal' ? credited : sent;
            internal.push({
                reason: 'confidential-deposit-address',
                date: from.date,
                asset: baseAsset(from.token),
                symbol: from.symbol ?? to.symbol,
                units: from.units,
                from: bucketOf(from.token),
                to: bucketOf(to.token),
                depositAddress: party,
                movements: [from, to],
            });
            break;
        }
    }

    // 0b. Sent to near.com's deposit address for your account. Since November
    //     2026 near.com no longer shields NEAR through a fresh 1Click address:
    //     it sends it to one address it keeps for the account, and credits the
    //     confidential bucket under a different 1Click address of its own, so
    //     the two sides of the move share no address at all. Seen on three
    //     real days, always the same shape: NEAR to an implicit account, and
    //     within seconds wNEAR in the confidential bucket, the same amount
    //     less the gas the native side paid (40.0071 left, 40 arrived, sixteen
    //     seconds apart).
    //
    //     Amount and time together are the signal, and both are tight: the
    //     credit may not exceed what was sent, may fall short only by gas, and
    //     must land within minutes. A transfer to somebody else's implicit
    //     account would need a confidential credit of its exact amount in the
    //     same minutes to be mistaken for this.
    for (const sent of movable) {
        if (taken.has(sent) || sent.kind !== 'withdrawal') continue;
        if (bucketOf(sent.token) !== 'native' || baseAsset(sent.token) !== 'near') continue;
        if (!(sent.counterparties ?? []).some(isImplicitAccount)) continue;
        let best = null;
        for (const credited of movable) {
            if (taken.has(credited) || credited.kind !== 'deposit') continue;
            if (bucketOf(credited.token) !== 'confidential' || baseAsset(credited.token) !== 'near') continue;
            const gas = sent.units - credited.units;
            if (!(gas >= 0 && gas <= SHIELD_GAS_ALLOWANCE)) continue;
            const apart = secondsApart(sent.at, credited.at);
            if (apart == null || apart > SHIELD_WINDOW_SECONDS) continue;
            if (!best || apart < best.apart) best = { credited, apart };
        }
        if (!best) continue;
        taken.add(sent); taken.add(best.credited);
        internal.push({
            reason: 'nearcom-deposit-address',
            date: sent.date,
            asset: 'near',
            symbol: sent.symbol ?? best.credited.symbol,
            units: sent.units,
            from: 'native',
            to: 'confidential',
            depositAddress: sent.counterparties.find(isImplicitAccount),
            secondsApart: best.apart,
            movements: [sent, best.credited],
        });
    }

    // 1. The same asset, the same number of units, leaving one bucket and
    //    arriving in another on the same day. Units match to the last digit when
    //    it is one movement seen twice, which is what makes this a recognition
    //    rather than an arithmetic coincidence.
    for (let i = 0; i < movable.length; i++) {
        const a = movable[i];
        if (taken.has(a)) continue;
        for (let j = i + 1; j < movable.length; j++) {
            const b = movable[j];
            if (taken.has(b)) continue;
            if (a.kind === b.kind) continue;
            if (a.date !== b.date) continue;
            if (baseAsset(a.token) !== baseAsset(b.token)) continue;
            if (bucketOf(a.token) === bucketOf(b.token)) continue;
            const scale = Math.max(Math.abs(a.units), Math.abs(b.units));
            if (!(scale > 0) || Math.abs(a.units - b.units) > scale * unitTolerance) continue;

            taken.add(a); taken.add(b);
            const from = a.kind === 'withdrawal' ? a : b;
            const to = a.kind === 'withdrawal' ? b : a;
            internal.push({
                reason: 'bucket-transfer',
                date: a.date,
                asset: baseAsset(a.token),
                symbol: a.symbol ?? b.symbol,
                units: a.units,
                from: bucketOf(from.token),
                to: bucketOf(to.token),
                movements: [from, to],
            });
            break;
        }
    }

    // 1b. NEAR carried between the account and intents, where the account paid
    //     gas: 500.0022 NEAR leaves and 500 wNEAR arrives a second later; the other
    //     way, 2.0005 wNEAR leaves and 2 NEAR arrives. The rule above asks for
    //     the same units and only a move large enough to drown the gas passes it,
    //     so one move read as money taken out and as money added.
    //
    //     As for a shield: what arrives may not exceed what left, may fall short
    //     only by gas, and must land within minutes. The account's side must not
    //     name anybody outside the portfolio, or NEAR paid to a person could be
    //     cancelled against a deposit of the same size.
    for (const own of movable) {
        if (taken.has(own) || bucketOf(own.token) !== 'native' || baseAsset(own.token) !== 'near') continue;
        if (!(own.counterparties ?? []).every(p => venues.has(p))) continue;
        let best = null;
        for (const other of movable) {
            if (taken.has(other) || other.kind === own.kind) continue;
            if (bucketOf(other.token) !== 'intents' || baseAsset(other.token) !== 'near') continue;
            const [sent, got] = own.kind === 'withdrawal' ? [own, other] : [other, own];
            const gas = sent.units - got.units;
            if (!(got.units > SHIELD_GAS_ALLOWANCE && gas >= 0 && gas <= SHIELD_GAS_ALLOWANCE)) continue;
            const apart = secondsApart(own.at, other.at);
            if (apart == null || apart > SHIELD_WINDOW_SECONDS) continue;
            if (!best || apart < best.apart) best = { sent, got, apart };
        }
        if (!best) continue;
        taken.add(best.sent); taken.add(best.got);
        internal.push({
            reason: 'bucket-transfer',
            date: best.sent.date,
            asset: 'near',
            symbol: best.sent.symbol ?? best.got.symbol,
            units: best.sent.units,
            from: bucketOf(best.sent.token),
            to: bucketOf(best.got.token),
            secondsApart: best.apart,
            movements: [best.sent, best.got],
        });
    }

    // 2. A trade settled as two transactions. NEAR Intents books the asset going
    //    out and the asset coming in separately, so the hash cannot tie them
    //    together — but they belong to one intent execution and land close in
    //    time. Nine and a half seconds, sixteen blocks, in the first case this
    //    was written for.
    //
    //    Time is the signal, not value. Value alone would also match an
    //    mt_transfer to someone else's intents account that happened to be about
    //    the right size, and those are real transfers out; the owner of this code
    //    does make them. Value only gets a veto: two legs far apart in size are
    //    not one trade however close together they landed.
    //
    //    The two legs need not share a bucket. Paying with native NEAR means
    //    wrapping it first, so the payment leaves the native bucket and the
    //    purchase arrives inside intents — and the wrap adds minutes. One real
    //    trade put 254 seconds between them, which is why the window is not
    //    tight: a narrow one left the largest purchase of the year looking like
    //    money somebody gave away.
    //
    //    What keeps a window that wide safe is the requirement that the two
    //    assets differ. On that same day the purchased USDC left for an exchange
    //    nine minutes later, identical to the last decimal — a pair that would
    //    cancel beautifully and erase a real withdrawal. Same asset, so it is
    //    never considered.
    if (price) {
        const inVenue = movable.filter(m => !taken.has(m) && m.at != null);
        for (let i = 0; i < inVenue.length; i++) {
            const a = inVenue[i];
            if (taken.has(a)) continue;
            let best = null;
            for (let j = 0; j < inVenue.length; j++) {
                const b = inVenue[j];
                if (b === a || taken.has(b)) continue;
                if (a.kind === b.kind) continue;
                if (baseAsset(a.token) === baseAsset(b.token)) continue;
                // Both sides settled by someone who trades. Time and value alone
                // would also match a real withdrawal against an unrelated real
                // deposit that happened to land in the window at about the right
                // size, and remove both from the figures without a word.
                if (!tradedInsideAVenue(a, venues, traders)) continue;
                if (!tradedInsideAVenue(b, venues, traders)) continue;
                const apart = secondsApart(a.at, b.at);
                if (apart == null || apart > tradeWindowSeconds) continue;
                const av = valueOf(a, price), bv = valueOf(b, price);
                if (av == null || bv == null) continue;
                const scale = Math.max(av, bv);
                if (!(scale > 0) || Math.abs(av - bv) / scale > tradeTolerance) continue;
                if (!best || apart < best.apart) best = { b, apart, av, bv };
            }
            if (!best) continue;
            taken.add(a); taken.add(best.b);
            const gave = a.kind === 'withdrawal' ? a : best.b;
            const got = a.kind === 'withdrawal' ? best.b : a;
            internal.push({
                reason: 'venue-trade',
                date: a.date,
                asset: baseAsset(gave.token),
                symbol: `${gave.symbol ?? gave.token} -> ${got.symbol ?? got.token}`,
                units: gave.units,
                from: bucketOf(gave.token),
                to: bucketOf(got.token),
                secondsApart: best.apart,
                movements: [gave, got],
            });
        }

        // 2b. One trade paid for in instalments. The confidential ledger's
        //     staking unshields wNEAR to intents in lots — 300 at 15:01, 700 at
        //     16:30 on one real day — and buys stNEAR once the last has landed.
        //     The intents-side wNEAR in between never appears in the data, so
        //     the credit from the venue has nothing to pair with but the lots
        //     themselves, and no window short enough to be safe reaches the
        //     first of them. Only the sum can tie them: an arrival from a venue
        //     is matched against the venue-bound departures of the same day
        //     before it, most recent first, taking the smallest set whose value
        //     adds up to it within the tolerance. Everything that keeps the
        //     one-to-one rule safe still applies: every leg settled by someone
        //     who trades, a different asset on each side, a day and no further.
        const arrivals = inVenue
            .filter(m => !taken.has(m) && m.kind === 'deposit' && tradedInsideAVenue(m, venues, traders))
            .sort(byTime);
        for (const got of arrivals) {
            if (taken.has(got)) continue;
            const gv = valueOf(got, price);
            if (gv == null || !(gv > 0)) continue;
            const lots = inVenue
                .filter(m => !taken.has(m) && m.kind === 'withdrawal' && m.date === got.date
                    && baseAsset(m.token) !== baseAsset(got.token)
                    && tradedInsideAVenue(m, venues, traders)
                    && notAfter(m.at, got.at))
                .sort(byTime);
            // Two lots at least: a single leg far from its partner is not a
            // trade however well the value fits, as the one-to-one rule already
            // says, and that rule has had its chance.
            let paid = null;
            for (let k = 2; k <= lots.length && !paid; k++) {
                const set = lots.slice(lots.length - k);
                const values = set.map(m => valueOf(m, price));
                if (values.some(v => v == null)) break;
                const sum = values.reduce((s, v) => s + v, 0);
                if (sum > 0 && Math.abs(sum - gv) / Math.max(sum, gv) <= tradeTolerance) paid = set;
            }
            if (!paid) continue;
            for (const m of paid) taken.add(m);
            taken.add(got);
            internal.push({
                reason: 'venue-trade',
                date: got.date,
                asset: baseAsset(paid[0].token),
                symbol: `${paid.map(m => m.symbol ?? m.token).join(' + ')} -> ${got.symbol ?? got.token}`,
                units: paid.reduce((s, m) => s + m.units, 0),
                from: bucketOf(paid[0].token),
                to: bucketOf(got.token),
                secondsApart: secondsApart(paid[paid.length - 1].at, got.at),
                instalments: paid.length,
                movements: [...paid, got],
            });
        }
    }

    // 3. Whatever is left, judged by who was on the other side — but only in one
    //    direction, and this is the important part.
    //
    //    Value arriving from an account that holds this portfolio's own balance
    //    came from inside it. An arrival cannot be money leaving, so calling it
    //    internal can overstate nothing.
    //
    //    Going the other way it depends which venue. Withdrawing USDC from
    //    intents to an exchange and moving USDC from intents into the
    //    confidential bucket are the same transaction shape with the same
    //    counterparty, and only the first left the portfolio; judging that on
    //    the counterparty alone hid three genuine withdrawals to an exchange on
    //    a real store, each confirmed by the receiving address on chain. Overstating what left is a number someone can argue with;
    //    hiding it is money that quietly stops existing. So a leg going out
    //    through a gateway has to be corroborated instead — the pairing above
    //    has to see the value arrive, or the trade rule has to recognise it.
    //
    //    A custody venue carries no such doubt. Nothing reaches the outside
    //    world through the wNEAR contract or a staking pool; they can only give
    //    the value back. Those go both ways.
    const external = [];
    for (const m of movements) {
        if (taken.has(m)) continue;
        const parties = m.counterparties ?? [];
        // Trading with a market maker moves value between assets, never across
        // the portfolio's edge — in either direction.
        if (parties.length && parties.every(p => traders.has(p))
            && (m.kind === 'deposit' || m.kind === 'withdrawal')) {
            internal.push({
                reason: 'market-maker',
                date: m.date, asset: baseAsset(m.token), symbol: m.symbol, units: m.units,
                from: m.kind === 'withdrawal' ? bucketOf(m.token) : parties.join(', '),
                to: m.kind === 'withdrawal' ? parties.join(', ') : bucketOf(m.token),
                movements: [m],
            });
            continue;
        }
        const allVenues = parties.length && parties.every(p => venues.has(p));
        const allCustody = parties.length && parties.every(p => custody.has(p));
        if (allVenues && (m.kind === 'deposit' || allCustody)) {
            internal.push({
                reason: 'own-venue',
                date: m.date,
                asset: baseAsset(m.token),
                symbol: m.symbol,
                units: m.units,
                from: m.kind === 'withdrawal' ? bucketOf(m.token) : parties.join(', '),
                to: m.kind === 'withdrawal' ? parties.join(', ') : bucketOf(m.token),
                movements: [m],
            });
            continue;
        }
        external.push(m);
    }

    return { internal, external };
}

/** NEAR's implicit accounts: 64 lowercase hex characters. */
export function isImplicitAccount(account) {
    return typeof account === 'string' && account.length === 64 && /^[a-f0-9]+$/.test(account);
}

function valueOf(m, price) {
    const p = price(m.token, m.date);
    return p == null || !Number.isFinite(p) ? null : Math.abs(m.units * p);
}

function byTime(a, b) {
    try { const d = BigInt(a.at) - BigInt(b.at); return d < 0n ? -1 : d > 0n ? 1 : 0; } catch { return 0; }
}

function notAfter(a, b) {
    try { return BigInt(a) <= BigInt(b); } catch { return false; }
}

/** Block timestamps are nanoseconds, as strings too long for a Number. */
function secondsApart(a, b) {
    try {
        const diff = BigInt(a) - BigInt(b);
        return Number((diff < 0n ? -diff : diff) / 1000000n) / 1000;
    } catch {
        return null;
    }
}

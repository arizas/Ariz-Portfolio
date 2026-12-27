// Swaps that NEAR Intents settles as two transactions.
//
// The token you give goes to a deposit address made for the trade, and seconds
// later what you bought arrives from whoever filled it, under another hash. Read
// by hash alone neither side is a swap: each is booked at its own token's close,
// and the difference between the two is a gain or a loss that is never booked.
//
// A trade that fails looks almost the same, except that what comes back is the
// token you gave, from the same address. That is neither a sale nor a purchase.

import { bucketOf, isImplicitAccount, PORTFOLIO_VENUES } from '../portfolio/portfolio-transfers.js';
import { swapKeyForHash } from '../portfolio/flow-extract.js';
import { CONFIDENTIAL_TOKEN_PREFIX } from '../near/intents-tokens.js';

/** Fills arrive 3 to 13 seconds after the deposit. */
const FILL_WINDOW_SECONDS = 120;
const REFUND_WINDOW_SECONDS = 600;

const secondsAfter = (later, earlier) => Number(BigInt(later.at) - BigInt(earlier.at)) / 1e9;
const dayOf = (leg) => new Date(Number(BigInt(leg.at) / 1_000_000n)).toJSON().slice(0, 10);

/**
 * @param {Record<string, object[]>} fungibleByAccount  fungible_token_transactions.json per account
 * @returns {{swapKeys: Map<string, string>, refunds: Map<string, string>}}
 *   `swapKeys`: transaction hash -> the key both sides of its swap share.
 *   `refunds`: hash of a refund -> hash of the deposit it returned.
 */
export function pairSettledSwaps(fungibleByAccount = {}) {
    const swapKeys = new Map();
    const refunds = new Map();

    // The deposit address of a move into the confidential account is made the
    // same way, but nothing is bought with it.
    const shieldAddresses = new Set();
    for (const row of Object.values(fungibleByAccount).flat()) {
        const key = swapKeyForHash(row.transaction_hash);
        if (key?.startsWith?.(CONFIDENTIAL_TOKEN_PREFIX)) shieldAddresses.add(key.slice(CONFIDENTIAL_TOKEN_PREFIX.length));
    }

    for (const rows of Object.values(fungibleByAccount)) {
        const legs = rows
            .filter(row => row.block_timestamp && bucketOf(row.ft?.contract_id) === 'intents'
                && !row.transaction_hash?.startsWith('block-') && BigInt(row.delta_amount ?? 0) !== 0n)
            .map(row => ({
                hash: row.transaction_hash, token: row.ft.contract_id, at: row.block_timestamp,
                amount: BigInt(row.delta_amount), party: row.involved_account_id,
            }));
        // A transaction with several legs already says what it is.
        const legsOfHash = new Map();
        for (const leg of legs) legsOfHash.set(leg.hash, (legsOfHash.get(leg.hash) ?? 0) + 1);
        const alone = legs.filter(leg => legsOfHash.get(leg.hash) === 1)
            .sort((a, b) => (BigInt(a.at) < BigInt(b.at) ? -1 : 1));
        const given = alone.filter(leg => leg.amount < 0n && isImplicitAccount(leg.party) && !shieldAddresses.has(leg.party));
        const arrived = alone.filter(leg => leg.amount > 0n && leg.party && !PORTFOLIO_VENUES.has(leg.party)
            && !(leg.party in fungibleByAccount));
        const taken = new Set();

        // Latest deposit first, so that each takes the arrival right after it
        // and not one that belongs to a later trade.
        const firstAfter = (deposit, window, fits) => arrived.find(leg => {
            const seconds = secondsAfter(leg, deposit);
            return seconds >= 0 && seconds <= window && !taken.has(leg) && fits(leg);
        });
        const open = [];
        for (const deposit of given.toReversed()) {
            const refund = firstAfter(deposit, REFUND_WINDOW_SECONDS, leg => leg.token === deposit.token
                && leg.party === deposit.party && leg.amount <= -deposit.amount);
            if (refund) {
                taken.add(refund);
                refunds.set(refund.hash, deposit.hash);
            } else {
                open.push(deposit);
            }
        }
        for (const deposit of open) {
            // Both sides are priced at one day's close, so they must share it.
            const fill = firstAfter(deposit, FILL_WINDOW_SECONDS, leg => leg.token !== deposit.token && dayOf(leg) === dayOf(deposit));
            if (!fill) continue;
            taken.add(fill);
            swapKeys.set(deposit.hash, deposit.hash);
            swapKeys.set(fill.hash, deposit.hash);
        }
    }
    return { swapKeys, refunds };
}

// NEAR rows that say how much moved but not where to.
//
// The accounting export sometimes only knows a balance change from the block it
// happened in: the row has a synthetic `block-<height>` hash and no receiver.
// Read on its own, a deposit into a staking pool then looks like NEAR sold, and
// one side of a transfer between two of the portfolio's own accounts looks like
// NEAR sold and bought again. A stake booked that way uses up the purchase lots
// it should have kept, and the gain on the real sale later is lost.
//
// The other side of the move is on record: in the pool's own entries, or in the
// other account's rows. This finds it.

const NEAR = 1e24;
/** Gas is in the wallet's change and not in what the other side got. */
const GAS_TOLERANCE = 0.02 * NEAR;
/** Below this, two amounts agreeing within the gas says nothing. */
const MIN_AMOUNT = 0.1 * NEAR;
/** The two sides of one move settle a block or two apart. */
const MAX_BLOCKS_APART = 3;

/** A balance change with neither a transaction nor a receiver to its name. */
export function isUnnamedRow(tx) {
    return typeof tx?.hash === 'string' && tx.hash.startsWith('block-') && !tx.receiver_id;
}

const sameAmount = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= GAS_TOLERANCE;
const blocksApart = (a, b) => Math.abs(Number(a.block_height) - Number(b.block_height));

/** The candidate nearest in blocks, if any is near enough. */
function nearest(row, candidates) {
    return candidates
        .filter(c => blocksApart(row, c) <= MAX_BLOCKS_APART)
        .sort((a, b) => blocksApart(row, a) - blocksApart(row, b))[0];
}

/**
 * Name the staking pool on the unnamed rows that match a move in its entries.
 *
 * Both sides are changed in place: the row gets the pool as its receiver, and a
 * pool entry whose increase was booked as a reward, for want of a transaction,
 * becomes the deposit it was.
 *
 * @param {object[]} transactions  one account's native NEAR rows, with changedBalance
 * @param {Record<string, object[]>} entriesByPool  the account's staking entries, earnings recomputed
 */
export function nameStakingRows(transactions, entriesByPool) {
    const moves = Object.entries(entriesByPool).flatMap(([pool, entries]) => entries.flatMap(entry => {
        const move = { pool, entry, block_height: entry.block_height };
        if (entry.deposit > 0) return [{ ...move, change: entry.deposit }];
        if (entry.withdrawal > 0) return [{ ...move, change: -entry.withdrawal }];
        if (!entry.hash && entry.earnings > 0) return [{ ...move, change: entry.earnings, bookedAsReward: true }];
        return [];
    }));
    const used = new Set();
    for (const tx of transactions) {
        const change = Number(tx.changedBalance);
        if (!isUnnamedRow(tx) || Math.abs(change) < MIN_AMOUNT) continue;
        // What leaves the wallet arrives in the pool, and the other way round.
        const move = nearest(tx, moves.filter(m => !used.has(m)
            && Math.sign(m.change) === -Math.sign(change) && sameAmount(m.change, change)));
        if (!move) continue;
        used.add(move);
        tx.receiver_id = move.pool;
        if (move.bookedAsReward) {
            move.entry.deposit = move.entry.earnings;
            move.entry.earnings = 0;
        }
    }
}

/**
 * Give an unnamed row the transaction hash of its other side in another of the
 * portfolio's accounts, so the two cancel out as any own transfer does.
 *
 * The other side has to name this account, or be unnamed as well.
 *
 * @param {Record<string, object[]>} transactionsByAccount  native NEAR rows with changedBalance
 */
export function pairOwnTransfers(transactionsByAccount) {
    const used = new Set();
    for (const [account, transactions] of Object.entries(transactionsByAccount)) {
        for (const tx of transactions) {
            const change = Number(tx.changedBalance);
            if (!isUnnamedRow(tx) || used.has(tx) || Math.abs(change) < MIN_AMOUNT) continue;
            const candidates = Object.entries(transactionsByAccount)
                .filter(([other]) => other !== account)
                .flatMap(([, rows]) => rows)
                .filter(row => {
                    const otherChange = Number(row.changedBalance);
                    return !used.has(row)
                        && Math.sign(otherChange) === -Math.sign(change) && sameAmount(otherChange, change)
                        && (isUnnamedRow(row) || row.receiver_id === account || row.signer_id === account);
                });
            const other = nearest(tx, candidates);
            if (!other) continue;
            used.add(tx);
            used.add(other);
            tx.hash = other.hash;
        }
    }
}

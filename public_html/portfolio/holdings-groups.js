// The holdings overview: one entry per asset, whatever place it is kept in.
//
// The year report follows each place on its own — the account, NEAR Intents, the
// confidential ledger — since moving between them is a disposal there. Listed
// that way, a portfolio that is mostly NEAR reads as four unrelated tokens.
//
// Pure: takes what calculatePortfolio returned.

import { baseAsset } from './portfolio-transfers.js';
import { DUST_THRESHOLD } from './portfolio-data.js';

const NEAR = 'near';

// Below this part of the total, a holding is listed under "Other".
export const SMALL_SHARE = 0.001;

// What near.com calls a vault whose token goes by another name. By contract, not
// by symbol, which anybody can take.
const PRODUCT_NAMES = new Map([
    ['eth-0x0f38f1ce62776d4a0038bc6cac66877a5687383b.omft.near', 'Taler USDC'],
]);

/** The name a holding is listed under, with the product's own name when it has one. */
export function holdingName(holding) {
    const product = PRODUCT_NAMES.get(baseAsset(holding.token));
    return product ? `${product} · ${holding.displaySymbol}` : holding.displaySymbol;
}

const assetOf = (holding) => holding.liquidStaking ? NEAR : baseAsset(holding.token);

const sum = (values) => values.reduce((total, value) => total + value, 0);

/**
 * @param {object} portfolio from calculatePortfolio
 * @returns {{groups: object[], small: object[]}} largest first; `small` is empty
 *   unless there are at least two to put together
 */
export function groupHoldings(portfolio) {
    const total = portfolio.totalWithStaked || 0;
    const byAsset = new Map();
    const add = (asset, line) => {
        if (!byAsset.has(asset)) byAsset.set(asset, []);
        byAsset.get(asset).push(line);
    };

    if (portfolio.stakedAmount > DUST_THRESHOLD) {
        add(NEAR, {
            name: 'NEAR — staked', symbol: 'NEAR', staking: true,
            amount: portfolio.stakedAmount,
            assetAmount: portfolio.stakedAmount,
            price: portfolio.stakedValue != null ? portfolio.stakedValue / portfolio.stakedAmount : null,
            value: portfolio.stakedValue ?? null,
            costBasis: portfolio.stakedCostBasis || 0,
            unrealized: portfolio.stakedUnrealized ?? null,
        });
    }
    for (const holding of portfolio.holdings) {
        // Only what is held now: a token sold out of has a realized result, and
        // that is listed on its own.
        if (!(holding.amount > DUST_THRESHOLD)) continue;
        add(assetOf(holding), {
            name: holdingName(holding), symbol: holding.symbol,
            staking: !!holding.liquidStaking,
            stakedNear: holding.stakedNear ?? null,
            amount: holding.amount,
            // In units of the asset the group is about: stNEAR counts as the NEAR
            // it stands for, and as nothing that can be added up without a price.
            assetAmount: holding.liquidStaking ? holding.stakedNear ?? null : holding.amount,
            price: holding.price,
            value: holding.value,
            costBasis: holding.costBasis || 0,
            unrealized: holding.unrealized,
            priceMissing: holding.priceMissing,
            missingCostBasis: holding.missingCostBasis,
        });
    }

    // What the asset was worth at the opening, wherever it was kept then. Null when
    // some of it has no price, since the rest is not what it opened with.
    const openingOf = (asset) => {
        const held = portfolio.holdings.filter((h) => assetOf(h) === asset && h.ibAmount > DUST_THRESHOLD);
        if (held.some((h) => h.ibValue == null)) return null;
        return sum(held.map((h) => h.ibValue)) + (asset === NEAR ? portfolio.ibStakedValue || 0 : 0);
    };

    const groups = [...byAsset].map(([asset, lines]) => {
        lines.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
        const priced = lines.filter((line) => line.value != null);
        const value = priced.length ? sum(priced.map((line) => line.value)) : null;
        const measured = priced.filter((line) => line.unrealized != null);
        const costBasis = sum((priced.length ? priced : lines).map((line) => line.costBasis));
        const unrealized = measured.length ? sum(measured.map((line) => line.unrealized)) : null;
        return {
            asset,
            name: lines.length === 1 ? lines[0].name : asset === NEAR ? 'NEAR' : lines[0].symbol,
            symbol: asset === NEAR ? 'NEAR' : lines[0].symbol,
            lines,
            assetAmount: lines.every((line) => line.assetAmount != null) ? sum(lines.map((line) => line.assetAmount)) : null,
            value,
            costBasis,
            unrealized,
            unrealizedPct: unrealized != null && costBasis > 0 ? (unrealized / costBasis) * 100 : null,
            opening: openingOf(asset),
            share: value != null && total > 0 ? value / total : null,
        };
    }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));

    // One without a price is not small: its value is unknown, and that has to show.
    const small = groups.filter((group) => group.share != null && group.share < SMALL_SHARE);
    if (small.length < 2) return { groups, small: [] };
    return { groups: groups.filter((group) => !small.includes(group)), small };
}

/**
 * The period's realized result per token, also those sold out of, so the list
 * adds up to the total. Largest gain first.
 */
export function realizedByToken(portfolio) {
    return portfolio.holdings
        .filter((holding) => Math.abs(holding.realized) >= 0.005)
        .map((holding) => ({ name: holdingName(holding), realized: holding.realized }))
        .sort((a, b) => b.realized - a.realized);
}

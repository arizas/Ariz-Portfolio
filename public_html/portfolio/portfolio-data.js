// Portfolio: fiscal-year movement (IB -> realized -> UB) + current status.
//
// Reuses the year report FIFO engine (calculateYearReportData + calculateProfitLoss).
//
//   IB (opening balance, at the "from" date)
//   + realized gain/loss during the period (every disposal / swap is a realization)
//   + change in unrealized value
//   = UB (closing balance, at the valuation date)
//
// The valuation date is the last completed day with prices, and the prices are
// the year report's daily ones, so this page and that day's row in the year
// report show the same value for the same holdings.
//
// How each number is derived from the FIFO:
//   - UB holdings / cost basis / value : openPositions after the FULL history pass.
//   - Realized P/L in period           : per-day FIFO profit/loss, summed from the
//                                        "from" date to today.
//   - IB holdings / cost basis         : openPositions after a FIFO pass TRUNCATED to
//                                        days before the "from" date.
//   - IB market value                  : IB holdings valued at the EOD price of the
//                                        day before the "from" date, so an
//                                        opening is the closing before it.
//   - Result in period                 : realized + how much unrealized changed.
//                                        What was gained or lost before the
//                                        period is in the opening already.
//
// Two-level caching: the heavy full-history FIFO + price fetch runs once per
// currency (baseCache). IB (which depends on the "from" date) is a CPU-only
// truncated FIFO pass, cached per currency+date.

import { getAllFungibleTokenEntries, getTokenExclusions } from '../storage/domainobjectstore.js';
import {
    calculateYearReportData,
    calculateProfitLoss,
    getDecimalConversionValue
} from '../yearreport/yearreportdata.js';
import { resolveSymbol, resolveDisplaySymbol } from '../near/intents-tokens.js';
import { getEODPrice, getEODPriceMap } from '../pricedata/pricedata.js';
import { getReceivedAccounts } from '../storage/domainobjectstore.js';
import { movementsForToken, receivedClassifier, mergedReceivedTypes } from './flow-extract.js';
import { decomposeFlows } from './flow-decomposition.js';

// Tokens that are staked NEAR: held and priced like any other token, and shown as
// staked. That is only where they are shown; the total, the result and the flows
// treat them as the holdings they are.
const LIQUID_STAKING_SYMBOLS = new Set(['STNEAR', 'LINEAR', 'NEARX', 'LST']);

const NEAR_TOKEN = ''; // native NEAR is represented by an empty token id in the year report
export const DUST_THRESHOLD = 1e-9;

const baseCache = new Map(); // currency -> base data (heavy: FIFO + prices)
const ibCache = new Map();   // `${currency}|${fromDate}` -> Map(token -> ib snapshot)

// What the exclude list was when the caches were filled. It can change on its own
// page, through the assistant or by a sync, and none of them know about this one.
let cachedExclusions;

export function clearPortfolioCache() {
    baseCache.clear();
    ibCache.clear();
}

async function getTokenList() {
    const tokens = [{ token: NEAR_TOKEN, symbol: 'NEAR', displaySymbol: 'NEAR' }];
    const ftEntries = await getAllFungibleTokenEntries();
    for (const entry of ftEntries) {
        const symbol = (await resolveSymbol(entry.contractId)) || entry.symbol;
        const displaySymbol = await resolveDisplaySymbol(entry.contractId, entry.symbol);
        tokens.push({ token: entry.contractId, symbol, displaySymbol });
    }
    return tokens;
}

function summarizeOpenPositions(openPositions) {
    let remainingRaw = 0;
    let costBasis = 0;
    for (const position of openPositions) {
        remainingRaw += position.remainingAmount;
        if (position.initialAmount > 0) {
            costBasis += position.convertedValue * (position.remainingAmount / position.initialAmount);
        }
    }
    return { remainingRaw, costBasis };
}

// On-chain liquid/staked NEAR split at a point in time.
//
// Transfers to/from staking pools are invisible to the FIFO (excluded in
// calculateYearReportData at the deposit/withdrawal step), so the FIFO "remaining"
// lumps liquid + staked NEAR together - which is why the liquid row looked ~40x too
// high and the staked balance was double-counted. The real split lives in the daily
// balances: `accountBalance` is the summed on-chain (liquid) balance and
// `stakingBalance` is the staked balance (both raw yocto). Pass `before`
// (yyyy-MM-dd, exclusive) for an IB snapshot day; omit it for the latest day.
export function nearLiquidStakedRaw(dailyBalances, before) {
    const dates = Object.keys(dailyBalances); // chronological (yyyy-MM-dd insertion order)
    let day;
    if (before) {
        for (const ds of dates) {
            if (ds < before) day = dailyBalances[ds];
            else break;
        }
    } else {
        day = dailyBalances[dates[dates.length - 1]];
    }
    const liquidRaw = Number(day?.accountBalance ?? 0n);
    const stakedRaw = day?.stakingBalance ?? 0;
    return { liquidRaw, stakedRaw, totalRaw: liquidRaw + stakedRaw };
}

// How far back to look for a day every holding has a price for.
const MAX_DAYS_BACK = 7;

/**
 * The day the portfolio is valued on: the newest completed (UTC) day on which
 * every token held has a daily price. The gateway collects a day's price some
 * time after the day is over, so the newest day can lack one; the whole
 * portfolio then steps back together, since prices from different days cannot be
 * checked against any row of the year report. A token with no price in the
 * whole window does not hold the others back.
 *
 * @param {Array<{token: string, dailyBalances: object}>} series
 * @param {(token: string, date: string) => Promise<number>} priceOn 0 when missing
 * @param {string} today 'yyyy-MM-dd'
 * @returns {Promise<{valuationDate: string, pricesUnavailable: boolean}>}
 */
export async function pickValuationDate(series, priceOn, today) {
    const dates = Object.keys(series[0]?.dailyBalances ?? {}).sort();
    const completed = dates.filter(d => d < today);
    const candidates = (completed.length ? completed : dates).slice(-1 - MAX_DAYS_BACK).reverse();
    const held = series.filter(s => Number(s.dailyBalances[candidates[0]]?.totalBalance ?? 0) > 0);
    const pricedDays = [];
    for (const { token } of held) {
        const days = new Set();
        for (const date of candidates) if (await priceOn(token, date)) days.add(date);
        if (days.size) pricedDays.push(days);
    }
    return {
        valuationDate: candidates.find(date => pricedDays.every(days => days.has(date))) ?? candidates[0],
        pricesUnavailable: held.length > 0 && pricedDays.length === 0
    };
}

/**
 * Heavy per-currency computation, cached. Runs the full-history FIFO for every
 * token to get the holdings on the valuation date, cost basis, the per-day realized
 * series, value/unrealized, and keeps each token's daily balances for IB passes.
 */
async function computeBase(currency, onProgress, force) {
    const exclusions = JSON.stringify(await getTokenExclusions());
    if (exclusions !== cachedExclusions) {
        clearPortfolioCache();
        cachedExclusions = exclusions;
    }
    if (!force && baseCache.has(currency)) {
        return baseCache.get(currency);
    }

    const tokens = await getTokenList();
    const holdings = [];
    let nearStakedCostBasis = 0; // staked share of NEAR's FIFO cost basis (see below)

    const series = [];
    for (let i = 0; i < tokens.length; i++) {
        onProgress(`Reading ${tokens[i].displaySymbol} (${i + 1}/${tokens.length})`);
        const { dailyBalances } = await calculateYearReportData(tokens[i].token);
        series.push({ token: tokens[i].token, dailyBalances });
    }
    const { valuationDate, pricesUnavailable } = await pickValuationDate(
        series, (token, date) => getEODPrice(currency, date, token), new Date().toISOString().slice(0, 10));

    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        onProgress(`Calculating ${t.displaySymbol} (${i + 1}/${tokens.length})`);

        // Nothing after the valuation date: a movement there has no price yet.
        const dailyBalances = Object.fromEntries(
            Object.entries(series[i].dailyBalances).filter(([date]) => date <= valuationDate));
        const { openPositions } = await calculateProfitLoss(dailyBalances, currency, t.token);

        const decimalConversionValue = t.token
            ? getDecimalConversionValue(t.token)
            : Math.pow(10, -24);

        const { remainingRaw, costBasis } = summarizeOpenPositions(openPositions);
        let amount = remainingRaw * decimalConversionValue;
        let holdingCostBasis = costBasis;

        // Re-split NEAR into its real on-chain liquid vs staked buckets. The liquid
        // holding row must reflect actual liquid NEAR (accountBalance), not the FIFO
        // total (which still counts everything ever staked); the staked share of the
        // cost basis is carried out via base.stakedCostBasis for the staked row.
        if (t.token === NEAR_TOKEN) {
            const { liquidRaw, totalRaw } = nearLiquidStakedRaw(dailyBalances);
            if (totalRaw > 0) {
                amount = liquidRaw * decimalConversionValue;
                holdingCostBasis = costBasis * (liquidRaw / totalRaw);
                nearStakedCostBasis = costBasis - holdingCostBasis;
            }
        }

        // Per-day realized net P/L (gain - loss) from FIFO disposals. FIFO is
        // prefix-consistent, so a later truncated pass won't change these days.
        const realizationsByDate = [];
        for (const datestring in dailyBalances) {
            const net = (dailyBalances[datestring].profit || 0) - (dailyBalances[datestring].loss || 0);
            if (net !== 0) {
                realizationsByDate.push({ date: datestring, net });
            }
        }

        holdings.push({
            token: t.token,
            symbol: t.symbol,
            displaySymbol: t.displaySymbol,
            liquidStaking: LIQUID_STAKING_SYMBOLS.has(String(t.symbol).toUpperCase()),
            amount,
            costBasis: holdingCostBasis,
            missingCostBasis: amount > DUST_THRESHOLD && !(holdingCostBasis > 0),
            realizationsByDate,
            decimalConversionValue,
            dailyBalances
        });
    }

    onProgress('Reading daily prices');
    for (const h of holdings) {
        h.price = h.amount > DUST_THRESHOLD
            ? (await getEODPrice(currency, valuationDate, h.token)) || null : null;
    }
    const nearPrice = (await getEODPrice(currency, valuationDate, NEAR_TOKEN)) || null;

    let totalValue = 0;
    let totalCost = 0;
    for (const h of holdings) {
        const price = h.price;
        h.value = price != null ? h.amount * price : null;
        h.priceMissing = price == null && h.amount > DUST_THRESHOLD;
        h.unrealized = (h.value != null) ? h.value - h.costBasis : null;
        h.unrealizedPct = (h.unrealized != null && h.costBasis > 0)
            ? (h.unrealized / h.costBasis) * 100 : null;
        if (h.value != null) {
            totalValue += h.value;
            totalCost += h.costBasis;
        }
    }

    // Staking (NEAR-only in this app) is excluded from the FIFO, so staked NEAR is
    // not in the liquid holdings above. Expose the staked-NEAR balance series (raw
    // yocto per day) so the portfolio can show it as its own line and value it.
    const nearHolding = holdings.find(h => h.token === NEAR_TOKEN);
    const stakedRawByDate = {};
    if (nearHolding) {
        for (const ds in nearHolding.dailyBalances) {
            const sb = nearHolding.dailyBalances[ds].stakingBalance;
            // Zero included: it is what ends a stake. Skipped, the last balance
            // above zero stayed the latest one, and unstaked NEAR was counted
            // both as staked and as whatever it had become.
            if (sb != null) stakedRawByDate[ds] = sb;
        }
    }

    const base = {
        currency, holdings, totalValue, totalCost,
        stakedRawByDate,
        stakedCostBasis: nearStakedCostBasis,
        pricesUnavailable,
        valuationDate,
        nearPrice,
        nearDecimal: Math.pow(10, -24)
    };
    baseCache.set(currency, base);
    return base;
}

function liquidStakingTotal(base) {
    return base.holdings.reduce((sum, h) => sum + (h.liquidStaking ? h.value ?? 0 : 0), 0);
}

// A period opens with what the day before it closed with: the same holdings at the
// same prices, so an opening on 1 January is the closing on 31 December. That day
// can be later than the last one with prices, and the period then opens there.
function openingPriceDate(base, fromDate) {
    const dayBefore = new Date(Date.parse(fromDate) - 86_400_000).toISOString().slice(0, 10);
    return dayBefore > base.valuationDate ? base.valuationDate : dayBefore;
}

/**
 * IB snapshot (opening balance) per token at `fromDate`: holdings and cost basis
 * from a FIFO pass truncated to days BEFORE fromDate, valued at the EOD price of
 * the last of them. Cached per currency+date.
 */
async function computeIbSnapshot(base, currency, fromDate, onProgress) {
    const cacheKey = `${currency}|${fromDate}`;
    if (ibCache.has(cacheKey)) {
        return ibCache.get(cacheKey);
    }

    const snapshot = new Map();
    const priceDate = openingPriceDate(base, fromDate);
    for (const h of base.holdings) {
        // Truncate daily balances to days strictly before the from date.
        const truncated = {};
        for (const ds in h.dailyBalances) {
            if (ds < fromDate) truncated[ds] = h.dailyBalances[ds];
        }
        const { openPositions } = await calculateProfitLoss(truncated, currency, h.token);
        const { remainingRaw, costBasis } = summarizeOpenPositions(openPositions);
        let ibAmount = remainingRaw * h.decimalConversionValue;
        let ibCostBasis = costBasis;

        // Same liquid/staked split as the UB pass, but at the IB date - so the
        // opening liquid NEAR row is consistent with the current liquid row.
        let ibStakedCostBasis = 0;
        if (h.token === NEAR_TOKEN) {
            const { liquidRaw, totalRaw } = nearLiquidStakedRaw(h.dailyBalances, fromDate);
            if (totalRaw > 0) {
                ibAmount = liquidRaw * h.decimalConversionValue;
                ibCostBasis = costBasis * (liquidRaw / totalRaw);
                // The staked share was being worked out and thrown away. Kept,
                // the opening staked position can be compared against its own
                // cost — see the reconciliation in calculateFlowDecomposition,
                // where the now-side counted staked unrealized and the opening
                // side silently did not.
                ibStakedCostBasis = costBasis - ibCostBasis;
            }
        }

        let ibValue = null;
        if (ibAmount > DUST_THRESHOLD) {
            const ibPrice = await getEODPrice(currency, priceDate, h.token);
            ibValue = ibPrice ? ibAmount * ibPrice : null;
        } else {
            ibValue = 0;
        }

        snapshot.set(h.token, { ibAmount, ibCostBasis, ibValue, ibStakedCostBasis });
    }

    ibCache.set(cacheKey, snapshot);
    return snapshot;
}

/**
 * Full fiscal-year portfolio for a currency and a "from" date.
 *
 * @param {string} currency - lowercase currency code (e.g. 'nok')
 * @param {string} fromDate - 'yyyy-MM-dd'; start of the fiscal period (IB date)
 * @param {(msg:string)=>void} [onProgress]
 * @param {{force?: boolean}} [opts]
 */
export async function calculatePortfolio(currency, fromDate, onProgress = () => {}, { force = false } = {}) {
    const base = await computeBase(currency, onProgress, force);
    const ibSnapshot = await computeIbSnapshot(base, currency, fromDate, onProgress);

    let totalRealized = 0;
    let ibValue = 0;
    let ibCost = 0;
    let ibLiquidUnrealized = 0;

    const holdings = base.holdings.map(h => {
        let realized = 0;
        for (const r of h.realizationsByDate) {
            if (r.date >= fromDate) realized += r.net;
        }
        const ib = ibSnapshot.get(h.token) || { ibAmount: 0, ibCostBasis: 0, ibValue: 0 };
        totalRealized += realized;
        ibCost += ib.ibCostBasis || 0;
        ibValue += ib.ibValue || 0;
        // Without a price there is no saying what was gained: not a loss of it all.
        if (ib.ibValue != null) ibLiquidUnrealized += ib.ibValue - (ib.ibCostBasis || 0);
        return {
            token: h.token,
            symbol: h.symbol,
            displaySymbol: h.displaySymbol,
            liquidStaking: h.liquidStaking,
            // What it is worth in NEAR, which is how a wallet shows a stake.
            stakedNear: h.liquidStaking && h.value != null && base.nearPrice ? h.value / base.nearPrice : null,
            amount: h.amount,
            price: h.price,
            value: h.value,
            costBasis: h.costBasis,
            unrealized: h.unrealized,
            unrealizedPct: h.unrealizedPct,
            priceMissing: h.priceMissing,
            missingCostBasis: h.missingCostBasis,
            realized,
            ibAmount: ib.ibAmount,
            ibCostBasis: ib.ibCostBasis,
            ibValue: ib.ibValue
        };
    });

    const visibleHoldings = holdings
        .filter(h => h.amount > DUST_THRESHOLD || Math.abs(h.realized) > 1e-9 || h.ibAmount > DUST_THRESHOLD)
        .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));

    const totalUnrealized = base.totalValue - base.totalCost;
    const liquidStakingValue = liquidStakingTotal(base);

    // Staked NEAR (shown on its own line, kept out of the liquid IB→UB movement).
    // Current = latest staking balance; IB = last staking balance before fromDate
    // (0 here, since staking started during the period).
    const stakedDates = Object.keys(base.stakedRawByDate).sort();
    const currentStakedRaw = stakedDates.length ? base.stakedRawByDate[stakedDates[stakedDates.length - 1]] : 0;
    let ibStakedRaw = 0;
    for (const ds of stakedDates) {
        if (ds < fromDate) ibStakedRaw = base.stakedRawByDate[ds];
        else break;
    }
    const stakedAmount = currentStakedRaw * base.nearDecimal;
    const ibStakedAmount = ibStakedRaw * base.nearDecimal;
    const stakedValue = base.nearPrice != null ? stakedAmount * base.nearPrice : null;
    const ibNearPrice = ibStakedAmount > DUST_THRESHOLD ? await getEODPrice(currency, openingPriceDate(base, fromDate), NEAR_TOKEN) : 0;
    const ibStakedValue = ibStakedAmount > DUST_THRESHOLD ? ibStakedAmount * ibNearPrice : 0;
    // Staked NEAR's share of the FIFO cost basis (see computeBase), so the staked
    // row shows real unrealized P/L instead of pure market value.
    const stakedCostBasis = base.stakedCostBasis || 0;
    const stakedUnrealized = stakedValue != null && stakedCostBasis > 0 ? stakedValue - stakedCostBasis : null;

    // The same figure at the opening date, so a period's change in unrealized
    // value can be measured on the same basis at both ends.
    const ibStakedCostBasis = ibSnapshot.get(NEAR_TOKEN)?.ibStakedCostBasis || 0;
    const ibStakedUnrealized = ibStakedAmount > DUST_THRESHOLD && ibStakedCostBasis > 0
        ? ibStakedValue - ibStakedCostBasis : null;

    // Unrealized is measured from what a holding cost, whenever that was. Only its
    // change since the opening belongs to the period. Staked NEAR counts at both
    // ends, or staking would move a gain in or out of the result.
    const ibUnrealized = ibLiquidUnrealized + (ibStakedUnrealized ?? 0);
    const unrealizedChange = totalUnrealized + (stakedUnrealized ?? 0) - ibUnrealized;

    return {
        currency,
        fromDate,
        pricesUnavailable: base.pricesUnavailable,
        valuationDate: base.valuationDate,
        holdings: visibleHoldings,
        // UB (valuation date) — every token held, liquid-staking tokens included
        totalValue: base.totalValue,
        totalCost: base.totalCost,
        totalUnrealized,
        totalUnrealizedPct: base.totalCost > 0 ? (totalUnrealized / base.totalCost) * 100 : null,
        // IB (opening balance) — liquid holdings
        ibValue,
        ibCost,
        // Period result
        totalRealized,
        ibUnrealized,
        unrealizedChange,
        totalResult: totalRealized + unrealizedChange,
        // The part of totalValue that is liquid-staking tokens, and its worth in NEAR
        liquidStakingValue,
        liquidStakingNear: base.nearPrice ? liquidStakingValue / base.nearPrice : null,
        // NEAR in staking pools, not in totalValue
        stakedAmount,
        stakedValue,
        stakedCostBasis,
        stakedUnrealized,
        ibStakedAmount,
        ibStakedValue,
        ibStakedCostBasis,
        ibStakedUnrealized,
        // Complete asset picture
        totalWithStaked: base.totalValue + (stakedValue || 0),
        ibWithStaked: ibValue + (ibStakedValue || 0)
    };
}

// ---------------------------------------------------------------------------
// Value-over-time series (for the portfolio "wave" chart)
// ---------------------------------------------------------------------------

function toDate(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
}

function toIso(date) {
    return date.toISOString().slice(0, 10);
}

/**
 * Build the list of sample dates from fromDate to `today` (inclusive) at the given
 * granularity. `today` is always the final point; the chart passes the valuation
 * date, so it ends where the summary cards are.
 *   - 'day'   : every calendar day
 *   - 'week'  : every 7th day from fromDate
 *   - 'month' : the 1st of each month from fromDate's month
 */
export function buildSampleDates(fromDate, today, granularity) {
    const start = toDate(fromDate);
    const end = toDate(today);
    if (end < start) {
        return [toIso(end)];
    }
    const dates = [];

    if (granularity === 'day') {
        for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
            dates.push(toIso(d));
        }
    } else if (granularity === 'week') {
        for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 7)) {
            dates.push(toIso(d));
        }
    } else {
        // month: 1st of each month within range
        let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
        while (d <= end) {
            dates.push(toIso(d < start ? start : d));
            d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
        }
    }

    const lastIso = toIso(end);
    if (dates[dates.length - 1] !== lastIso) {
        dates.push(lastIso);
    }
    return dates;
}

// Index of the largest key <= date in an ascending array of 'yyyy-MM-dd' keys
// (carry-forward lookup). Returns -1 if every key is after date.
function latestAtOrBefore(sortedKeys, date) {
    let lo = 0, hi = sortedKeys.length - 1, res = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (sortedKeys[mid] <= date) { res = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return res;
}

/**
 * Total portfolio value over time, split into liquid and staked, for a currency,
 * period and granularity. Reuses the cached heavy base computation (FIFO + daily
 * balances + price fetches), so it's cheap to re-run when only the granularity
 * changes.
 *
 * For each sample date: liquid = Σ (on-chain balance that day × EOD price that day)
 * over all tokens but the liquid-staking ones; staked = those, and NEAR in staking
 * pools that day × NEAR EOD price that day.
 * Missing prices carry forward the last known price (relevant past CoinGecko's
 * ~365-day altcoin history limit). The final point is anchored to the
 * totals so the chart's end matches the summary cards exactly.
 *
 * @param {string} currency - lowercase currency code (e.g. 'nok')
 * @param {string} fromDate - 'yyyy-MM-dd' start of the period
 * @param {'day'|'week'|'month'} [granularity='month']
 * @param {(msg:string)=>void} [onProgress]
 * @param {{force?: boolean}} [opts]
 * @returns {Promise<{currency,fromDate,granularity,series:{date,liquid,staked,total}[]}>}
 */
export async function calculatePortfolioSeries(currency, fromDate, granularity = 'month', onProgress = () => {}, { force = false } = {}) {
    const base = await computeBase(currency, onProgress, force);
    onProgress('Building value history');

    const sampleDates = buildSampleDates(fromDate, base.valuationDate, granularity);

    // Price history per token, fetched once and looked up locally with carry-forward.
    const priceCache = new Map(); // token -> { map, keys }
    async function priceInfo(token) {
        if (!priceCache.has(token)) {
            const map = await getEODPriceMap(currency, token);
            const keys = map.__constant != null ? null : Object.keys(map).sort();
            priceCache.set(token, { map, keys });
        }
        return priceCache.get(token);
    }
    function priceOn(info, date) {
        if (info.map.__constant != null) return info.map.__constant;
        if (!info.keys.length) return 0;
        const idx = latestAtOrBefore(info.keys, date);
        return idx < 0 ? 0 : (info.map[info.keys[idx]] || 0);
    }

    const nearInfo = await priceInfo(NEAR_TOKEN);
    const stakedKeys = Object.keys(base.stakedRawByDate).sort();

    const series = [];
    for (const d of sampleDates) {
        let liquid = 0;
        let staked = 0;
        for (const h of base.holdings) {
            const day = h.dailyBalances[d];
            if (!day) continue;
            const raw = Number(day.accountBalance);
            if (!raw) continue;
            const amount = raw * h.decimalConversionValue;
            const price = priceOn(await priceInfo(h.token), d);
            if (!price) continue;
            if (h.liquidStaking) staked += amount * price;
            else liquid += amount * price;
        }

        const sIdx = latestAtOrBefore(stakedKeys, d);
        if (sIdx >= 0) {
            const stakedRaw = base.stakedRawByDate[stakedKeys[sIdx]];
            const nearPrice = priceOn(nearInfo, d);
            if (stakedRaw && nearPrice) staked += stakedRaw * base.nearDecimal * nearPrice;
        }

        series.push({ date: d, liquid, staked, total: liquid + staked });
    }

    // Anchor the final point to the totals so the chart end matches the cards.
    if (series.length) {
        const last = series[series.length - 1];
        const liquidStakingValue = liquidStakingTotal(base);
        last.liquid = base.totalValue - liquidStakingValue;
        const currentStakedRaw = stakedKeys.length ? base.stakedRawByDate[stakedKeys[stakedKeys.length - 1]] : 0;
        last.staked = liquidStakingValue + currentStakedRaw * base.nearDecimal * (base.nearPrice ?? 0);
        last.total = last.liquid + last.staked;
    }

    return { currency, fromDate, granularity, series };
}


// ---------------------------------------------------------------------------
// Where the money came from
// ---------------------------------------------------------------------------

/**
 * Split the change in portfolio value since `fromDate` into what crossed the
 * boundary and what was earned:
 *
 *     opening + net flows + gain = closing
 *
 * Reuses the cached FIFO pass, so this costs price lookups rather than a second
 * traversal. See docs/performance-comparison.md §0.
 *
 * @returns {Promise<object>} the decomposeFlows result, plus `currency` and
 *   `fromDate`. `ok: false` when it refuses to guess at an unpriced flow.
 */
/**
 * Does this holding earn while standing still?
 *
 * Staking raises the staked balance without any transfer, so a holding can need
 * a price for a day it never moved on.
 */
function earnsWithoutMoving(holding, fromDate) {
    for (const [date, day] of Object.entries(holding.dailyBalances ?? {})) {
        if (fromDate && date < fromDate) continue;
        if (Number(day?.stakingRewards ?? 0)) return true;
    }
    return false;
}

/**
 * Does this holding take part in the flow decomposition?
 *
 * Not having moved is not the same as having nothing to price. A holding that
 * only staked has rewards to value and no movement to trigger the lookup, so
 * leaving it out valued those rewards at nothing — which reports income as the
 * market having moved, the one distinction the split between rewards and value
 * change exists to draw.
 */
export function takesPartInFlows(holding, { movementCount = 0, fromDate } = {}) {
    return movementCount > 0 || earnsWithoutMoving(holding, fromDate);
}

export async function calculateFlowDecomposition(currency, fromDate, onProgress = () => {}, { force = false } = {}) {
    const base = await computeBase(currency, onProgress, force);
    const portfolio = await calculatePortfolio(currency, fromDate, onProgress, { force });

    // Shipped defaults sit under the user's own choices, the same way deposit
    // accounts already work, so a known payer arrives pre-classified and a later
    // correction still reaches anyone who never set a type for that counterparty.
    const classify = receivedClassifier(mergedReceivedTypes(await getReceivedAccounts()));

    const movements = [];
    const priceByToken = new Map();
    const neverPriced = new Set();
    // Why the history could not be loaded, when it could not. Kept apart from
    // the token's own price situation on purpose — see below.
    const historyUnavailable = {};

    for (const holding of base.holdings) {
        const own = movementsForToken({
            token: holding.token,
            symbol: holding.symbol,
            dailyBalances: holding.dailyBalances,
            decimalConversionValue: holding.decimalConversionValue,
            classifyReceived: classify,
            from: fromDate,
        });
        if (!takesPartInFlows(holding, { movementCount: own.length, fromDate })) continue;
        movements.push(...own);

        onProgress(`Pricing movements for ${holding.displaySymbol}`);
        let map = {};
        // Did the question get an answer at all? getEODPriceMap now lets a
        // signature request and a silent gateway through rather than returning
        // an empty map, and catching them here would put them straight back:
        // the token would land in neverPriced — "no market anywhere" — and its
        // movements would be dropped from a decomposition that then reported
        // itself as fine. The one collapse the rethrow exists to prevent,
        // rebuilt one caller further in.
        let answered = true;
        try {
            map = await getEODPriceMap(currency, holding.token) ?? {};
        } catch (e) {
            answered = false;
            if (e?.name === 'SignatureRequiredError') historyUnavailable.signature = true;
            else if (e?.name === 'PriceServiceNotAnsweringError') historyUnavailable.gateway = e.message;
            else console.error(`Failed to load price history for ${holding.token}`, e);
        }
        // No dated entries at all means no market anywhere — a scam airdrop
        // rather than a real asset with a hole in its history. Those two have to
        // be told apart or a worthless token vetoes the whole calculation. Not
        // having been able to ask is a third thing again, and evidence of
        // neither.
        if (answered
            && !Object.keys(map).some(k => /^\d{4}-\d{2}-\d{2}$/.test(k))
            && map.__constant == null) {
            neverPriced.add(holding.token);
        }
        priceByToken.set(holding.token, map);
    }

    const price = (token, date) => {
        const map = priceByToken.get(token);
        if (!map) return null;
        if (map.__constant != null) return map.__constant;
        // A stored zero is not a price. The gateway has answered 0 for a lookup
        // it did not understand before, and the merge keeps such an entry for
        // good — so treating it as real values a movement at nothing and says
        // nothing about it. The combined year report already reads it this way;
        // these two must not disagree about the same stored number.
        const p = map[date];
        return p == null || p === 0 ? null : p;
    };

    // An upper bound for movements that cannot be priced on their day — price
    // history routinely lags the last few days for smaller tokens. The latest price
    // is enough: the only question is whether the movement could matter.
    const currentBySymbol = {};
    for (const h of base.holdings) {
        if (h.price != null) currentBySymbol[h.token] = h.price;
    }
    const estimateValue = (token, units) => {
        const p = currentBySymbol[token];
        return p == null ? null : units * p;
    };

    // Staking rewards raise the staked balance without any transfer, so they are
    // inside `closing` and inside `gain`. Named here, they can be told apart
    // from the price moving.
    let stakingRewards = 0;
    for (const holding of base.holdings) {
        for (const [date, day] of Object.entries(holding.dailyBalances ?? {})) {
            if (fromDate && date < fromDate) continue;
            const raw = Number(day?.stakingRewards ?? 0);
            if (!raw) continue;
            const p = price(holding.token, date);
            if (p == null || !Number.isFinite(p)) continue;
            stakingRewards += raw * holding.decimalConversionValue * p;
        }
    }

    const stakedUnrealizedNow = portfolio.stakedUnrealized ?? 0;
    const result = decomposeFlows({
        movements,
        price,
        neverPriced,
        estimateValue,
        stakingRewards,
        opening: portfolio.ibWithStaked ?? 0,
        closing: portfolio.totalWithStaked ?? 0,
        fifo: {
            realized: portfolio.totalRealized ?? 0,
            unrealizedNow: (portfolio.totalUnrealized ?? 0) + stakedUnrealizedNow,
            // Staked on both ends or neither. Counting it now and not at the
            // opening made the period look better than it was by the whole of a
            // staked position's unrealized loss, and the reconciliation blamed
            // the flows for it.
            unrealizedOpening: (portfolio.ibValue ?? 0) - (portfolio.ibCost ?? 0)
                + (portfolio.ibStakedUnrealized ?? 0)
        }
    });

    return { ...result, currency, fromDate, historyUnavailable };
}

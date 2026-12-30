import { fetchFromArizGateway, SignatureRequiredError, hasFreshToken } from "../arizgateway/arizgatewayaccess.js";
import { getCustomExchangeRates, setCustomExchangeRates, getHistoricalPriceData as readHistoricalPriceData, setHistoricalPriceData, getCurrencyList as getStoredCurrencyList, setCurrencyList, listStoredPriceHistories } from "../storage/domainobjectstore.js";
import { resolveSymbol, stripConfidentialPrefix } from "../near/intents-tokens.js";
import { retry } from "../near/retry.js";

const defaultToken = 'NEAR';
const skipFetchingPrices = {};

// A price history is one file holding every date for one token/currency. Reading
// it is a whole OPFS read plus a JSON.parse, and a report asks for one date at a
// time: a year of NEAR is 365 reads of the same file. Per token that was merely
// slow; summing every token over a year it is the difference between a usable
// view and an unusable one.
//
// So the parsed file is held for the session. The only production writer is
// fetchHistoricalPricesFromArizGateway below, which drops its own key after
// writing, so a token whose history arrives mid-session is picked up on the next
// read rather than staying at its pre-fetch state.
const priceHistoryCache = new Map();

// Case-insensitive on the token: the store keeps one file for STNEAR and stNEAR,
// so the cache must keep one entry, or a write under one spelling would leave
// the other spelling's entry stale for the rest of the session.
const priceHistoryCacheKey = (token, currency) => `${token.toUpperCase()}\u0000${currency}`;

async function getHistoricalPriceData(token, currency) {
    const key = priceHistoryCacheKey(token, currency);
    if (!priceHistoryCache.has(key)) {
        // Frozen because the same object is now handed to every caller. A caller
        // that writes into it would poison the session silently; frozen, it
        // throws at the write instead.
        priceHistoryCache.set(key, Object.freeze(await readHistoricalPriceData(token, currency)));
    }
    return priceHistoryCache.get(key);
}

/**
 * Forget cached price histories. Called after a write, and by tests that put
 * price data straight into storage.
 */
export function clearPriceHistoryCache() {
    priceHistoryCache.clear();
}

/**
 * Thrown when the price service (Ariz gateway) can't be reached for the current
 * spot prices after retries - i.e. a transient outage that affects *every* token,
 * as opposed to a single token genuinely having no price. Carries the token list
 * so the caller can show a clear "price service unavailable" banner instead of
 * making every holding look like it individually has "no price".
 */
export class PriceServiceUnavailableError extends Error {
    constructor(tokens, cause) {
        super(`Price service unavailable (could not fetch current prices for ${tokens.length} token(s))`);
        this.name = 'PriceServiceUnavailableError';
        this.tokens = tokens;
        this.cause = cause;
    }
}

export function setSkipFetchingPrices(token, currency) {
    skipFetchingPrices[`${token}-${currency}`] = true;
}

// The newest date in a history. A date missing before it is a hole the
// gateway already answered past — a day before a token listed, a gap in a
// provider's series — and asking again returns the same hole. Every visit to
// the year report used to re-download every token with such a date, because
// the session latch below forgets on reload. Only a date after it can be a
// close the gateway has collected since.
const newestDates = new WeakMap();
function newestDate(pricedata) {
    if (!newestDates.has(pricedata)) {
        let newest = null;
        for (const date of Object.keys(pricedata)) if (newest === null || date > newest) newest = date;
        newestDates.set(pricedata, newest);
    }
    return newestDates.get(pricedata);
}

// The Ariz Gateway fetches token price data and is the single authority on which
// tokens have no price at all (scam tokens, ARIZ credits). It exposes that set
// (and re-checks it over time), so the client never prompts to fetch prices that
// will never exist - and nothing has to be maintained per user. Cached once per
// session; reset with __resetNoPriceTokens (tests).
let noPriceTokensPromise;

async function getNoPriceTokens() {
    if (!noPriceTokensPromise) {
        noPriceTokensPromise = fetchFromArizGateway('/api/prices/nopricetokens', { timeoutMillis: PRICE_TIMEOUT_MILLIS, interactive: false })
            .then(list => new Set((Array.isArray(list) ? list : []).map(t => t.toLowerCase())))
            .catch(() => new Set());
    }
    return noPriceTokensPromise;
}

export function __resetNoPriceTokens() {
    noPriceTokensPromise = undefined;
}

// Tokens the gateway prices by their own contract rather than by ticker — a
// liquid-staking token is worth what its contract says it redeems for. A
// ticker is not a key: lst-pool.near calls itself stNEAR, exactly like Meta
// Pool's token, and priced by that name 982 tokens bought at 1.02 NEAR each
// read as worth 1.49. For these the price store and the gateway are addressed
// by contract id, whatever bucket the token sits in.
let rateTokensPromise;
const RATE_TOKENS_STORAGE_KEY = 'ariz_rate_tokens';

function rememberedRateTokens() {
    try {
        return new Set(JSON.parse(localStorage.getItem(RATE_TOKENS_STORAGE_KEY) || '[]').map(t => String(t).toLowerCase()));
    } catch {
        return new Set();
    }
}

// A report asks once per day of the year. When the gateway itself fails, that
// is one failing request, or one timeout, per row, so it gets a pause first. A
// missing signature costs no request and may be given any moment: no pause.
const RATE_TOKENS_RETRY_MILLIS = 60000;
let rateTokensRetryAt = 0;

async function getRateTokens() {
    if (rateTokensPromise) return rateTokensPromise;
    if (Date.now() < rateTokensRetryAt) return rememberedRateTokens();
    // Never a wallet prompt from here — a price lookup must not be the thing
    // that pops the signer, which is why history fetches are non-interactive
    // too. But a failure is not kept: the next lookup asks again, and meanwhile
    // the last listing this browser saw stands in, so a page opened with a
    // stale session is not priced by ticker for the rest of it. That is
    // exactly how 294.79 lst-pool tokens came to be valued at Meta Pool's
    // price once.
    rateTokensPromise = fetchFromArizGateway('/api/prices/ratetokens', { timeoutMillis: PRICE_TIMEOUT_MILLIS, interactive: false })
        .then(list => {
            const set = new Set((Array.isArray(list) ? list : []).map(t => String(t).toLowerCase()));
            try { localStorage.setItem(RATE_TOKENS_STORAGE_KEY, JSON.stringify([...set])); } catch { /* storage unavailable */ }
            return set;
        })
        .catch((e) => {
            rateTokensPromise = undefined;
            if (e?.name !== 'SignatureRequiredError') rateTokensRetryAt = Date.now() + RATE_TOKENS_RETRY_MILLIS;
            return rememberedRateTokens();
        });
    return rateTokensPromise;
}

export function __setRateTokensForTests(list) {
    rateTokensRetryAt = 0;
    rateTokensPromise = list ? Promise.resolve(new Set(list.map(t => String(t).toLowerCase()))) : undefined;
}

/** The contract behind a token id in any bucket: native, intents or confidential. */
export function bareContract(token) {
    return String(token)
        .replace(/^confidential:/, '')
        .replace(/^nep245:intents\.near:/, '')
        .replace(/^nep141:/, '')
        .toLowerCase();
}

/**
 * The key a token's price is stored and fetched under when it is priced by
 * its contract; null when it is priced by ticker like everything else.
 */
export async function priceKeyFor(token) {
    if (!token) return null;
    const bare = bareContract(token);
    return (await getRateTokens()).has(bare) ? bare : null;
}

/**
 * Whether a token is named by its contract rather than by its symbol:
 * - a nep141:/nep245: prefix (intents asset ids)
 * - a .near/.testnet suffix (named accounts)
 * - 64 hex characters (implicit accounts, like native USDC)
 * in the confidential ledger or outside it. The confidential: prefix comes off
 * first: native USDC has no .near suffix to be recognised by, so with the
 * prefix on it was looked up under its raw id and valued at 0.
 */
function isContractId(token) {
    const id = stripConfidentialPrefix(token);
    return /^nep(141|245):/.test(id) || /\.(near|testnet)$/.test(id) || /^[a-f0-9]{64}$/.test(id);
}

/**
 * What a token's price history is stored and fetched under: its contract when
 * the gateway prices it by that, otherwise its symbol.
 */
async function priceTokenFor(token) {
    return await priceKeyFor(token) ?? (isContractId(token) ? await resolveSymbol(token) : token);
}

// Map token symbols to CoinGecko IDs (Ariz Gateway uses CoinGecko API)
const symbolToCoinGeckoId = {
    'NEAR': 'near',
    'BTC': 'bitcoin',
    'ETH': 'ethereum',
    'SOL': 'solana',
    'AVAX': 'avalanche-2',
    'XRP': 'ripple',
    'USDC': 'usd-coin',
    'USDT': 'tether',
    'DAI': 'dai',
    'WETH': 'weth',
    'WBTC': 'wrapped-bitcoin',
    'STNEAR': 'staked-near',
    'NPRO': 'npro',
    'LONK': 'lonk-on-near',
    'SHITZU': 'shitzu',
};

export async function getCurrencyList() {
    let currencyList = await getStoredCurrencyList();
    if (currencyList.length === 0) {
        const current_prices = await fetchFromArizGateway('/api/prices/currencylist');
        currencyList = Object.keys(current_prices);
        await setCurrencyList(currencyList);
    }
    return currencyList;
}

/**
 * Why price lookups stopped, if they did.
 *
 * A report asks for one token's history at a time, and the combined view has
 * forty-six of them. Whatever stops the first will stop the other forty-five,
 * so the first one closes the door for the session rather than repeating the
 * wait. Everything downstream already copes with a token having no price — it
 * reports what it could not value instead of guessing.
 *
 * Two things stop it, and they are not the same. The gateway can fail to
 * answer. Or the bearer token can have expired, in which case asking again
 * would put a wallet dialog on screen for work the user did not request. The
 * second is what actually happened on a real store, while the page showed
 * "Reading NEAR (1 of 46)" and looked merely slow.
 */
let priceServiceDown = null;

/**
 * Shorter than the general gateway timeout: price lookups happen once per token
 * and every caller can carry on without one, so waiting long buys nothing.
 */
const PRICE_TIMEOUT_MILLIS = 12000;

export function priceServiceStatus() {
    return priceServiceDown;
}

/** Try the gateway again — after a sync, or when the user asks for a refresh. */
export function resetPriceService() {
    rateTokensPromise = undefined;
    rateTokensRetryAt = 0;
    priceServiceDown = null;
}

export class PriceServiceNotAnsweringError extends Error {
    constructor(cause) {
        super(`Price service is not answering: ${cause?.message ?? cause}`);
        this.name = 'PriceServiceNotAnsweringError';
        this.cause = cause;
    }
}

export async function fetchHistoricalPricesFromArizGateway({ baseToken = "NEAR", currency, todate = new Date().toJSON(), showProgress = true }) {
    // A door closed because nobody had signed should open again the moment
    // somebody has. Without this the user signs in, re-runs the report, and gets
    // the same refusal until they reload the page — the latch outliving the
    // reason for it.
    if (priceServiceDown?.kind === 'needs-signature' && hasFreshToken()) {
        priceServiceDown = null;
    }
    if (priceServiceDown) {
        throw priceServiceDown.kind === 'needs-signature'
            ? new SignatureRequiredError(baseToken)
            : new PriceServiceNotAnsweringError(priceServiceDown.reason);
    }
    // Convert symbol to CoinGecko ID (e.g., "BTC" -> "bitcoin")
    const coinGeckoId = symbolToCoinGeckoId[baseToken.toUpperCase()] || baseToken.toLowerCase();
    let pricesMap;
    try {
        pricesMap = await fetchFromArizGateway(
            `/api/prices/history?basetoken=${encodeURIComponent(coinGeckoId)}&currency=${encodeURIComponent(currency)}&todate=${encodeURIComponent(todate)}`,
            { timeoutMillis: PRICE_TIMEOUT_MILLIS, interactive: false, showProgress });
    } catch (e) {
        // Neither of these is "this token has no price", and saying so is the
        // difference between a report that explains itself and one that quietly
        // leaves a token out.
        if (e?.name === 'SignatureRequiredError') {
            priceServiceDown = { kind: 'needs-signature', reason: e.message, token: baseToken };
            throw e;
        }
        if (/did not answer/.test(e?.message ?? '')) {
            priceServiceDown = { kind: 'no-answer', reason: e.message, token: baseToken };
            throw new PriceServiceNotAnsweringError(e);
        }
        throw e;
    }

    // Merge, never replace. This is triggered whenever a single date is missing
    // — a newly acquired token, a gap — and the gateway answers with whatever
    // its own cache happens to hold for that token, which can be far less than
    // what is already stored here. Overwriting cost one real store 4 252 days of
    // BTC history (2014-07-18 onwards), replaced by 19 days, the first time a
    // 2026 BTC transaction asked for a date the local file did not have.
    //
    // Existing entries win: they were written by this same endpoint earlier, and
    // keeping them makes the merge idempotent and order-independent.
    // Straight from storage, not from the session cache: this merge is what keeps
    // an existing history from being replaced by a shorter one, and it must not
    // depend on the cache having seen every writer.
    const existing = await readHistoricalPriceData(baseToken, currency);
    const merged = { ...pricesMap, ...existing };
    await setHistoricalPriceData(baseToken, currency, merged);
    priceHistoryCache.delete(priceHistoryCacheKey(baseToken, currency));
}

/**
 * Bring every stored price history up to date from the gateway — the price
 * half of "load from server". A report only fetches for a date newer than any
 * it holds; a hole further back is filled here, where the user asked for the
 * server, rather than re-downloaded on every visit to the report.
 *
 * A token the gateway knows has no price is passed over. A signature or a
 * gateway that stopped answering ends the run, since every token after it
 * would stop the same way; any other failure is one token's and is reported.
 *
 * @param {(done: number, total: number, token: string, currency: string) => void} [onProgress]
 * @param {{histories?: {token: string, currency: string}[]}} [options] which ones; all stored by default
 * @returns {Promise<{updated: number, failed: {token: string, currency: string, error: string}[]}>}
 */
export async function refreshStoredPriceHistories(onProgress = () => {}, { histories } = {}) {
    histories ??= await listStoredPriceHistories();
    const noPrice = await getNoPriceTokens();
    const failed = [];
    let updated = 0;
    for (const [i, { token, currency }] of histories.entries()) {
        onProgress(i, histories.length, token, currency);
        const coinGeckoId = symbolToCoinGeckoId[token.toUpperCase()] || token.toLowerCase();
        if (noPrice.has(coinGeckoId)) continue;
        try {
            // Stored lowercase; asked for the way every other caller asks. The
            // progress bar is the caller's, saying which token and currency.
            await fetchHistoricalPricesFromArizGateway({ baseToken: token, currency: currency.toUpperCase(), showProgress: false });
            updated++;
        } catch (e) {
            if (e?.name === 'SignatureRequiredError' || e?.name === 'PriceServiceNotAnsweringError') throw e;
            failed.push({ token, currency, error: e?.message ?? String(e) });
        }
    }
    onProgress(histories.length, histories.length);
    return { updated, failed };
}

// Real market symbols are short and contain no whitespace, slashes or URL
// punctuation. Scam tokens sometimes embed a whole URL or sentence in their
// symbol (e.g. "Claim Near Airdrop at https://..."), which has no price and can
// even make the gateway return 502 for the whole batch. Skip those up front.
function isLikelyValidSymbol(symbol) {
    return !!symbol && symbol.length <= 15 && !/[\s/:?#&]/.test(symbol);
}

/**
 * Fetch current (live spot) prices for multiple token symbols in one currency.
 * Uses the gateway /api/prices/current endpoint (proxies CoinGecko simple/price).
 * Resilient: invalid/junk symbols are skipped, and if a batch request fails
 * (e.g. gateway 502 on a bad token) it falls back to per-token requests so one
 * token can never zero out the rest.
 * @param {string[]} tokens - token symbols (e.g. ['NEAR', 'BTC'])
 * @param {string} currency - target currency (e.g. 'nok')
 * @returns {Promise<Object<string, number|null>>} map of symbol -> price (null if unavailable)
 */
export async function getCurrentPrices(tokens, currency) {
    return (await getCurrentQuotes(tokens, currency)).prices;
}

/**
 * getCurrentPrices, plus when each price was set: `updatedAt[token]` is
 * CoinGecko's last update in epoch millis, or null when the gateway did not
 * say (one deployed before it passed the time along).
 * @returns {Promise<{prices: Object<string, number|null>, updatedAt: Object<string, number|null>}>}
 */
export async function getCurrentQuotes(tokens, currency) {
    const result = {};
    const updatedAt = {};
    const vs = currency.toLowerCase();
    const rateTokens = await getRateTokens();
    const uniqueTokens = [...new Set(tokens.filter(t => t && (isLikelyValidSymbol(t) || rateTokens.has(String(t).toLowerCase()))))];
    if (uniqueTokens.length === 0) {
        return { prices: result, updatedAt };
    }

    // One batch request for everything. Retry to ride out gateway cold starts
    // (fly.dev 502s on the first request after a restart/idle; those error
    // responses also lack CORS headers, surfacing as "CORS"/"Failed to fetch" in
    // the browser). Invalid scam symbols are already filtered out, so a batch
    // failure means the gateway itself is unavailable - retrying the whole batch
    // is the right move, not hammering it once per token.
    //
    // If retries are exhausted we let the error propagate: the caller must be able
    // to tell "the price service is unreachable" (transient, everything affected -
    // show a banner, keep cached cost basis) apart from "this token genuinely has
    // no price" (a per-token null below, e.g. scam tokens / ARIZ). Swallowing the
    // error here would collapse both into an indistinguishable "no price".
    let data;
    try {
        data = await retry(() => fetchFromArizGateway(
            `/api/prices/current?tokens=${encodeURIComponent(uniqueTokens.join(','))}&vs=${encodeURIComponent(vs)}`
        ), 4, 2000);
    } catch (e) {
        throw new PriceServiceUnavailableError(uniqueTokens, e);
    }
    for (const token of uniqueTokens) {
        // The gateway keys the response by the exact token string we passed in. A
        // null here means the gateway is reachable but has no price for this token.
        result[token] = data?.[token]?.[vs] ?? null;
        const seconds = data?.[token]?.last_updated_at;
        updatedAt[token] = typeof seconds === 'number' ? seconds * 1000 : null;
    }
    return { prices: result, updatedAt };
}

/**
 * Fetch the current (live spot) price for a single token symbol.
 * @param {string} token - token symbol (e.g. 'NEAR')
 * @param {string} currency - target currency (e.g. 'nok')
 * @returns {Promise<number|null>} price, or null if unavailable
 */
export async function getCurrentPrice(token, currency) {
    const prices = await getCurrentPrices([token], currency);
    return prices[token] ?? null;
}

export async function getEODPrice(currency, datestring, token = defaultToken) {
    if (token === "") {
        token = defaultToken;
    }

    token = await priceTokenFor(token);

    // USD-pegged stablecoins are ~1 USD. When the target currency is USD we can
    // short-circuit to 1. For other currencies, do NOT collapse to "USD": keep the
    // token symbol (USDC, USDT, USDC.e, ...) so the gateway prices it via its
    // CoinGecko id (usd-coin / tether) and applies the forex rate. Collapsing to
    // "USD" made the gateway look up a non-existent "usd" token and return 0, which
    // left stablecoin holdings with no historical cost basis in non-USD currencies.
    if (token.indexOf('USD') === 0 || token === 'USN') {
        if (currency.toUpperCase() === 'USD') {
            return 1;
        }
    }
    let pricedata = await getHistoricalPriceData(token, currency);
    const skipFetchingPricesKey = `${token}-${currency}`;
    if (pricedata[datestring] === undefined && !skipFetchingPrices[skipFetchingPricesKey]) {
        const coinGeckoId = symbolToCoinGeckoId[token.toUpperCase()] || token.toLowerCase();
        if ((await getNoPriceTokens()).has(coinGeckoId)) {
            // The gateway already knows this token has no price (scam tokens, ARIZ
            // credits). Skip it - the price simply isn't available.
            skipFetchingPrices[skipFetchingPricesKey] = true;
        } else if (newestDate(pricedata) !== null && datestring < newestDate(pricedata)) {
            // A hole the gateway already answered past. Not latched: a later
            // date may still be one it has collected since.
        } else {
            // Load the whole price history from the gateway automatically (no
            // prompt): either it loads, or the price is not available.
            try {
                await fetchHistoricalPricesFromArizGateway({ baseToken: token, currency });
                pricedata = await getHistoricalPriceData(token, currency);
            } catch (e) {
                console.error(`Failed to fetch prices for ${token}/${currency} from Ariz Gateway`, e);
            }
            // A single fetch returns the whole price history. If the date is
            // still missing, re-fetching per date would only repeat the same
            // whole-history request, so stop fetching for this token/currency.
            // (An empty result also means the gateway now knows it has no price,
            // so it joins the no-price set for everyone on the next session.)
            if (pricedata[datestring] === undefined) {
                skipFetchingPrices[skipFetchingPricesKey] = true;
            }
        }
    }
    const price = pricedata[datestring];
    return price ?? 0;
}

/**
 * Whether the gateway knows this token has no price anywhere — the scam
 * airdrops and credits in its no-price set. Resolved the way a price lookup
 * resolves it. False when the set could not be fetched: not knowing is not
 * the same answer.
 */
export async function isKnownNoPriceToken(token) {
    if (!token) return false;
    if (await priceKeyFor(token)) return false;
    const symbol = isContractId(token) ? await resolveSymbol(token) : token;
    if (!symbol) return false;
    const coinGeckoId = symbolToCoinGeckoId[symbol.toUpperCase()] || symbol.toLowerCase();
    return (await getNoPriceTokens()).has(coinGeckoId);
}

/**
 * Whole EOD price history for a token in a currency, as a map { 'yyyy-MM-dd': price }.
 * Mirrors getEODPrice's symbol resolution and stablecoin handling, but returns the
 * full series in one call so callers that need many dates (e.g. the value-over-time
 * chart) don't do one storage read per date. Triggers a single gateway fetch if the
 * history isn't cached yet.
 *
 * For USD-pegged stablecoins valued in USD (which getEODPrice short-circuits to 1)
 * the map has no dates; a sentinel { __constant: 1 } is returned instead so the
 * caller can treat every date as 1.
 *
 * @param {string} currency - target currency (e.g. 'nok')
 * @param {string} token - token symbol or contract id ('' / 'NEAR' for native NEAR)
 * @returns {Promise<Object<string, number> & {__constant?: number}>}
 */
export async function getEODPriceMap(currency, token = defaultToken) {
    if (token === "") {
        token = defaultToken;
    }

    token = await priceTokenFor(token);

    // USD-pegged stablecoins are ~1 USD - match getEODPrice's USD short-circuit.
    if ((token.indexOf('USD') === 0 || token === 'USN') && currency.toUpperCase() === 'USD') {
        return { __constant: 1 };
    }

    let pricedata = await getHistoricalPriceData(token, currency);
    if (!pricedata || Object.keys(pricedata).length === 0) {
        const coinGeckoId = symbolToCoinGeckoId[token.toUpperCase()] || token.toLowerCase();
        if (!(await getNoPriceTokens()).has(coinGeckoId)) {
            try {
                await fetchHistoricalPricesFromArizGateway({ baseToken: token, currency });
                pricedata = await getHistoricalPriceData(token, currency);
            } catch (e) {
                // "The service could not be reached" and "this token has no
                // market" are different answers, and collapsing them into an
                // empty map turns the first into the second. A real token whose
                // history is not synced yet then reads as a scam airdrop and its
                // movements are dropped without a word — the outcome every
                // refusal in this codebase exists to avoid.
                //
                // The callers that want to say what the page is waiting for need
                // these to arrive as errors. One of them was written against a
                // mock that threw, and passed while this swallowed the throw.
                if (e?.name === 'SignatureRequiredError'
                    || e?.name === 'PriceServiceNotAnsweringError') {
                    throw e;
                }
                console.error(`Failed to fetch price history for ${token}/${currency} from Ariz Gateway`, e);
            }
        }
    }
    return pricedata || {};
}

export async function getCustomSellPrice(currency, datestring, token) {
    if (token && token !== 'near') {
        return await getEODPrice(currency, datestring, token);
    }
    const customExchangeRates = await getCustomExchangeRates();
    return customExchangeRates[currency]?.[datestring]?.sell ?? await getEODPrice(currency, datestring);
}

export async function getCustomBuyPrice(currency, datestring, token) {
    if (token && token !== 'near') {
        return await getEODPrice(currency, datestring, token);
    }
    const customExchangeRates = await getCustomExchangeRates();
    return customExchangeRates[currency]?.[datestring]?.buy ?? await getEODPrice(currency, datestring);
}

export async function setCustomExchangeRateSell(currency, datestring, quantity, totalAmount) {
    const price = totalAmount / (quantity / 1e+24);

    const customExchangeRates = await getCustomExchangeRates();
    if (!customExchangeRates[currency]) {
        customExchangeRates[currency] = {};
    }
    customExchangeRates[currency][datestring] = { sell: price };
    await setCustomExchangeRates(customExchangeRates);
}

export async function setCustomExchangeRateBuy(currency, datestring, quantity, totalAmount) {
    const price = totalAmount / (quantity / 1e+24);

    const customExchangeRates = await getCustomExchangeRates();
    if (!customExchangeRates[currency]) {
        customExchangeRates[currency] = {};
    }
    customExchangeRates[currency][datestring] = { buy: price };
    await setCustomExchangeRates(customExchangeRates);
}

// Token names are written by whoever minted the token, and anyone can send one
// to any account. Escaping (escape-html.js) keeps a name from becoming markup;
// this is about what the name says: whether it advertises a web address, and
// how to show one so that nothing makes a link of it.

/** The longest name shown; a ticker is a few characters, bait is a sentence. */
export const MAX_TOKEN_NAME_CHARS = 40;

// Not visible, or changing how what follows reads: control characters, zero
// width characters, bidirectional overrides, blank fillers.
const INVISIBLE = /[\p{Cc}\p{Cf}\u115F\u1160\u3164\uFFA0\u2028\u2029]/gu;
const STACKED_MARKS = /(\p{M}{2})\p{M}+/gu;

// Endings that say "web address". A list rather than "anything after a dot":
// bridged tickers have dots too (USDC.e, BTC.b, USDC.axl), and .near is an
// account, not a site.
const WEB_ENDINGS = [
    'com', 'org', 'net', 'info', 'biz', 'io', 'co', 'me', 'cc', 'gg', 'gl', 'gd', 'ly', 'to', 'tv', 'ru', 'cn', 'in',
    'us', 'uk', 'eu', 'de', 'fr', 'nl', 'pw', 'ws', 'su', 'la', 'sh', 'ai', 'im', 'cfd', 'sbs', 'icu', 'bond', 'app',
    'dev', 'xyz', 'top', 'site', 'online', 'store', 'shop', 'club', 'live', 'life', 'link', 'click', 'page', 'pages',
    'website', 'web', 'space', 'tech', 'fun', 'win', 'vip', 'pro', 'one', 'world', 'today', 'network', 'finance',
    'financial', 'exchange', 'trade', 'trading', 'market', 'markets', 'money', 'cash', 'fund', 'capital', 'claims',
    'claim', 'gift', 'gifts', 'promo', 'events', 'event', 'lol', 'digital', 'cloud', 'support', 'help', 'run',
    'rocks', 'zone', 'foundation', 'community', 'group', 'social', 'media', 'news', 'art', 'games', 'game', 'bet',
    'casino', 'quest', 'monster', 'buzz', 'rest', 'cyou', 'mom', 'lat', 'autos', 'skin', 'beauty', 'homes',
].join('|');

const LABEL = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?';
const WEB_ADDRESS = new RegExp([
    // Said outright.
    '\\b[a-z][a-z0-9+.-]*:\\/\\/\\S+',
    '\\bwww\\.\\S+',
    // example.com, but not example.com.near.
    `(?:${LABEL}\\.)+(?:${WEB_ENDINGS})(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])(?:[/?#:]\\S*)?`,
    // example.anything/path
    `(?:${LABEL}\\.)+\\p{L}{2,}\\/\\S*`,
].join('|'), 'giu');

// Read no further than this: a name can be any length, and matching is not free.
const MAX_READ = 300;
const withoutInvisible = (name) => String(name ?? '').slice(0, MAX_READ).replace(INVISIBLE, '');

/** Whether a token's name carries a web address: what airdropped scams are for. */
export function hasWebAddress(name) {
    // Full-width letters and dots, and the usual ways of writing around a filter.
    const text = withoutInvisible(name).normalize('NFKC')
        .replace(/[。․‧]/g, '.')
        .replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*/gi, '.')
        .replace(/hxxp/gi, 'http');
    WEB_ADDRESS.lastIndex = 0;
    return WEB_ADDRESS.test(text);
}

/**
 * A token's name for showing: one short line, no invisible characters, and a
 * web address written so that neither a PDF viewer nor a chat makes it a link
 * (near-lottery[.]org). Still text, not markup: escape it where it becomes HTML.
 * Doing it twice changes nothing.
 */
export function safeTokenName(name) {
    const text = withoutInvisible(String(name ?? '').replace(/\s+/g, ' ')).trim()
        .replace(STACKED_MARKS, '$1')
        .replace(WEB_ADDRESS, (address) => address
            .replace(/^http/i, 'hxxp')
            .replace(/:\/\//g, '[:]//')
            .replace(/\.(?=[^.\s\]])/g, '[.]'));
    const chars = Array.from(text);
    return chars.length > MAX_TOKEN_NAME_CHARS ? `${chars.slice(0, MAX_TOKEN_NAME_CHARS - 1).join('')}…` : text;
}

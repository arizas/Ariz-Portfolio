// The one currency the whole app values things in. Chosen by the owner once,
// kept in the synced repository, and never assumed: a report in a currency
// nobody asked for looks exactly like a right one.
import { getCurrencyList } from '../pricedata/pricedata.js';
import { getHomeCurrency, setHomeCurrency } from '../storage/domainobjectstore.js';
import { browserLocale } from '../util/locale.js';
import { escapeHtml } from '../util/escape-html.js';

// What the price service also quotes in: coins, their units, metals and the
// IMF's drawing rights. Listed after the money people get their salary in.
const NOT_FIAT = new Set([
    'bch', 'bits', 'bnb', 'btc', 'dot', 'eos', 'eth', 'link', 'ltc', 'sats',
    'xag', 'xau', 'xdr', 'xlm', 'xrp', 'yfi',
]);

const EURO_REGIONS = ['AT', 'BE', 'BG', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK'];
// Intl does not say which currency a region uses.
const REGION_CURRENCY = {
    ...Object.fromEntries(EURO_REGIONS.map((region) => [region, 'eur'])),
    AE: 'aed', AR: 'ars', AU: 'aud', BD: 'bdt', BH: 'bhd', BM: 'bmd', BR: 'brl', CA: 'cad', CH: 'chf', CL: 'clp',
    CN: 'cny', CZ: 'czk', DK: 'dkk', GB: 'gbp', GE: 'gel', HK: 'hkd', HU: 'huf', ID: 'idr', IL: 'ils', IN: 'inr',
    JP: 'jpy', KR: 'krw', KW: 'kwd', LI: 'chf', LK: 'lkr', MM: 'mmk', MX: 'mxn', MY: 'myr', NG: 'ngn', NO: 'nok',
    NZ: 'nzd', PH: 'php', PK: 'pkr', PL: 'pln', RU: 'rub', SA: 'sar', SE: 'sek', SG: 'sgd', TH: 'thb', TR: 'try',
    TW: 'twd', UA: 'uah', US: 'usd', VN: 'vnd', ZA: 'zar',
};

/** The currencies in two alphabetical groups: { fiat, other }. */
export function groupCurrencies(currencies) {
    const sorted = [...currencies].sort();
    return {
        fiat: sorted.filter((currency) => !NOT_FIAT.has(currency)),
        other: sorted.filter((currency) => NOT_FIAT.has(currency)),
    };
}

/** What a browser in this locale most likely counts in, for the owner to confirm. */
export function suggestCurrency(currencies, locale = browserLocale()) {
    let region;
    try {
        region = new Intl.Locale(locale).maximize().region;
    } catch { /* a browser that cannot name its locale gets the fallback */ }
    return [REGION_CURRENCY[region], 'usd', ...groupCurrencies(currencies).fiat]
        .find((currency) => currencies.includes(currency));
}

function currencyLabel(currency) {
    const code = currency.toUpperCase();
    try {
        const name = new Intl.DisplayNames('en', { type: 'currency' }).of(code);
        return name === code ? code : `${code} – ${name}`;
    } catch { // SATS and the like are not codes Intl accepts
        return code;
    }
}

/**
 * The choice itself: a list and a button, used by the settings page and by a
 * page that needs a home currency before there is one. Fires
 * `home-currency-saved` with the currency as detail.
 */
customElements.define('home-currency-form',
    class extends HTMLElement {
        connectedCallback() {
            this.readyPromise ??= this.load();
        }

        async load() {
            this.innerHTML = /*html*/ `
                <label for="homecurrencyselect" class="form-label">Home currency</label>
                <div class="d-flex flex-wrap gap-2">
                    <select id="homecurrencyselect" class="form-select" style="width: 20rem; max-width: 100%" disabled></select>
                    <button id="savehomecurrency" type="button" class="btn btn-primary" disabled>Save</button>
                </div>
                <div id="homecurrencystatus" class="small text-muted mt-2" role="status">Loading currencies…</div>`;
            const select = this.querySelector('select');
            const button = this.querySelector('button');
            const status = this.querySelector('#homecurrencystatus');
            let saved;
            let currencies;
            try {
                saved = await getHomeCurrency();
                currencies = await getCurrencyList();
            } catch (e) {
                console.error(e);
                status.textContent = `Could not load the currencies: ${e.message ?? e}`;
                return;
            }
            if (saved && !currencies.includes(saved)) currencies = [...currencies, saved];
            const { fiat, other } = groupCurrencies(currencies);
            select.innerHTML = [['Currencies', fiat], ['Crypto, metals and other', other]]
                .filter(([, group]) => group.length)
                .map(([label, group]) => `<optgroup label="${label}">${group.map((currency) =>
                    `<option value="${escapeHtml(currency)}">${escapeHtml(currencyLabel(currency))}</option>`).join('')}</optgroup>`)
                .join('');
            select.value = saved ?? suggestCurrency(currencies) ?? '';
            select.disabled = false;
            const refreshButton = () => { button.disabled = !select.value || select.value === saved; };
            refreshButton();
            status.textContent = saved || !select.value ? '' : 'Suggested from your browser\'s language. Nothing is saved until you confirm.';

            select.addEventListener('change', () => {
                status.textContent = '';
                refreshButton();
            });
            button.addEventListener('click', async () => {
                const currency = select.value;
                button.disabled = true;
                try {
                    await setHomeCurrency(currency);
                    saved = currency;
                    status.textContent = `Your home currency is now ${currency.toUpperCase()}.`;
                    this.dispatchEvent(new CustomEvent('home-currency-saved', { detail: currency }));
                } catch (e) {
                    console.error(e);
                    status.textContent = `Could not save: ${e.message ?? e}`;
                }
                refreshButton();
            });
        }
    }
);

/** The home currency, asking for it in `container` the first time. Resolves once there is one. */
export async function requireHomeCurrency(container) {
    const currency = await getHomeCurrency();
    if (currency) return currency;
    return new Promise((resolve) => {
        const card = document.createElement('div');
        card.className = 'card card-body mb-3';
        card.innerHTML = /*html*/ `
            <h5>Choose your home currency</h5>
            <p class="text-muted small">Values on every page are shown in it. You can change it later under Settings → Home currency.</p>`;
        const form = document.createElement('home-currency-form');
        form.addEventListener('home-currency-saved', ({ detail }) => {
            container.replaceChildren();
            resolve(detail);
        }, { once: true });
        card.append(form);
        container.replaceChildren(card);
    });
}

/** Make a page's link to this setting navigate within the app. */
export function wireHomeCurrencyLink(link) {
    link.addEventListener('click', (evt) => {
        if (!window.goToPage) return;
        evt.preventDefault();
        window.goToPage('home-currency');
    });
}

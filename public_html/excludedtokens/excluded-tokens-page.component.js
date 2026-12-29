import html from './excluded-tokens-page.component.html.js';
import { excludeToken, includeToken, listTokensWithBalances } from '../yearreport/token-exclusions.js';
import { safeTokenName } from '../util/token-name.js';
import { modalAlert, modalYesNo } from '../ui/modal.js';

const REASONS = {
    'you': 'Excluded by you',
    'no-price': 'Excluded automatically: the price service knows it has no price',
    'web-address': 'Excluded automatically: web address in its name',
};

/** Raw units as a decimal number, exact, without trailing zeros. */
export function formatBalance(balance, decimals) {
    if (balance === null || balance === undefined) return '–';
    const digits = (balance < 0n ? -balance : balance).toString().padStart(decimals + 1, '0');
    const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+$)/g, '\u202f');
    const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
    return `${balance < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** The one page that shows excluded tokens, and where any token is excluded. */
customElements.define('excluded-tokens-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.readyPromise = this.loadHTML();
        }

        async loadHTML() {
            this.shadowRoot.innerHTML = html;
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));
            const loading = this.shadowRoot.querySelector('#loading');
            try {
                await this.refresh();
                loading.hidden = true;
            } catch (e) {
                console.error(e);
                loading.textContent = `Could not read the tokens: ${e.message ?? e}`;
            }
            return this.shadowRoot;
        }

        async refresh() {
            const tokens = (await listTokensWithBalances())
                .sort((a, b) => a.name.localeCompare(b.name) || a.contractId.localeCompare(b.contractId));
            const excluded = tokens.filter(token => token.excluded);
            const others = tokens.filter(token => !token.excluded);
            this.fill('#excludedlist', excluded, 'No tokens are excluded.');
            this.fill('#otherlist', others, 'No other tokens.');
            this.shadowRoot.querySelector('#excludedcount').textContent = excluded.length;
            this.shadowRoot.querySelector('#othercount').textContent = others.length;
            this.shadowRoot.querySelector('#lists').hidden = false;
        }

        // Every value as text, never markup: these names are the ones most
        // likely to try something.
        fill(selector, tokens, whenEmpty) {
            const list = this.shadowRoot.querySelector(selector);
            const template = this.shadowRoot.querySelector('#tokenrowtemplate');
            list.replaceChildren(...tokens.map((token) => {
                const row = template.content.cloneNode(true).firstElementChild;
                row.dataset.contractId = token.contractId;
                row.querySelector('.token-name').textContent = token.name;
                row.querySelector('.token-contract').textContent = token.contractId;
                row.querySelector('.token-balance').textContent = `Balance: ${formatBalance(token.balance, token.decimals)}`;
                row.querySelector('.token-note').textContent = [
                    token.excluded ? REASONS[token.reason] ?? `Excluded: ${safeTokenName(token.reason)}` : '',
                    token.hasOutgoing ? 'You have sent or swapped this token, so excluding it changes your profit and loss.' : '',
                ].filter(Boolean).join('. ');
                const button = row.querySelector('button');
                button.textContent = token.excluded ? 'Include again' : 'Exclude';
                button.addEventListener('click', () => this.change(token, button));
                return row;
            }));
            if (!tokens.length) list.textContent = whenEmpty;
        }

        async change(token, button) {
            if (!token.excluded && token.hasOutgoing && !(await modalYesNo(`Exclude ${token.name}?`,
                'You have sent or swapped this token. Without it, its profit and loss are left out of the '
                + 'year report, and what you swapped it for or from counts as added or taken out.'))) return;
            button.disabled = true;
            try {
                if (token.excluded) await includeToken(token.contractId, token.symbol);
                else await excludeToken(token);
                await this.refresh();
            } catch (e) {
                button.disabled = false;
                await modalAlert('Could not change the list', e.message ?? e);
            }
        }
    }
);

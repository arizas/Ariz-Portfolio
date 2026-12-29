import './home-currency.js';
import html from './home-currency-page.component.html.js';

/** Where the home currency is set. The form does the work. */
customElements.define('home-currency-page',
    class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.shadowRoot.innerHTML = html;
            document.querySelectorAll('link').forEach(lnk => this.shadowRoot.appendChild(lnk.cloneNode()));
        }
    }
);

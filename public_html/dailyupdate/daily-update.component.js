import { syncWithGateway } from '../storage/sync-actions.js';
import { getAccessToken, hasFreshToken, isSignedIn } from '../arizgateway/arizgatewayaccess.js';
import { repoExists } from '../arizgateway/encryptionkey.js';
import { getUpdateTimes } from '../storage/domainobjectstore.js';
import { checkForNews, countSignatures, oldestUpdate, planDailyUpdate, runDailyUpdate } from './daily-update.js';
import { modal, modalAlert } from '../ui/modal.js';
import { redirectProgress } from '../ui/progress-bar.js';
import { escapeHtml } from '../util/escape-html.js';

const ICONS = {
    get: 'bi-arrow-down-circle', transactions: 'bi-cloud-download', confidential: 'bi-shield-lock', save: 'bi-arrow-up-circle',
    done: 'bi-check-circle-fill text-success', skipped: 'bi-dash-circle text-secondary', failed: 'bi-exclamation-triangle-fill text-warning',
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "today 08:12", "yesterday 08:12" or the date, in the reader's own time zone. */
export function describeTime(iso, now = new Date()) {
    if (!iso) return 'Not recorded yet';
    const at = new Date(iso);
    const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
    if (days <= 0) return `Today ${time}`;
    if (days === 1) return `Yesterday ${time}`;
    return `${at.toLocaleDateString()} (${days} days ago)`;
}

/** describeTime, for the middle of a sentence. */
export const describeTimeInText = (iso) => describeTime(iso).replace(/^[TYN]/, (c) => c.toLowerCase());

/** What a finished step has to say. */
export function describeResult(step, state, detail = {}) {
    if (state === 'skipped') {
        return detail.because === 'get' ? "Not saved: the other devices' changes were not fetched" : 'Skipped for now';
    }
    if (detail.error) return detail.error;
    if (step === 'get') return detail.merged ? `Merged ${plural(detail.merged, 'file')} changed on two devices` : 'Up to date';
    if (step === 'save') return 'Saved';
    if (step === 'transactions') {
        const parts = [];
        if (detail.newRecords) parts.push(plural(detail.newRecords, 'new balance change'));
        // "Nothing new" is only known when every account answered.
        else if (!detail.failed?.length) parts.push('Nothing new');
        // One cause usually stops every account: say it once, with who it hit.
        const byError = new Map();
        for (const { account, error } of detail.failed ?? []) byError.set(error, [...byError.get(error) ?? [], account]);
        for (const [error, accounts] of byError) {
            parts.push(`${accounts.length > 3 ? plural(accounts.length, 'account') : accounts.join(', ')}: ${error}`);
        }
        if (detail.pricesError) parts.push(`Prices: ${detail.pricesError}`);
        else if (detail.pricesFailed) parts.push(`${plural(detail.pricesFailed, 'price history', 'price histories')} not updated`);
        return parts.join('. ');
    }
    if (detail.elsewhere) return `Fetched on another device: ${describeTime(detail.elsewhere)}`;
    const found = detail.added ? `${detail.added} new` : detail.updated ? `${detail.updated} updated` : 'Nothing new';
    if (detail.mismatches?.length) {
        const assets = detail.mismatches.map((m) => m.symbol ?? m.assetId).join(', ');
        return `${found}, but the balance of ${assets} does not add up. Fetch again on the Accounts page for details`;
    }
    return `${found}, balances match`;
}

/** Says which account has to sign, before the wallet opens. Resolves false to skip it. */
export function askToSign(account, number, total) {
    return modal(/*html*/`
    <h3>Confidential history: ${number} of ${total}</h3>
    <p>Your wallet will ask you to sign as<br><b>${escapeHtml(account)}</b></p>
    <p><small>It is not a transaction and moves no funds.</small></p>
    <p>
        <button data-result="false">Skip today</button>
        <button data-result="true">Open wallet</button>
    </p>`);
}

/**
 * The card on the front page that does the daily routine with one button.
 * Shows nothing until someone is signed in. On a device with nothing to update
 * yet it offers the way to get there instead: the data from another device, or
 * the Accounts page.
 * Light DOM: it lives in the app's shadow root, whose styles it uses.
 */
customElements.define('daily-update', class extends HTMLElement {
    connectedCallback() {
        this.readyPromise = this.load();
    }

    /** Someone signed in or out: the card comes or goes. Not during an update. */
    async refresh({ signingIn = false } = {}) {
        if (this.running) return;
        this.readyPromise = this.load({ signingIn });
        await this.readyPromise;
    }

    disconnectedCallback() {
        // An update still running carries on; the page the user went to shows
        // its progress in the ordinary bar.
        if (this.running) redirectProgress(null);
    }

    async load({ signingIn = false } = {}) {
        // On any other page than the front page the app replaces this element
        // right after creating it.
        await Promise.resolve();
        if (!this.isConnected) return;
        if (!(await isSignedIn())) {
            this.replaceChildren();
            return;
        }
        try {
            this.plan = await planDailyUpdate();
        } catch (e) {
            // The front page is still the front page without the card.
            console.error('daily update: could not read the store', e);
            return;
        }
        if (this.plan.loaded.length + this.plan.confidential.length === 0) {
            await this.findStart(signingIn);
            return;
        }
        this.render();
        // Not waited for: the card works without the answer.
        this.newsPromise = this.describeNews();
        await this.describeSignatures();
    }

    /** Say on the rows what the gateway has that this device does not. */
    async describeNews(check = checkForNews) {
        const plan = this.plan;
        const news = await check(plan);
        // An update started, or the card was drawn again, while asking.
        if (!news || this.hasRun || this.plan !== plan) return;
        const say = (name, text) => {
            const state = this.steps.get(name)?.state;
            if (state) state.textContent = [text, state.textContent].filter(Boolean).join('. ');
        };
        if (news.otherDevices !== null) say('get', news.otherDevices ? 'New changes' : 'Nothing new');
        if (news.newer.length > 0) say('transactions', `Newer data for ${plural(news.newer.length, 'account')}`);
        else if (news.unknown.length === 0) say('transactions', 'Nothing new');
    }

    /**
     * Signed in, with nothing loaded here yet: the one step that comes next.
     * @param {boolean|null} inStore whether the account has data in the store;
     *   null when that is not known, and then both ways are offered.
     */
    renderStart(inStore = null) {
        const hasAccounts = this.plan.accounts.length > 0;
        // With accounts added here, synchronizing would save them rather than
        // fetch anything: what is missing is their data.
        const offerData = !hasAccounts && inStore !== false;
        const offerAccounts = hasAccounts || inStore !== true;
        this.innerHTML = /*html*/`
        <div class="card shadow-sm mb-4"><div class="card-body">
            <h4 class="mb-1" id="updatetitle"></h4>
            <p class="text-muted" id="updatesubtitle"></p>
            <div class="d-flex flex-wrap gap-2">
                <button class="btn btn-success" id="getdatabutton">Get my data</button>
                <button class="btn" id="accountsbutton"></button>
            </div>
            <div class="mt-3 d-flex align-items-center gap-2" role="status">
                <span class="spinner-border spinner-border-sm text-primary flex-shrink-0" id="startspinner" hidden></span>
                <span class="text-break" id="startmessage"></span>
            </div>
        </div></div>`;
        const getData = this.querySelector('#getdatabutton');
        const accounts = this.querySelector('#accountsbutton');
        getData.hidden = !offerData;
        accounts.hidden = !offerAccounts;
        accounts.classList.add(offerData ? 'btn-outline-secondary' : 'btn-success');
        accounts.textContent = hasAccounts ? 'Go to Accounts' : 'Add accounts';
        if (hasAccounts) this.setTitle('Your accounts have no data yet', 'Load them from the server on the Accounts page.');
        else if (inStore) this.setTitle('Get your data on this device', 'You have data saved from another device.');
        else if (inStore === false) this.setTitle('Add your accounts to start', 'Choose which NEAR accounts to follow, then load them from the server.');
        else this.setTitle('No data on this device yet', 'Already using Ariz on another device? Get your data from there. If not, add your accounts.');
        getData.addEventListener('click', () => this.getData());
        accounts.addEventListener('click', () => window.goToPage('accounts'));
    }

    /**
     * Ask the gateway whether this account has data, and show what fits. That
     * takes a token: one is signed for only when the user just signed in, never
     * because a page was opened.
     */
    async findStart(signingIn) {
        this.renderStart();
        if (this.plan.accounts.length > 0) return;
        try {
            if (signingIn) await getAccessToken();
            if (!hasFreshToken()) return;
            const inStore = await repoExists();
            if (this.isConnected && !this.running) this.renderStart(inStore);
        } catch (e) {
            // Not known, so both ways stay on offer.
            console.error('daily update: could not ask for stored data', e);
        }
    }

    /** The first synchronize of this device: downloads the encrypted store. */
    async getData(sync = syncWithGateway) {
        if (this.running) return;
        this.running = true;
        const button = this.querySelector('#getdatabutton');
        const message = this.querySelector('#startmessage');
        button.disabled = true;
        button.textContent = 'Getting your data…';
        this.querySelector('#startspinner').hidden = false;
        this.setTitle('Getting your data', 'Keep this tab open');
        const onProgress = (text) => { message.textContent = text; };
        onProgress('Starting…');
        redirectProgress((value, text) => {
            if (value !== null && text) onProgress(text);
        });
        let outcome;
        try {
            outcome = (await sync({ onProgress })).cancelled ? '' : 'There was no data to get for this account. Add your accounts to start.';
        } catch (e) {
            console.error(e);
            outcome = `Could not get your data: ${e?.message ?? e}`;
        } finally {
            redirectProgress(null);
            this.running = false;
        }
        await this.refresh();
        // Still nothing here: say why.
        const left = this.querySelector('#startmessage');
        if (left) left.textContent = outcome;
    }

    render() {
        this.hasRun = false;
        const { loaded, notLoaded, confidential, synced, times } = this.plan;
        this.innerHTML = /*html*/`
        <div class="card shadow-sm mb-4"><div class="card-body">
            <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
                <div class="me-auto"><h4 class="mb-1" id="updatetitle"></h4><div class="text-muted" id="updatesubtitle"></div></div>
                <button class="btn btn-success btn-lg" id="updatebutton">Update</button>
            </div>
            <div id="updatesteps"></div>
            <div class="small text-muted border-top pt-2" id="updatenotes"></div>
        </div></div>`;
        this.steps = new Map();
        const oldest = (what, accounts) => accounts.map((a) => times[a]?.[what] ?? '').sort()[0];
        if (synced) this.addStep('get', 'Changes from your other devices', '');
        if (loaded.length > 0) this.addStep('transactions', `Transactions and prices, ${plural(loaded.length, 'account')}`, describeTime(oldest('transactions', loaded)));
        for (const account of confidential) this.addStep(`confidential:${account}`, `Confidential history of ${account}`, describeTime(times[account]?.confidential));
        if (synced) this.addStep('save', 'Save for your other devices', '');

        const notes = [];
        if (notLoaded.length > 0) notes.push(`Not included: ${notLoaded.join(', ')}. Load from server on the Accounts page first.`);
        if (!synced) notes.push('This device does not synchronize yet. Start it on the Storage page to use your data on other devices.');
        this.querySelector('#updatenotes').textContent = notes.join(' ');
        this.querySelector('#updatenotes').hidden = notes.length === 0;

        const at = oldestUpdate(this.plan);
        this.setTitle(at ? `Last updated: ${describeTimeInText(at)}` : 'Update your data');
        this.querySelector('#updatebutton').addEventListener('click', () => this.update());
    }

    setTitle(title, subtitle = '') {
        this.querySelector('#updatetitle').textContent = title;
        this.querySelector('#updatesubtitle').textContent = subtitle;
    }

    async describeSignatures() {
        const count = await countSignatures(this.plan);
        if (this.running) return;
        this.querySelector('#updatesubtitle').textContent = count ? `An update takes ${plural(count, 'signature')}` : 'An update needs no signature';
    }

    addStep(name, title, status) {
        const row = document.createElement('div');
        row.className = 'd-flex gap-3 border-top py-2';
        row.dataset.step = name;
        const icon = document.createElement('i');
        icon.className = `bi ${ICONS[name.split(':')[0]]} text-muted`;
        const text = document.createElement('div');
        text.className = 'flex-grow-1 d-md-flex justify-content-between gap-4';
        // Account names and errors are text, never markup.
        const label = document.createElement('div');
        label.textContent = title;
        // Keeps its width beside a long error, but a long account name wraps.
        label.className = 'text-break flex-shrink-0';
        label.style.maxWidth = 'min(100%, 30rem)';
        const state = document.createElement('div');
        state.className = 'text-muted text-md-end text-break stepstatus';
        state.textContent = status;
        text.append(label, state);
        row.append(icon, text);
        this.querySelector('#updatesteps').appendChild(row);
        this.steps.set(name, { row, icon, state });
    }

    showStep(name, state, detail) {
        const step = this.steps.get(name);
        step.row.dataset.state = state;
        if (state === 'running') {
            this.currentStep = name;
            step.icon.className = 'spinner-border spinner-border-sm text-primary mt-1 flex-shrink-0';
            step.state.textContent = detail?.text ?? 'Working…';
        } else {
            step.icon.className = `bi ${ICONS[state]}`;
            step.state.textContent = describeResult(name, state, detail);
        }
    }

    /** @returns {Promise<number>} how many steps were done */
    async update() {
        if (this.running) return 0;
        this.running = true;
        this.hasRun = true;
        const button = this.querySelector('#updatebutton');
        button.disabled = true;
        button.textContent = 'Updating…';
        this.setTitle('Updating your data', 'Keep this tab open');
        const states = new Map();
        let signInError = null;
        redirectProgress((value, text) => {
            if (value !== null && text && this.currentStep) this.steps.get(this.currentStep).state.textContent = text;
        });
        try {
            await runDailyUpdate(this.plan, {
                askToSign,
                onStep: (name, state, detail) => {
                    states.set(name, state);
                    this.showStep(name, state, detail);
                },
            });
        } catch (e) {
            console.error(e);
            signInError = e;
        } finally {
            redirectProgress(null);
            this.currentStep = null;
            this.running = false;
        }
        button.disabled = false;
        button.textContent = signInError ? 'Update' : 'Update again';
        const left = [...states.values()].filter((state) => state !== 'done').length;
        if (signInError) this.setTitle('Nothing was updated', 'You were not signed in');
        else if (left === states.size) this.setTitle('Nothing was updated', 'See below for why');
        else if (left) this.setTitle('Updated, except for what is marked below', `${plural(states.size - left, 'step')} of ${states.size} done`);
        else this.setTitle('Updated just now');
        this.plan.times = await getUpdateTimes();
        if (signInError && this.isConnected) await modalAlert('Could not sign in', signInError.message ?? signInError);
        return states.size - left;
    }
});

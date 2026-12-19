import { describeTimeInText } from './daily-update.component.js';
import { isFromEarlierDay, oldestUpdate, planDailyUpdate, updateTimes } from './daily-update.js';
import { isSignedIn } from '../arizgateway/arizgatewayaccess.js';

/** The pages whose figures are only as good as the last update. */
export const REPORT_PAGES = ['portfolio', 'year-report', 'transactions', 'staking'];

const DISMISSED_KEY = 'ariz_update_reminder_dismissed';

/** What to say about the plan's update times, or null when there is nothing to say. */
export function reminderText(plan, now = new Date()) {
    const times = updateTimes(plan);
    if (times.length === 0) return null;
    const old = times.filter((at) => isFromEarlierDay(at, now));
    if (old.length === 0) return null;
    const which = old.length === times.length ? 'These figures' : 'Some of these figures';
    const oldest = oldestUpdate(plan);
    return oldest
        ? `${which} use data from ${describeTimeInText(oldest)}.`
        : `${which} may be old: it is not recorded when the data was last updated.`;
}

/**
 * Above a report whose data is from an earlier day: says so, and offers to
 * update right there. Reads only what this device has, and never opens a
 * wallet by itself. Set aside with Not now, it is quiet for the rest of the day.
 */
customElements.define('update-reminder', class extends HTMLElement {
    connectedCallback() {
        this.readyPromise = this.load();
    }

    /** Someone signed in or out. */
    async refresh(options) {
        if (this.card) {
            await this.card.refresh(options);
            return;
        }
        this.readyPromise = this.load();
        await this.readyPromise;
    }

    async load() {
        this.replaceChildren();
        if (localStorage.getItem(DISMISSED_KEY) === new Date().toDateString()) return;
        let text;
        try {
            if (!(await isSignedIn())) return;
            text = reminderText(await planDailyUpdate());
        } catch (e) {
            // The report below does not depend on this.
            console.error('update reminder: could not read the store', e);
            return;
        }
        if (!text || !this.isConnected) return;
        this.innerHTML = /*html*/`
        <div class="alert alert-warning d-flex flex-wrap align-items-center gap-2 py-2 d-print-none" role="status">
            <i class="bi bi-clock-history"></i>
            <span class="me-auto" id="remindertext"></span>
            <button class="btn btn-sm btn-link" id="notnowbutton">Not now</button>
            <button class="btn btn-sm btn-success" id="reminderupdatebutton">Update</button>
        </div>`;
        this.querySelector('#remindertext').textContent = text;
        this.querySelector('#notnowbutton').addEventListener('click', () => {
            this.dismiss();
            this.replaceChildren();
        });
        this.querySelector('#reminderupdatebutton').addEventListener('click', () => this.update());
    }

    dismiss() {
        localStorage.setItem(DISMISSED_KEY, new Date().toDateString());
    }

    /** The front page's card takes the reminder's place and starts. */
    async update() {
        // Asked for and done, or skipped on purpose: not again today.
        this.dismiss();
        this.card = document.createElement('daily-update');
        this.replaceChildren(this.card);
        await this.card.readyPromise;
        const done = await this.card.update();
        if (!done || !this.isConnected) return;
        // The report was drawn from the old data. Drawing it again is left to
        // the user, who may be in the middle of reading it.
        const show = document.createElement('button');
        show.className = 'btn btn-primary mb-4 d-print-none';
        show.id = 'shownewbutton';
        show.textContent = 'Show the updated figures';
        show.addEventListener('click', () => window.goToPage(this.dataset.page));
        this.append(show);
    }
});

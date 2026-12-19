import { reminderText } from './update-reminder.component.js';
import { checkForNews, isFromEarlierDay } from './daily-update.js';
import { ACCESS_TOKEN_SESSION_STORAGE_KEY, __setTestWallet } from '../arizgateway/arizgatewayaccess.js';
import { mockStore } from '../arizgateway/encryptionkey.mock.js';
import { hasChangesFromOtherDevices } from '../storage/sync-actions.js';
import { setAccounts, setUpdateTime, writeAccountingRecords } from '../storage/domainobjectstore.js';

const DISMISSED = 'ariz_update_reminder_dismissed';
const SYNCED = 'ariz_synced_store_version';

describe('update reminder', () => {
    let asked;
    let store;
    const signIn = () => localStorage.setItem(ACCESS_TOKEN_SESSION_STORAGE_KEY, JSON.stringify({ token: 't', issuedAt: Date.now() }));
    const signOut = () => localStorage.removeItem(ACCESS_TOKEN_SESSION_STORAGE_KEY);

    beforeEach(() => {
        asked = 0;
        __setTestWallet({ getAccounts: async () => [], signMessage: async () => { asked++; throw new Error('not expected'); } });
        signIn();
        store = mockStore();
        localStorage.removeItem(DISMISSED);
        localStorage.removeItem(SYNCED);
    });
    afterEach(() => {
        expect(asked, 'the wallet was asked').to.equal(0);
        signOut();
        __setTestWallet(null);
        store.restore();
        localStorage.removeItem(DISMISSED);
        localStorage.removeItem(SYNCED);
    });

    it('counts an earlier day as old, but not the late evening before', () => {
        const now = new Date(2026, 11, 19, 7, 0);
        expect(isFromEarlierDay(new Date(2026, 11, 18, 9).toISOString(), now)).to.equal(true);
        expect(isFromEarlierDay(new Date(2026, 11, 18, 23, 30).toISOString(), now)).to.equal(false);
        expect(isFromEarlierDay(new Date(2026, 11, 19, 0, 5).toISOString(), now)).to.equal(false);
        expect(isFromEarlierDay(undefined, now)).to.equal(true);
    });

    it('says whether all or some of the figures are old', () => {
        const now = new Date();
        const today = now.toISOString();
        const old = new Date(now - 3 * 86_400_000).toISOString();
        const plan = (a, b) => ({ loaded: ['a.near'], confidential: ['a.near'], times: { 'a.near': { transactions: a, confidential: b } } });
        expect(reminderText(plan(today, today), now)).to.equal(null);
        expect(reminderText(plan(old, old), now)).to.match(/^These figures use data from .*3 days ago/);
        expect(reminderText(plan(today, old), now)).to.match(/^Some of these figures use data from/);
        expect(reminderText(plan(today, undefined), now)).to.contain('not recorded');
        expect(reminderText({ loaded: [], confidential: [], times: {} }, now)).to.equal(null);
    });

    describe('what is new', () => {
        const plan = { loaded: ['a.near', 'b.near', 'c.near'], synced: true };

        it('finds the accounts with newer data, and does not guess where there is no answer', async () => {
            const news = await checkForNews(plan, {
                updatedAt: async (account) => {
                    if (account === 'c.near') throw new Error('402');
                    return account === 'a.near' ? '2026-12-19T08:00:00.000Z' : '2026-12-18T08:00:00.000Z';
                },
                storedUpdatedAt: async () => '2026-12-18T08:00:00.000Z',
                otherDevices: async () => { throw new Error('down'); },
            });
            expect(news).to.deep.equal({ otherDevices: null, newer: ['a.near'], unknown: ['c.near'] });
        });

        it('asks nothing without a valid sign-in', async () => {
            signOut();
            expect(await checkForNews(plan, { updatedAt: async () => { throw new Error('asked'); } })).to.equal(null);
            localStorage.setItem(SYNCED, '"v1"');
            expect(await hasChangesFromOtherDevices()).to.equal(null);
        });

        it('compares the store with the version this device synchronized', async () => {
            store.refsExists = true;
            store.refsEtag = '"v2"';
            expect(await hasChangesFromOtherDevices()).to.equal(null);
            localStorage.setItem(SYNCED, '"v1"');
            expect(await hasChangesFromOtherDevices()).to.equal(true);
            localStorage.setItem(SYNCED, '"v2"');
            expect(await hasChangesFromOtherDevices()).to.equal(false);
        });
    });

    describe('above a report', () => {
        let reminder;
        const mount = async () => {
            reminder = document.createElement('update-reminder');
            reminder.dataset.page = 'portfolio';
            document.body.appendChild(reminder);
            await reminder.readyPromise;
        };
        beforeEach(async () => {
            await setAccounts(['a.near']);
            await writeAccountingRecords('a.near', { version: 2, updatedAt: '2026-01-01T00:00:00.000Z', records: [] });
            await setUpdateTime('a.near', 'transactions', new Date(Date.now() - 2 * 86_400_000).toISOString());
        });
        afterEach(() => reminder?.remove());

        it('shows when the data is old, and Not now keeps it away for the day', async () => {
            await mount();
            expect(reminder.textContent).to.contain('2 days ago');
            reminder.querySelector('#notnowbutton').click();
            expect(reminder.innerHTML).to.equal('');
            reminder.remove();
            await mount();
            expect(reminder.innerHTML).to.equal('');
        });

        it('is quiet after an update today, and when signed out', async () => {
            signOut();
            await mount();
            expect(reminder.innerHTML).to.equal('');
            signIn();
            await setUpdateTime('a.near', 'transactions');
            await reminder.refresh();
            expect(reminder.innerHTML).to.equal('');
        });

        it('updates in place, then offers to draw the report again', async () => {
            const goToPage = window.goToPage;
            const prototype = customElements.get('daily-update').prototype;
            const update = prototype.update;
            let went = null;
            window.goToPage = (page) => { went = page; };
            prototype.update = async () => 2;
            try {
                await mount();
                await reminder.update();
                expect(reminder.querySelector('daily-update')).to.not.equal(null);
                reminder.querySelector('#shownewbutton').click();
                expect(went).to.equal('portfolio');
            } finally {
                prototype.update = update;
                window.goToPage = goToPage;
            }
        });

        it('the card says what is new, but not over a running update', async () => {
            const card = document.createElement('daily-update');
            document.body.appendChild(card);
            try {
                await card.readyPromise;
                await card.newsPromise;
                const row = () => card.querySelector('[data-step="transactions"] .stepstatus').textContent;
                await card.describeNews(async () => ({ otherDevices: null, newer: ['a.near'], unknown: [] }));
                expect(row()).to.match(/^Newer data for 1 account\. /);
                const before = row();
                card.hasRun = true;
                await card.describeNews(async () => ({ otherDevices: null, newer: [], unknown: [] }));
                expect(row()).to.equal(before);
            } finally {
                card.remove();
            }
        });
    });
});

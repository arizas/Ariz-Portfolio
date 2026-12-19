import { countSignatures, oldestUpdate, planDailyUpdate, runDailyUpdate } from './daily-update.js';
import { describeResult, describeTime } from './daily-update.component.js';
import { ACCESS_TOKEN_SESSION_STORAGE_KEY, __setTestWallet } from '../arizgateway/arizgatewayaccess.js';
import { __clearDekForTests } from '../arizgateway/encryptionkey.js';
import { mockStore } from '../arizgateway/encryptionkey.mock.js';
import { getUpdateTimes, setAccounts, setUpdateTime, writeAccountingRecords, writeConfidentialIntentsHistory } from '../storage/domainobjectstore.js';
import { mergeJsonText } from '../storage/jsonmerge.js';
import { isProgressBarVisible, redirectProgress, setProgressbarValue } from '../ui/progress-bar.js';

const until = async (fn, what) => {
    for (let i = 0; i < 500; i++) {
        if (fn()) return;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timed out waiting for ' + what);
};

describe('daily update', () => {
    const plan = { accounts: ['a.near', 'b.near'], loaded: ['a.near', 'b.near'], notLoaded: [], confidential: ['a.near', 'b.near'], synced: true, times: {} };
    let calls;
    let steps;
    let actions;
    const callbacks = (askToSign = async () => true) => ({
        askToSign, onStep: (name, state, detail) => { if (state !== 'running') steps[name] = { state, ...detail }; },
    });

    beforeEach(() => {
        calls = [];
        steps = {};
        actions = {
            ensureSignedIn: async () => { calls.push('signin'); },
            syncWithGateway: async () => { calls.push('sync'); return { cancelled: false, autoResolved: [] }; },
            fetchAccountsFromExport: async (accounts) => {
                calls.push(`load ${accounts.join(' ')}`);
                return { fetched: accounts.map((account) => ({ account, newRecords: 2 })), failed: [], pricesFailed: [], pricesError: null };
            },
            fetchConfidentialForAccount: async (account) => {
                calls.push(`confidential ${account}`);
                return { added: 1, updated: 0, mismatches: [] };
            },
            getUpdateTimes: async () => ({}),
        };
    });

    it('runs every step in order: changes first, saving last', async () => {
        await runDailyUpdate(plan, callbacks(), actions);
        expect(calls).to.deep.equal(['signin', 'sync', 'load a.near b.near', 'confidential a.near', 'confidential b.near', 'sync']);
        expect(steps.transactions.newRecords).to.equal(4);
        expect(steps.save.state).to.equal('done');
    });

    it('a skipped account does not open the wallet, and the rest finishes', async () => {
        const asked = [];
        await runDailyUpdate(plan, callbacks(async (account, n, total) => { asked.push(`${account} ${n}/${total}`); return account !== 'a.near'; }), actions);
        expect(asked).to.deep.equal(['a.near 1/2', 'b.near 2/2']);
        expect(calls).to.not.include('confidential a.near');
        expect(steps['confidential:a.near'].state).to.equal('skipped');
        expect(steps['confidential:b.near'].state).to.equal('done');
        expect(steps.save.state).to.equal('done');
    });

    it('a failed account does not stop the ones after it', async () => {
        actions.fetchAccountsFromExport = async () => { throw new Error('gateway down'); };
        const fetchOne = actions.fetchConfidentialForAccount;
        actions.fetchConfidentialForAccount = async (account) => {
            if (account === 'a.near') throw new Error('rejected in the wallet');
            return fetchOne(account);
        };
        await runDailyUpdate(plan, callbacks(), actions);
        expect(steps.transactions).to.deep.equal({ state: 'failed', error: 'gateway down' });
        expect(steps['confidential:a.near'].state).to.equal('failed');
        expect(steps['confidential:b.near'].state).to.equal('done');
        expect(steps.save.state).to.equal('done');
    });

    for (const [how, sync] of [
        ['fails', async () => { throw new Error('no network'); }],
        ['is declined', async () => ({ cancelled: true, autoResolved: [] })],
    ]) {
        it(`saves nothing when getting the other devices' changes ${how}`, async () => {
            let syncs = 0;
            actions.syncWithGateway = () => { syncs++; return sync(); };
            await runDailyUpdate(plan, callbacks(), actions);
            expect(syncs).to.equal(1);
            expect(calls).to.include('load a.near b.near');
            expect(steps.save).to.deep.equal({ state: 'skipped', because: 'get' });
        });
    }

    it('a failed sign-in stops everything', async () => {
        actions.ensureSignedIn = async () => { throw new Error('closed'); };
        let error;
        try { await runDailyUpdate(plan, callbacks(), actions); } catch (e) { error = e; }
        expect(error.message).to.equal('closed');
        expect(calls).to.deep.equal([]);
    });

    it('does not synchronize a device that never has', async () => {
        await runDailyUpdate({ ...plan, synced: false }, callbacks(), actions);
        expect(calls).to.not.include('sync');
        expect(steps.save).to.equal(undefined);
    });

    it('does not ask for what another device fetched today, but does for what it fetched earlier', async () => {
        const now = new Date().toISOString();
        actions.getUpdateTimes = async () => ({ 'a.near': { confidential: now }, 'b.near': { confidential: '2026-01-02T00:00:00.000Z' } });
        const asked = [];
        await runDailyUpdate({ ...plan, times: {} }, callbacks(async (account, n, total) => { asked.push(`${account} ${n}/${total}`); return true; }), actions);
        expect(asked).to.deep.equal(['b.near 1/1']);
        expect(steps['confidential:a.near']).to.deep.equal({ state: 'done', elsewhere: now });
    });

    it('asks again when this device fetched it today itself', async () => {
        const times = { 'a.near': { confidential: new Date().toISOString() } };
        actions.getUpdateTimes = async () => times;
        await runDailyUpdate({ ...plan, confidential: ['a.near'], times }, callbacks(), actions);
        expect(calls).to.include('confidential a.near');
    });

    it('a balance that does not add up is marked, not passed as done', async () => {
        actions.fetchConfidentialForAccount = async () => ({ added: 1, updated: 0, mismatches: [{ symbol: 'BTC' }] });
        await runDailyUpdate({ ...plan, confidential: ['a.near'] }, callbacks(), actions);
        const { state, ...detail } = steps['confidential:a.near'];
        expect(state).to.equal('failed');
        expect(describeResult('confidential:a.near', state, detail)).to.contain('balance of BTC does not add up');
    });

    it('does not claim there is nothing new when an account did not answer', () => {
        expect(describeResult('transactions', 'failed', { newRecords: 0, failed: [{ account: 'a.near', error: 'timeout' }] }))
            .to.equal('a.near: timeout');
        expect(describeResult('transactions', 'failed', { newRecords: 0, failed: ['a', 'b', 'c', 'd'].map((account) => ({ account, error: 'no answer' })) }))
            .to.equal('4 accounts: no answer');
        expect(describeResult('transactions', 'done', { newRecords: 0, failed: [] })).to.equal('Nothing new');
        expect(describeResult('transactions', 'done', { newRecords: 1, failed: [] })).to.equal('1 new balance change');
    });

    it('counts the signatures an update needs', async () => {
        __clearDekForTests();
        __setTestWallet({ getAccounts: async () => [{ accountId: 'nokey.near' }] });
        localStorage.removeItem(ACCESS_TOKEN_SESSION_STORAGE_KEY);
        try {
            expect(await countSignatures({ confidential: ['a.near', 'b.near'], synced: true })).to.equal(5);
            expect(await countSignatures({ confidential: ['a.near', 'b.near'], synced: false })).to.equal(3);
            localStorage.setItem(ACCESS_TOKEN_SESSION_STORAGE_KEY, JSON.stringify({ token: 't', issuedAt: Date.now() }));
            expect(await countSignatures({ confidential: [], synced: false })).to.equal(0);
        } finally {
            __setTestWallet(null);
            localStorage.removeItem(ACCESS_TOKEN_SESSION_STORAGE_KEY);
        }
    });

    it('two devices\' update times merge to the later one', () => {
        const merged = JSON.parse(mergeJsonText('updatetimes.json',
            '{"a.near":{"transactions":"2026-12-19T08:00:00.000Z"}}',
            '{"a.near":{"transactions":"2026-12-18T08:00:00.000Z","confidential":"2026-12-18T08:01:00.000Z"}}'));
        expect(merged).to.deep.equal({ 'a.near': { transactions: '2026-12-19T08:00:00.000Z', confidential: '2026-12-18T08:01:00.000Z' } });
    });

    it('says when, and the oldest part decides', () => {
        const now = new Date(2026, 11, 19, 0, 30);
        expect(describeTime(new Date(2026, 11, 18, 23, 50).toISOString(), now)).to.match(/^Yesterday/);
        expect(describeTime(new Date(2026, 11, 19, 0, 10).toISOString(), now)).to.match(/^Today/);
        expect(describeTime(new Date(2026, 11, 14, 9).toISOString(), now)).to.contain('5 days ago');
        const times = { 'a.near': { transactions: '2026-12-19', confidential: '2026-12-17' } };
        expect(oldestUpdate({ loaded: ['a.near'], confidential: ['a.near'], times })).to.equal('2026-12-17');
        expect(oldestUpdate({ loaded: ['a.near', 'b.near'], confidential: [], times })).to.equal(null);
    });

    it('redirected progress does not show the bar', () => {
        const seen = [];
        redirectProgress((value, text) => seen.push(text));
        setProgressbarValue('indeterminate', 'loading');
        expect(isProgressBarVisible()).to.equal(false);
        redirectProgress(null);
        setProgressbarValue('indeterminate', 'loading');
        expect(isProgressBarVisible()).to.equal(true);
        setProgressbarValue(null);
        expect(seen).to.deep.equal(['loading']);
    });

    describe('the card', () => {
        const mount = async () => {
            const card = document.createElement('daily-update');
            document.body.appendChild(card);
            await card.readyPromise;
            return card;
        };
        let card;
        let store;
        const signIn = () => localStorage.setItem(ACCESS_TOKEN_SESSION_STORAGE_KEY, JSON.stringify({ token: 't', issuedAt: Date.now() }));
        const signOut = () => localStorage.removeItem(ACCESS_TOKEN_SESSION_STORAGE_KEY);
        beforeEach(() => {
            // A wallet with no account: signed in or not is up to the token.
            __setTestWallet({ getAccounts: async () => [] });
            signIn();
            store = mockStore();
        });
        afterEach(() => {
            card?.remove();
            store.restore();
            signOut();
            __setTestWallet(null);
        });

        const offered = () => ['getdatabutton', 'accountsbutton'].filter((id) => !card.querySelector(`#${id}`).hidden);

        it('an empty device is offered its stored data, or sent to add accounts when there is none', async () => {
            await setAccounts([]);
            store.refsExists = true;
            card = await mount();
            expect(offered()).to.deep.equal(['getdatabutton']);
            store.refsExists = false;
            await card.refresh();
            expect(offered()).to.deep.equal(['accountsbutton']);
            expect(card.textContent).to.contain('Add your accounts to start');
        });

        it('opening the page never asks the wallet; signing in does, and a refusal leaves both ways open', async () => {
            signOut();
            let asked = 0;
            __setTestWallet({
                getAccounts: async () => [{ accountId: 'a.near' }],
                signMessage: async () => { asked++; throw new Error('refused'); },
            });
            card = await mount();
            expect(asked).to.equal(0);
            expect(offered()).to.deep.equal(['getdatabutton', 'accountsbutton']);
            await card.refresh({ signingIn: true });
            expect(asked).to.equal(1);
            expect(offered()).to.deep.equal(['getdatabutton', 'accountsbutton']);
        });

        it('offers to get the data on an empty device, and says when that did not work', async () => {
            store.refsExists = true;
            card = await mount();
            expect(card.querySelector('#updatebutton')).to.equal(null);
            expect(card.querySelector('#getdatabutton').hidden).to.equal(false);
            const message = () => card.querySelector('#startmessage').textContent;
            await card.getData(async () => { throw new Error('<b>no network</b>'); });
            expect(message()).to.equal('Could not get your data: <b>no network</b>');
            await card.getData(async () => ({ cancelled: true, autoResolved: [] }));
            expect(message()).to.equal('');
            await card.getData(async () => ({ cancelled: false, autoResolved: [] }));
            expect(message()).to.contain('no data to get');
            expect(isProgressBarVisible()).to.equal(false);
        });

        it('shows a spinner and what it is waiting for while getting the data', async () => {
            store.refsExists = true;
            card = await mount();
            const spinner = () => card.querySelector('#startspinner');
            expect(spinner().hidden).to.equal(true);
            let finish;
            const getting = card.getData(({ onProgress }) => {
                onProgress('Waiting for the gateway');
                return new Promise((resolve) => { finish = () => resolve({ cancelled: true }); });
            });
            expect(spinner().hidden).to.equal(false);
            expect(card.querySelector('#startmessage').textContent).to.equal('Waiting for the gateway');
            setProgressbarValue('indeterminate', 'Receiving objects: 50%');
            expect(card.querySelector('#startmessage').textContent).to.equal('Receiving objects: 50%');
            finish();
            await getting;
            expect(spinner().hidden).to.equal(true);
        });

        it('points to the Accounts page when accounts are added but never loaded', async () => {
            await setAccounts(['new.near', '']);
            card = await mount();
            expect(card.querySelector('#getdatabutton').hidden).to.equal(true);
            expect(card.textContent).to.contain('Go to Accounts');
        });

        it('shows the update once the data has arrived', async () => {
            await setAccounts([]);
            card = await mount();
            await card.getData(async () => {
                await setAccounts(['a.near']);
                await writeAccountingRecords('a.near', { version: 2, records: [] });
                return { cancelled: false, autoResolved: [] };
            });
            expect(card.querySelector('#updatebutton')).to.not.equal(null);
        });

        it('covers only what was set up before, and says what it leaves out', async () => {
            await setAccounts(['a.near', 'new.near', '']);
            await writeAccountingRecords('a.near', { version: 2, records: [] });
            await writeConfidentialIntentsHistory('a.near', []);
            await setUpdateTime('a.near', 'transactions', new Date().toISOString());
            expect((await getUpdateTimes())['a.near'].transactions).to.be.a('string');
            const real = await planDailyUpdate();
            expect(real.loaded).to.deep.equal(['a.near']);
            expect(real.notLoaded).to.deep.equal(['new.near']);
            expect(real.confidential).to.deep.equal(['a.near']);

            card = await mount();
            const rows = [...card.querySelectorAll('[data-step]')].map((row) => row.dataset.step);
            expect(card.querySelector('#updatenotes').textContent).to.contain('Not included: new.near');
            expect(rows).to.include('transactions').and.include('confidential:a.near');
        });

        it('shows only while signed in', async () => {
            signOut();
            card = await mount();
            expect(card.innerHTML).to.equal('');
            signIn();
            await card.refresh();
            expect(card.querySelector('#updatebutton')).to.not.equal(null);
            signOut();
            await card.refresh();
            expect(card.innerHTML).to.equal('');
        });

        it('the app asks before the wallet opens, and Skip leaves the wallet closed', async () => {
            const { askToSign } = await import('./daily-update.component.js');
            const answer = askToSign('<b>x</b>.near', 1, 2);
            await until(() => document.querySelector('common-modal'), 'the question');
            const root = document.querySelector('common-modal').shadowRoot;
            expect(root.textContent).to.contain('1 of 2').and.contain('<b>x</b>.near');
            root.querySelector('[data-result="false"]').click();
            expect(await answer).to.equal(false);
        });
    });
});

import { nameStakingRows, pairOwnTransfers } from './unnamed-near-rows.js';
import { recomputeStakingEarnings } from '../near/accounting-export.js';
import { calculateProfitLoss, calculateYearReportData, getConvertedValuesForDay } from './yearreportdata.js';
import {
    setAccounts, setExpenseAccounts, setReceivedAccounts, writeStakingData, writeTransactions,
} from '../storage/domainobjectstore.js';
import { setSkipFetchingPrices } from '../pricedata/pricedata.js';
import { writeFile } from '../storage/gitstorage.js';

const near = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 18n;
const POOL = 'pool.poolv1.near';
const row = (block, change, extra = {}) => ({
    hash: `block-${block}`, block_height: block, signer_id: 'acct.near', receiver_id: '', changedBalance: near(change), ...extra,
});
const entry = (block, fields) => ({ block_height: block, deposit: 0, withdrawal: 0, earnings: 0, ...fields });

describe('unnamed NEAR rows', () => {
    it('names the pool on a stake and an unstake', () => {
        const rows = [row(200, 40), row(100, -100.0005)];
        nameStakingRows(rows, { [POOL]: [entry(201, { withdrawal: 40e24 }), entry(101, { deposit: 100e24 })] });
        expect(rows.map(r => r.receiver_id)).to.deep.equal([POOL, POOL]);
    });

    it('turns a stake booked as a reward into the deposit it was', () => {
        const rows = [row(100, -7.0005)];
        const moved = entry(100, { earnings: 7e24 });
        nameStakingRows(rows, { [POOL]: [moved] });
        expect(rows[0].receiver_id).to.equal(POOL);
        expect(moved.earnings).to.equal(0);
        expect(moved.deposit).to.equal(7e24);
    });

    it('leaves alone a row of another amount, another direction, too far away, or already named', () => {
        const rows = [row(100, -100), row(100, 50), row(300, -50), row(100, -50, { receiver_id: 'shop.near' })];
        nameStakingRows(rows, { [POOL]: [entry(101, { deposit: 50e24 })] });
        expect(rows.map(r => r.receiver_id)).to.deep.equal(['', '', '', 'shop.near']);
    });

    it('uses each pool entry once', () => {
        const rows = [row(102, -50), row(101, -50)];
        nameStakingRows(rows, { [POOL]: [entry(102, { deposit: 50e24 })] });
        expect(rows.filter(r => r.receiver_id === POOL).length).to.equal(1);
    });

    it('pairs a transfer between own accounts, and only with a side that names the account', () => {
        const unnamed = row(100, 20);
        const sent = { hash: 'sent', block_height: 100, signer_id: 'other.near', receiver_id: 'acct.near', changedBalance: near(-20.0001) };
        pairOwnTransfers({ 'acct.near': [unnamed], 'other.near': [sent] });
        expect(unnamed.hash).to.equal('sent');

        const second = row(100, 20);
        pairOwnTransfers({ 'acct.near': [second], 'other.near': [{ ...sent, receiver_id: 'shop.near' }] });
        expect(second.hash).to.equal('block-100');
    });
});

describe('profit and loss on staked and spent NEAR', () => {
    const tx = (date, block, balance, extra = {}) => ({
        hash: `tx${block}`, block_height: block, block_timestamp: `${BigInt(Date.parse(`${date}T12:00:00Z`)) * 1_000_000n}`,
        signer_id: 'shop.near', receiver_id: 'acct.near', action_kind: 'TRANSFER', balance: near(balance).toString(), ...extra,
    });
    const total = (days, field) => Object.values(days).reduce((sum, d) => sum + Number(d[field] ?? 0), 0);
    const report = async () => (await calculateProfitLoss((await calculateYearReportData()).dailyBalances, 'NOK')).dailyBalances;

    beforeEach(async () => {
        setSkipFetchingPrices('NEAR', 'NOK');
        await writeFile('pricehistory/NEAR/nok.json', JSON.stringify({
            '2024-01-01': 10, '2024-01-02': 10, '2024-02-01': 30, '2024-03-01': 50,
        }));
        await setReceivedAccounts({});
        await setExpenseAccounts({});
    });
    afterEach(async () => {
        await setAccounts([]);
        await setExpenseAccounts({});
    });

    it('a stake with no receiver on its row is not a sale, and the real sale keeps its lot', async () => {
        await setAccounts(['acct.near']);
        await writeTransactions('acct.near', [
            tx('2024-03-01', 400, 0, { signer_id: 'acct.near', receiver_id: 'buyer.near' }),
            tx('2024-02-01', 300, 100, { signer_id: 'acct.near', receiver_id: POOL }),
            tx('2024-01-02', 200, 0, { hash: 'block-200', signer_id: 'acct.near', receiver_id: '' }),
            tx('2024-01-01', 100, 100),
        ]);
        await writeStakingData('acct.near', POOL, [
            { ...entry(301, { withdrawal: 100e24 }), timestamp: '2024-02-01T12:00:01Z', balance: 0, hash: 'tx300' },
            { ...entry(201, { deposit: 100e24 }), timestamp: '2024-01-02T12:00:01Z', balance: 100e24, hash: 'stake' },
        ]);
        const days = await report();
        expect(days['2024-01-02'].withdrawal).to.equal(0);
        expect(days['2024-03-01'].profit).to.be.closeTo(4000, 0.01);
        expect(total(days, 'profit')).to.be.closeTo(4000, 0.01);
        expect(total(days, 'loss')).to.be.closeTo(0, 0.01);
    });

    it('an expense realizes, and leaves nothing behind for the next sale to be matched with', async () => {
        await setAccounts(['acct.near']);
        await setExpenseAccounts({ 'shop.near': { description: '' } });
        await writeTransactions('acct.near', [
            tx('2024-03-01', 400, 0, { signer_id: 'acct.near', receiver_id: 'buyer.near' }),
            tx('2024-02-01', 300, 40, { signer_id: 'friend.near' }),
            tx('2024-02-01', 299, 0, { signer_id: 'acct.near', receiver_id: 'shop.near' }),
            tx('2024-01-01', 100, 100, { signer_id: 'friend.near' }),
        ]);
        const days = await report();
        const spent = days['2024-02-01'];
        expect(spent.profit).to.be.closeTo(2000, 0.01);
        expect(spent.realizations.every(r => r.expense)).to.equal(true);
        // Bought at 30 the day of the expense, not one of the hundred at 10.
        expect(days['2024-03-01'].profit).to.be.closeTo(800, 0.01);
        // Still an expense in the report, and not a withdrawal as well.
        const values = await getConvertedValuesForDay(spent, 'NOK', '2024-02-01');
        expect(values.expense).to.be.closeTo(3000, 0.01);
        expect(values.withdrawal).to.equal(0);
    });
});

import {
    getAllFungibleTokenEntries, getExcludedTokenIds, getStoredFungibleTokenTransactions, getTokenExclusions, setAccounts, setTokenExclusions,
    writeFungibleTokenTransactions,
} from '../storage/domainobjectstore.js';
import { writeFile } from '../storage/gitstorage.js';
import { clearMemoryCache } from '../storage/token-metadata-cache.js';
import {
    isExcluded, excludeToken, includeToken, excludeNoPriceTokens, excludeStoredNoPriceTokens, listTokensWithBalances,
} from './token-exclusions.js';

describe('the exclude list', () => {
    beforeEach(async () => {
        await setTokenExclusions({ excluded: [], kept: [] });
    });

    // The file was a bare array, read only by the all-tokens print. A store
    // that still has one keeps excluding what it excluded.
    it('reads the list as it used to be stored', async () => {
        await writeFile('ignorefungibletokens.json', JSON.stringify([{ symbol: 'MOON', contractId: 'moon.near' }]));
        expect(await getTokenExclusions()).to.deep.equal({
            excluded: [{ symbol: 'MOON', contractId: 'moon.near' }], kept: [],
        });
    });

    // NPRO and wNEAR each exist natively and inside intents under one symbol.
    it('matches by contract, and by symbol only for an entry without one', () => {
        const exclusions = { excluded: [{ contractId: 'npro.nearmobile.near', symbol: 'NPRO' }, { symbol: 'OLD' }], kept: [] };
        expect(isExcluded(exclusions, 'npro.nearmobile.near', 'NPRO')).to.equal(true);
        expect(isExcluded(exclusions, 'nep141:npro.nearmobile.near', 'NPRO')).to.equal(false);
        expect(isExcluded(exclusions, 'old.near', 'OLD')).to.equal(true);
    });

    it('adds the tokens the price service knows have no price, once', async () => {
        const added = await excludeNoPriceTokens([{ contractId: 'scam.near', symbol: 'SCAM' }]);
        expect(added.map(t => t.contractId)).to.deep.equal(['scam.near']);
        expect(await excludeNoPriceTokens([{ contractId: 'scam.near', symbol: 'SCAM' }])).to.deep.equal([]);
        expect((await getTokenExclusions()).excluded).to.deep.equal([
            { contractId: 'scam.near', symbol: 'SCAM', reason: 'no-price' },
        ]);
    });

    // Otherwise the next report would put it straight back.
    it('does not exclude again a token the user included', async () => {
        await excludeNoPriceTokens([{ contractId: 'scam.near', symbol: 'SCAM' }]);
        await includeToken('scam.near');
        expect(await excludeNoPriceTokens([{ contractId: 'scam.near', symbol: 'SCAM' }])).to.deep.equal([]);
        expect(await getTokenExclusions()).to.deep.equal({ excluded: [], kept: ['scam.near'] });
    });

    it('excludes by hand, even a token included before', async () => {
        await includeToken('moon.near');
        await excludeToken({ contractId: 'moon.near', symbol: 'MOON' });
        expect(await getTokenExclusions()).to.deep.equal({
            excluded: [{ contractId: 'moon.near', symbol: 'MOON' }], kept: [],
        });
    });
});

const SCAM = 'Claim at https://scam.example.online';
const ft = (contractId, symbol, balance, delta, day = 1) => ({
    transaction_hash: `${contractId}-${day}`, block_height: 100 + day,
    block_timestamp: String(BigInt(Date.UTC(2026, 0, day)) * 1_000_000n),
    account_id: 'me.near', involved_account_id: 'sender.near', delta_amount: String(delta), balance: String(balance),
    ft: { contract_id: contractId, symbol, decimals: 2 },
});

describe('excluded tokens in the stored data', () => {
    before(async () => {
        await writeFile('token-metadata.json', JSON.stringify(Object.fromEntries(
            [['good.near', 'GOOD'], ['airdrop.near', SCAM], ['dud.near', 'DUD']]
                .map(([id, symbol]) => [id, { symbol, decimals: 2 }]))));
        clearMemoryCache();
        await setAccounts(['me.near', 'other.near']);
        await writeFungibleTokenTransactions('me.near', [
            ft('good.near', 'GOOD', 300, -200, 2), ft('good.near', 'GOOD', 500, 500, 1),
            ft('airdrop.near', 'AIRDROP', 100, 100), ft('dud.near', 'DUD', 100, 100),
        ]);
        await writeFungibleTokenTransactions('other.near', [ft('good.near', 'GOOD', 50, 50)]);
    });
    beforeEach(() => setTokenExclusions({ excluded: [], kept: [] }));
    after(async () => {
        await writeFungibleTokenTransactions('me.near', []);
        await writeFungibleTokenTransactions('other.near', []);
        await setAccounts([]);
        await writeFile('token-metadata.json', '{}');
        clearMemoryCache();
    });

    const shown = async () => (await getAllFungibleTokenEntries()).map((t) => t.contractId);

    // The export knew it only by its contract; the name is what it calls itself.
    it('leaves out a token named after a web address, without storing anything', async () => {
        expect(await shown()).to.deep.equal(['good.near', 'dud.near']);
        expect(await getTokenExclusions()).to.deep.equal({ excluded: [], kept: [] });
    });

    it('shows it once the user includes it, and hides it again on request', async () => {
        await includeToken('airdrop.near');
        expect(await shown()).to.include('airdrop.near');
        await excludeToken({ contractId: 'airdrop.near', symbol: SCAM });
        expect(await shown()).to.not.include('airdrop.near');
    });

    it('never touches the stored transactions', async () => {
        await excludeToken({ contractId: 'good.near', symbol: 'GOOD' });
        expect(await shown()).to.deep.equal(['dud.near']);
        expect(await getStoredFungibleTokenTransactions('me.near')).to.have.length(4);
    });

    it('hides a token listed by symbol only, and includes it again', async () => {
        await setTokenExclusions({ excluded: [{ symbol: 'DUD' }, { symbol: 'ELSE' }], kept: [] });
        expect([...await getExcludedTokenIds()]).to.include('dud.near');
        await includeToken('dud.near', 'DUD');
        expect(await shown()).to.include('dud.near');
        expect((await getTokenExclusions()).excluded).to.deep.equal([{ symbol: 'ELSE' }]);
    });

    it('excludes what has no price when new data arrives, but not what the user included', async () => {
        const isNoPrice = async (token) => token === 'dud.near';
        await excludeStoredNoPriceTokens({ isNoPrice });
        expect(await shown()).to.deep.equal(['good.near']);
        await includeToken('dud.near');
        await excludeStoredNoPriceTokens({ isNoPrice });
        expect(await shown()).to.include('dud.near');
    });

    it('lists every token with its balance over all accounts and why it is excluded', async () => {
        await excludeToken({ contractId: 'dud.near', symbol: 'DUD' });
        const tokens = Object.fromEntries((await listTokensWithBalances()).map((t) => [t.contractId, t]));
        expect(tokens['good.near']).to.include({ balance: 350n, decimals: 2, excluded: false, reason: null, hasOutgoing: true });
        expect(tokens['airdrop.near']).to.include({ balance: 100n, excluded: true, reason: 'web-address', hasOutgoing: false });
        expect(tokens['airdrop.near'].name).to.include('hxxps[:]//scam[.]example');
        expect(tokens['dud.near']).to.include({ excluded: true, reason: 'you' });
    });
});

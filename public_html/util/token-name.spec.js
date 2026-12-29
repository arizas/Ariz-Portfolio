import { hasWebAddress, safeTokenName, MAX_TOKEN_NAME_CHARS } from './token-name.js';

describe('token names', () => {
    for (const name of [
        'Claim Near Airdrop at https://event.refinances.online',
        '🎉You won 500 NEAR!🎉To claim your gain:👉www.near-lottery.org',
        'near-lottery.org', 'NEAR-LOTTERY.ORG', 'visit near-drop.xyz.', 't.me/neardrop', 'claim.example/now',
        'near\u200b-lottery.o\u200brg', 'near-lottery[.]org', 'near-lottery (dot) org', 'ｎｅａｒ．ｃｏｍ', 'hxxps://x.y',
    ]) {
        it(`sees the web address in ${JSON.stringify(name)}`, () => expect(hasWebAddress(name)).to.equal(true));
    }

    // Bridged tickers have dots, and a NEAR account is not a site.
    for (const name of [
        'NEAR', 'USDC.e', 'BTC.b', 'USDC.axl', 'stNEAR', 'wNEAR ( NEAR Intents / NEAR )', 'usdt.tether-token.near',
        'app.example.near', 'example.com.near', 'nep141:eth-0xa0b8.omft.near', 'v2_1.omni.hot.tg:43114_1', 'LP 1.5', '', undefined, null,
    ]) {
        it(`sees none in ${JSON.stringify(name)}`, () => expect(hasWebAddress(name)).to.equal(false));
    }

    it('writes a web address so that nothing makes a link of it', () => {
        expect(safeTokenName('www.near-lottery.org')).to.equal('www[.]near-lottery[.]org');
        expect(safeTokenName('at https://a.example.org')).to.equal('at hxxps[:]//a[.]example[.]org');
    });

    it('leaves an ordinary name as it is', () => {
        for (const name of ['NEAR', 'USDC.e', 'wNEAR ( NEAR Intents / NEAR )', 'LP 1.5', '🎉']) expect(safeTokenName(name)).to.equal(name);
    });

    it('removes what cannot be seen, and line breaks', () => {
        expect(safeTokenName('US\u200bDC\u202e\n x\u0000')).to.equal('USDC x');
    });

    it('is short, whatever it is given, and the same the second time', () => {
        const long = safeTokenName('🎉'.repeat(100));
        expect(Array.from(long).length).to.equal(MAX_TOKEN_NAME_CHARS);
        for (const name of [long, 'https://a.example.org', 'at www.near-lottery.org and more text after that']) {
            expect(safeTokenName(safeTokenName(name))).to.equal(safeTokenName(name));
        }
    });

    it('does not hang on a name made to be slow to match', () => {
        const started = performance.now();
        for (const name of ['a'.repeat(1e6), 'a.'.repeat(5e5), 'a-'.repeat(5e5), 'a:'.repeat(5e5)]) {
            hasWebAddress(name);
            safeTokenName(name);
        }
        expect(performance.now() - started).to.be.below(500);
    });
});

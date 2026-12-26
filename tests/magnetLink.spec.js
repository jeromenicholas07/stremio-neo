// Copyright (C) 2017-2026 Smart code 203358507

const magnetLink = require('../src/common/magnetLink');

const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10';
const KEY = 'K'.repeat(52);
const debrid = (patch) => ({
    name: '[RD+] Torrentio\n1080p',
    url: `https://torrentio.strem.fun/resolve/realdebrid/${KEY}/${HASH}/null/0/Some.Show.S01E01.mkv`,
    behaviorHints: { filename: 'Some.Show.S01E01.mkv' },
    ...patch,
});
const read = (magnet) => new URLSearchParams(magnet.slice('magnet:?'.length));

describe('magnetLink', () => {
    it('uses a torrent\'s own trackers, written the way torrent apps read them', () => {
        // Add-ons write 'tracker:<address>' and 'dht:<hash>'; the engine's own
        // magnet link passes both on as they are, which torrent apps ignore.
        const magnet = magnetLink({
            infoHash: HASH.toUpperCase(),
            announce: ['tracker:udp://one.invalid:1337/announce', 'http://two.invalid/announce', `dht:${HASH}`],
            description: 'Some Show S01E01\n👤 12',
        });
        expect(magnet.startsWith(`magnet:?xt=urn:btih:${HASH}&`)).toBe(true);
        expect(read(magnet).getAll('tr')).toEqual(['udp://one.invalid:1337/announce', 'http://two.invalid/announce']);
        expect(read(magnet).get('dn')).toBe('Some Show S01E01');
    });

    it('gives a torrent without trackers some public ones', () => {
        expect(read(magnetLink({ infoHash: HASH })).getAll('tr').length).toBeGreaterThan(0);
        expect(read(magnetLink({ infoHash: HASH, sources: [`dht:${HASH}`] })).getAll('tr').length).toBeGreaterThan(0);
    });

    it('finds the torrent behind a debrid link, and leaves the debrid key out', () => {
        const magnet = magnetLink(debrid());
        expect(magnet.startsWith(`magnet:?xt=urn:btih:${HASH}&`)).toBe(true);
        expect(read(magnet).get('dn')).toBe('Some.Show.S01E01.mkv');
        expect(magnet).not.toContain(KEY);
    });

    it('never takes a debrid key for the torrent', () => {
        const key = 'a'.repeat(40);
        expect(magnetLink(debrid({ url: `https://torrentio.strem.fun/resolve/premiumize/${key}/${HASH}/null/0/a.mkv` }))).toContain(HASH);
        expect(magnetLink(debrid({ url: `https://torrentio.strem.fun/resolve/premiumize/${key}/null/0/a.mkv` }))).toBe(null);
        expect(magnetLink(debrid({ url: `https://files.invalid/${key}/a.mkv` }))).toBe(null);
    });

    it('passes a magnet link on as it is', () => {
        const url = `magnet:?xt=urn:btih:${HASH}&dn=Some+Show`;
        expect(magnetLink({ url })).toBe(url);
    });

    it('is null when there is no torrent to tell', () => {
        expect(magnetLink(undefined)).toBe(null);
        expect(magnetLink(null)).toBe(null);
        expect(magnetLink({})).toBe(null);
        expect(magnetLink({ infoHash: 'nope' })).toBe(null);
        expect(magnetLink({ ytId: 'abc' })).toBe(null);
        expect(magnetLink({ url: 'http://127.0.0.1:12472/file/abc/Some.Show.mkv' })).toBe(null);
        expect(magnetLink({ url: 'not an address' })).toBe(null);
    });
});

// Which copies AI Enhance offers for a film, in what order, and in what words.
const mockStorage = new Map();
global.localStorage = { getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null), setItem: (k, v) => mockStorage.set(k, String(v)), removeItem: (k) => mockStorage.delete(k) };

const { copiesOf, copiesFor, taskOf, taskOfFile, describeCopy, keyOf, isHdr, REDRAW, LARGER } = require('../src/services/remaster/copies');
const { getGlobalAutoPickSettings } = require('../src/common/autoPick');

const GB = 1024 ** 3;
const copy = (filename, more = {}) => ({ name: '[RD+] Torrentio\n1080p', description: filename, url: `https://debrid.example/${filename}`, behaviorHints: { filename, videoSize: 3 * GB }, ...more });
const names = (streams) => copiesOf(streams, getGlobalAutoPickSettings()).map((stream) => stream.behaviorHints.filename);

describe('what suits a film', () => {
    const [cam, web] = [copy('Film.2026.1080p.HDCAM.mkv'), copy('Film.2026.1080p.WEB.mkv')];

    it('a cam is redrawn, a clean one made larger', () => {
        expect(taskOf([web, cam], 'Film')).toBe(LARGER);
        expect(taskOf([cam, web], 'Film')).toBe(REDRAW);
        expect(taskOf([], 'Film')).toBe(REDRAW);
        expect(taskOf([copy('Cam.2018.1080p.WEB.mkv')], 'Cam')).toBe(LARGER);
    });

    it('where nearly all are cams, a clean one is hardly what it says', () => {
        expect(taskOf([web, cam, copy('Film.2026.TELESYNC.mkv')], 'Film')).toBe(REDRAW);
    });

    it('one that is here goes on with what was begun', () => {
        expect(taskOfFile('Film.2026.HDTS.x264.mkv', [], 'Film')).toBe(REDRAW);
        expect(taskOfFile('Film.1080p.BluRay.mkv', [], 'Film')).toBe(LARGER);
        // The kind of file, not where it was filmed.
        expect(taskOfFile('Film.1080p.HDTV.ts', [], 'Film')).toBe(LARGER);
        expect(taskOf([copy('Film.1080p.HDTV.ts')], 'Film')).toBe(LARGER);
        expect(taskOfFile('Film.2026.1080p.TS', [], 'Film')).toBe(REDRAW);
        expect(taskOfFile('Film.1080p.BluRay.mkv', [{ level: 'best' }], 'Film')).toBe(REDRAW);
        expect(taskOfFile('Film.2026.HDTS.x264.mkv', [{ level: 'uhd' }, { level: 'best' }], 'Film')).toBe(LARGER);
    });

    it('what is 4K already is not made larger, and cams come last', () => {
        const large = copy('Film.2160p.WEB.mkv', { name: 'x\n4k' });
        expect(copiesFor(LARGER, [large, cam, web], 'Film')).toEqual([web, cam]);
        expect(copiesFor(REDRAW, [large, cam, web], 'Film')).toEqual([large, cam, web]);
    });
});

describe('the copies to choose from', () => {
    it('are never HDR, but HDRip is not HDR', () => {
        expect(isHdr({ name: 'x', description: 'Film.2020.2160p.HDR10+.DV.mkv' })).toBe(true);
        expect(isHdr({ name: 'x', description: 'Film.2020.HDRip.XviD.avi' })).toBe(false);
        expect(names([copy('Film.2160p.HDR.mkv'), copy('Film.1080p.HDRip.mkv')])).toEqual(['Film.1080p.HDRip.mkv']);
    });

    it('can be downloaded: a live stream or a web page can’t', () => {
        expect(names([copy('a.mkv', { url: 'https://x.example/live.m3u8' }), copy('b.mkv', { url: undefined, externalUrl: 'https://x.example' }), copy('Film.1080p.mkv')])).toEqual(['Film.1080p.mkv']);
    });

    it('come in Auto-Pick’s order, each file once, with what it would never pick at the end', () => {
        const poor = copy('Film.480p.CAM.mkv', { name: 'Another add-on\n480p' });
        const good = copy('Film.1080p.WEB.mkv');
        const sample = copy('Film.sample.mkv', { behaviorHints: { filename: 'Film.sample.mkv', videoSize: 1024 ** 2 } });
        const unknown = copy('Film.TS.mkv', { name: 'Yet another', behaviorHints: { filename: 'Film.TS.mkv' } });
        expect(names([sample, poor, unknown, good, { ...good, addonName: 'the same from elsewhere' }])).toEqual(['Film.1080p.WEB.mkv', 'Film.480p.CAM.mkv', 'Film.TS.mkv']);
    });

    it('are told apart also when their files have the same name', () => {
        const link = copy('Film.CAM.mkv');
        const torrent = { ...copy('Film.CAM.mkv'), url: undefined, infoHash: 'a'.repeat(40), fileIdx: 0 };
        const other = { ...torrent, infoHash: 'b'.repeat(40) };
        const found = copiesOf([link, torrent, other], getGlobalAutoPickSettings());
        expect(found).toHaveLength(3);
        expect(new Set(found.map(keyOf)).size).toBe(3);
    });

    it('are named by their file, its size and who has it, and never by an address', () => {
        expect(describeCopy(copy('Film.CAM.mkv'))).toEqual({ file: 'Film.CAM.mkv', size: 3 * GB, from: '[RD+] Torrentio 1080p, 3 GB' });
        expect(describeCopy({ name: 'x', description: 'Film 2020 CAM\n👤 12', url: 'https://secret.example/key' })).toEqual({ file: 'Film 2020 CAM', size: null, from: 'x' });
        expect(describeCopy({ addonName: 'x', url: 'https://secret.example/key' })).toEqual({ file: 'x', size: null, from: 'x' });
    });
});

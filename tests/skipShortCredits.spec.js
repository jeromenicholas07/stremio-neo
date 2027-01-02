// Common Side Effects: credits on black for 18 s, then 12 s of studio logos.
// Shorter than a run of text over footage must last, they were not seen in
// three episodes, which switched the picture off for the season; what was
// left was the logos' jingle, 12 s before the end.
const mockMemory = new Map();
jest.mock('../src/common/idbKeyval', () => ({
    available: () => true,
    get: async (db, store, key) => mockMemory.get(key),
    set: async (db, store, key, value) => { mockMemory.set(key, value); return true; },
    del: async (db, store, key) => mockMemory.delete(key),
    keys: async () => [...mockMemory.keys()],
    delMany: async (db, store, list) => { list.forEach((key) => mockMemory.delete(key)); return true; },
}));
const { findPictureCredits, WIDTH, HEIGHT } = require('../src/services/skipSegments/creditsPicture');
const { judgeFrames } = require('../src/services/skipSegments/creditJudge');
const { fuse } = require('../src/services/skipSegments/fusion');
const store = require('../src/services/skipSegments/store');

const DURATION = 1324;

// Four lines of small white text on black, as the launcher's frames show them.
const CARD = new Uint8Array(WIDTH * HEIGHT).fill(16);
[80, 128, 176, 224].forEach((top) => {
    for (let y = top; y < top + 12; y++) for (let x = 200; x < 440; x++) if (x % 16 < 8) CARD[y * WIDTH + x] = 220;
});
const DIM = new Uint8Array(WIDTH * HEIGHT).fill(16);
const LIT = new Uint8Array(WIDTH * HEIGHT).fill(110);

// Text from `from` to `to`, in frames like `frame`, the rest footage.
async function look(from, to, frame = CARD) {
    const shows = (time) => time >= from && time < to;
    global.fetch = jest.fn(async (url) => {
        const query = new URL(url).searchParams;
        if (url.includes('/scene-cuts')) return { ok: true, json: async () => ({ cuts: [from], blacks: [] }) };
        const start = Number(query.get('start'));
        const fps = Number(query.get('fps'));
        const count = Math.floor(Math.min(Number(query.get('duration')), DURATION - start) * fps);
        const data = new Uint8Array(count * WIDTH * HEIGHT);
        for (let i = 0; i < count; i++) data.set(shows(start + i / fps) ? frame : LIT, i * WIDTH * HEIGHT);
        return { ok: true, arrayBuffer: async () => data.buffer };
    });
    const detect = async (frames) => ({
        device: 'test',
        verdicts: Array.from({ length: Math.floor(frames.data.length / (frames.width * frames.height)) }, (_, i) => ({ text: shows(frames.start + i / frames.fps), box: [200, 100, 440, 160] })),
    });
    const found = await findPictureCredits({
        mediaUrl: 'http://example.test/ep.mkv', duration: DURATION, from: DURATION - 480, to: DURATION,
        read: (fetcher) => fetcher(undefined), check: () => undefined, judgeWith: (frames) => judgeFrames(frames, detect),
    });
    return found.run;
}

describe('short credits on black', () => {
    it('are found when only the logos follow them', async () => {
        const run = await look(1294, 1312);
        expect(run).toMatchObject({ runsOut: true });
        expect(Math.abs(run.start - 1294)).toBeLessThanOrEqual(0.5);
    });

    it('are not taken from text over the picture that is as short', async () => {
        expect(await look(1294, 1312, LIT)).toBeNull();
    });

    it('are not taken from a poster in a dark scene (V for Vendetta)', async () => {
        expect(await look(1294, 1312, DIM)).toBeNull();
    });

    it('are not taken from a few cards with more of the episode after them', async () => {
        expect(await look(1200, 1218)).toBeNull();
    });

    it('are not taken from one card on black', async () => {
        expect(await look(1304, 1312)).toBeNull();
    });
});

describe('the closing logos\' jingle', () => {
    const jingle = { start: 1351.6, end: 1364, bitErrorRate: 0.05, weight: 1 };
    const entry = { type: 'credits', start: 1334, end: 1364, votes: 8, source: 'theintrodb', sameCut: true };
    const credits = (segment, match = jingle) => fuse({ duration: 1364, creditsRepetition: [match], database: { segments: [segment] } }).find(({ type }) => type === 'credits');

    it('gives way to a trusted database entry for this cut that starts before it', () => {
        expect(credits(entry)).toMatchObject({ start: 1334, end: 1364, confidence: 'medium', sources: ['theintrodb'] });
    });

    it('stands against one with few votes or for another cut', () => {
        expect(credits({ ...entry, votes: 1 }).start).toBe(1351.6);
        expect(credits({ ...entry, sameCut: null }).start).toBe(1351.6);
    });

    it('is not taken for it once the season\'s theme is confirmed', () => {
        expect(credits(entry, { ...jingle, weight: 2 })).toMatchObject({ start: 1351.6, confidence: 'high', sources: ['audio'] });
    });

    it('is not how longer credits music is treated', () => {
        expect(credits({ ...entry, start: 1300 }, { ...jingle, start: 1320 }).start).toBe(1320);
    });
});

describe('what the older search left', () => {
    beforeEach(() => mockMemory.clear());
    const keep = (credits, segments) => mockMemory.set('res3|tt1:1:6|a', { segments, complete: true, credits, intro: 2, at: Date.now() });
    const complete = async () => (await store.getResult('tt1:1:6', 'a')).complete;
    const intro = { type: 'intro', start: 100, end: 130, confidence: 'high', sources: ['audio'] };

    it('looks again at credits that were not seen in the picture', async () => {
        keep(5, [intro, { type: 'credits', start: 1351.6, end: 1364, confidence: 'medium', sources: ['audio'] }]);
        expect(await complete()).toBe(false);
        keep(4, [intro, { type: 'credits', start: 1334, end: 1364, confidence: 'medium', sources: ['theintrodb'] }]);
        expect(await complete()).toBe(false);
        keep(5, [intro]);
        expect(await complete()).toBe(false);
    });

    it('keeps those that were, and certain ones', async () => {
        keep(5, [intro, { type: 'credits', start: 1261, end: 1300, confidence: 'medium', sources: ['picture'], story: 'heard' }]);
        expect(await complete()).toBe(true);
        keep(5, [intro, { type: 'credits', start: 1345, end: 1435, confidence: 'high', sources: ['chapter'] }]);
        expect(await complete()).toBe(true);
    });

    it('forgets the misses that switched the picture off, and counts new ones', async () => {
        mockMemory.set('tmiss3|tt1|1', { count: 3, at: Date.now() });
        expect(await store.getPictureMisses('tt1', 1)).toBe(0);
        await store.setPictureMisses('tt1', 1, 2);
        expect(await store.getPictureMisses('tt1', 1)).toBe(2);
    });
});

// What follows the credits can be a preview of the next episode (HBO's "next
// on", Curb Your Enthusiasm) and not a scene of this one (Rick and Morty).
// The end waited for both, so Curb's next episode was offered 5 s before the
// file ran out instead of when its credits started, 96 s earlier. A preview
// is cut from the next episode, so its sound is found in that episode's file.
const mockSounds = {};
const mockReads = [];
const mockShort = { seconds: Infinity }; // a file's reads give up after this long
jest.mock('../src/common/idbKeyval', () => ({
    available: () => false, get: async () => undefined, set: async () => true, del: async () => true, keys: async () => [], delMany: async () => true,
}));
jest.mock('../src/services/subtitleSync/audioExtractor', () => ({
    checkExtractServer: async () => true,
    resolveMediaUrl: async () => ({ url: 'http://127.0.0.1:11470/hash/0' }),
    extractChunkDirect: async (url, start, seconds) => {
        mockReads.push({ url, start, seconds });
        if (!mockSounds[url]) throw new Error('read failed');
        const audio = new Float32Array(Math.round(Math.min(seconds, url === 'played' ? Infinity : mockShort.seconds) * 16000));
        for (let i = 0; i < audio.length; i++) audio[i] = mockSounds[url](Math.round(start * 16000) + i);
        return { audio };
    },
}));
const mockSpeech = { heard: [] };
jest.mock('../src/services/skipSegments/textDetector', () => ({ judgeInWorker: async () => null, speechInWorker: async () => mockSpeech.heard }));

const { storyEnd } = require('../src/services/skipSegments/storyEnd');
const { isPreview, previewsAmong, pickNextStreams } = require('../src/services/skipSegments/preview');
const analyzer = require('../src/services/skipSegments/analyzer');

// White noise, the same for the same source and sample: a sound of its own.
const noise = (seed, n) => {
    let x = Math.imul(n ^ Math.imul(seed, 7919), 2654435761);
    x ^= x >>> 15;
    x = Math.imul(x, 2246822519);
    x ^= x >>> 13;
    return ((x >>> 0) / 4294967296 - 0.5) * 0.4;
};
const at = (seconds) => Math.round(seconds * 16000);

// Curb Your Enthusiasm S10E02 as read from the file: the roll on black from
// 1979, HBO's card, 32 s of the next episode from 2039, HBO's logo.
const curb = {
    start: 1977.601,
    duration: 2078.78,
    framesFrom: 1966.78,
    frames: [['', 51], ['', 5], ['', 8], ['', 48], ['', 25], ['', 43], ['DT', 55], ...Array(28).fill(['DT', 3]), ['DT', 11],
        ['', 106], ['', 70], ['', 71], ['', 56], ['', 51], ['', 55], ['', 12], ['DT', 77], ['', 48], ['', 24], ['', 15], ['', 16], ['', 49],
        ['', 54], ['', 95], ['', 34], ['', 72], ['', 72], ['DT', 104], ['DT', 9]].map(([kind, motion]) => ({ dark: kind.includes('D'), text: kind.includes('T'), motion })),
    speech: [{ start: 1968.5, end: 1976.7 }, { start: 2045.37, end: 2052.06 }, { start: 2054.07, end: 2073.91 }, { start: 2074.26, end: 2074.55 }],
};
const curbEnd = (previews) => storyEnd({ ...curb, fps: 0.5, previews });

describe('a preview of the next episode after the credits', () => {
    it('says where the scenes after the roll are, so they can be listened to', () => {
        const story = curbEnd();
        expect(story.scene).toBe(true);
        expect(story.end).toBeCloseTo(2073.9, 1);
        // A fade to black at 2053 splits it.
        expect(story.scenes.map(({ from, to }) => [Math.round(from), Math.round(to)])).toEqual([[2039, 2053], [2055, 2075]]);
    });

    it('ends the story at the credits when they are a preview', () => {
        const { scenes } = curbEnd();
        expect(curbEnd(scenes)).toMatchObject({ end: 1977.601, by: 'start', scene: false });
        // Only the second one: the first is still waited for.
        expect(curbEnd(scenes.slice(1))).toMatchObject({ end: 2052.06, scene: true });
    });

    // Matches measured on the real files: [clip start, seconds, where in the
    // next episode, bit error rate].
    const matches = (list) => list.map(([startA, seconds, next, bitErrorRate]) => ({ startA, seconds, at: next, bitErrorRate }));

    it('knows Curb S10E02 and S10E01 end on previews', () => {
        expect(isPreview(matches([[2.1, 2.7, 240.7, 0.35], [7.3, 4.1, 247.4, 0.25], [15.8, 6.6, 1113.4, 0.27], [23.4, 2.5, 1250.3, 0.27]]))).toBe(true);
        expect(isPreview(matches([[3.2, 3.4, 1222.6, 0.24], [13.2, 3.1, 877.3, 0.22], [16.1, 2.9, 905.9, 0.24]]))).toBe(true);
    });

    it('counts a piece of a preview with a single line that matches', () => {
        const { scenes } = curbEnd();
        const heard = matches([[9.5, 4.1, 247.4, 0.25], [18, 6.6, 1113.4, 0.27]]);
        expect(previewsAmong(heard, scenes, scenes[0].from)).toEqual(scenes);
        // A scene of this episode, then the preview.
        expect(previewsAmong(matches([[17, 5, 247.4, 0.25], [23, 6.6, 1113.4, 0.27]]), scenes, scenes[0].from)).toEqual(scenes.slice(1));
        expect(previewsAmong(heard.slice(0, 1), scenes, scenes[0].from)).toEqual([]);
    });

    it('does not take one shared stretch for a preview: a theme, or the network\'s jingle', () => {
        expect(isPreview(matches([[28.8, 3.2, 1337.5, 0.25]]))).toBe(false); // Rick and Morty S03E04
        expect(isPreview(matches([[2, 25, 80, 0.12]]))).toBe(false);
        // The same stretch in two pieces is still one place.
        expect(isPreview(matches([[2, 8, 80, 0.12], [13, 9, 91, 0.14]]))).toBe(false);
        expect(isPreview([])).toBe(false);
    });

    it('listens to the same release of the next episode, never to a dub', () => {
        const stream = (filename, size, bingeGroup, title = '') => ({ url: `https://x.test/${filename}`, name: 'Torrentio', title, behaviorHints: { filename, videoSize: size, bingeGroup } });
        const dub = stream('Curb.10x03.Frutta.Artificiale.mp4', 165e6, 'a', '🇮🇹');
        const other = stream('S10E03.mkv', 384e6, 'b');
        const same = stream('Curb.S10E03.720p.MeGusta.mkv', 402e6, 'MeGusta');
        const huge = stream('Curb.S10E03.Remux.mkv', 11e9, 'remux');
        const like = (bingeGroup, title) => ({ name: 'Torrentio', title, behaviorHints: { bingeGroup } });
        expect(pickNextStreams([dub, other, same, huge], like('MeGusta'), 2079)).toEqual([same, other]);
        expect(pickNextStreams([dub, other, same, huge], like('remux'), 2079)).toEqual([other, same]);
        expect(pickNextStreams([dub], like('MeGusta'), 2079)).toEqual([]);
        // Someone watching the dub hears the dub in the preview too.
        expect(pickNextStreams([dub, other], like('x', '🇮🇹'), 2079)).toEqual([dub]);
    });
});

describe('listening for the scene in the next episode', () => {
    const NEXT_SECONDS = 900;
    const next = { url: 'https://x.test/next.mkv', name: 'Torrentio', behaviorHints: { filename: 'Show.S01E02.mkv', videoSize: 200e6, bingeGroup: 'g' } };
    const job = {
        type: 'series', metaId: 'tt1', videoId: 'tt1:1:1', transportUrl: 'https://addon.test/manifest.json', duration: NEXT_SECONDS,
        videos: [1, 2].map((episode) => ({ id: `tt1:1:${episode}`, season: 1, episode })),
        stream: { url: 'https://x.test/played.mkv', behaviorHints: { filename: 'Show.S01E01.mkv', bingeGroup: 'g' } },
    };
    const token = () => ({ cancelled: false, controller: new AbortController() });
    const scenes = [{ from: 800, to: 814 }, { from: 816, to: 830 }];
    const listen = (over = {}) => analyzer._findPreviews({ ...job, ...over }, 'played', scenes, token());
    let offered;
    let lengths;
    beforeEach(() => {
        mockReads.length = 0;
        offered = [next];
        lengths = {};
        Object.keys(mockSounds).forEach((key) => delete mockSounds[key]);
        mockSounds[next.url] = (n) => noise(2, n);
        global.fetch = jest.fn(async (url) => {
            const text = decodeURIComponent(String(url));
            if (!text.includes('/media-info')) return { ok: true, json: async () => ({ streams: offered }) };
            const file = Object.keys(lengths).find((name) => text.includes(name));
            return { ok: true, json: async () => ({ duration: file ? lengths[file] : NEXT_SECONDS, chapters: [] }) };
        });
    });
    const cutFrom = (cuts) => (n) => {
        const [from, there] = cuts.filter(([start]) => n >= at(start)).pop() || cuts[0];
        return noise(2, n - at(from) + at(there));
    };
    const cutFromNext = cutFrom([[800, 200], [810, 250], [820, 330]]);

    it('finds a preview cut from three places in it, and stops reading once sure', async () => {
        mockSounds.played = cutFromNext;
        expect(await listen()).toEqual(scenes);
        // The last stretch of the next episode, 720 to 780 s, was not needed.
        expect(mockReads.filter((read) => read.url === next.url).every((read) => read.start < 720)).toBe(true);
    });

    it('leaves a scene the next episode only replays in its recap alone', async () => {
        // "Previously on" cuts it apart, as a preview would be.
        mockSounds.played = cutFrom([[800, 20], [810, 60], [820, 100]]);
        expect(await listen()).toEqual([]);
    });

    it('leaves a scene that is not in it alone', async () => {
        mockSounds.played = (n) => noise(1, n);
        expect(await listen()).toEqual([]);
        // The network's jingle closes both files: its last two minutes stay unread.
        expect(Math.max(...mockReads.filter((read) => read.url === next.url).map((read) => read.start + read.seconds))).toBeLessThanOrEqual(NEXT_SECONDS - 119);
    });

    it('cannot say when the next episode does not answer', async () => {
        mockSounds.played = (n) => noise(1, n);
        delete mockSounds[next.url];
        expect(await listen()).toBeNull();
    });

    it('cannot say when the addon lists nothing: it failed, or the episode is not out yet', async () => {
        mockSounds.played = cutFromNext;
        offered = [];
        expect(await listen()).toBeNull();
    });

    it('listens to another file when one is a debrid error clip', async () => {
        mockSounds.played = cutFromNext;
        const clip = { url: 'https://x.test/clip.mkv', name: 'Torrentio', behaviorHints: { filename: 'Show.S01E02.480p.mkv', videoSize: 100e6 } };
        lengths['clip.mkv'] = 30;
        offered = [clip, { ...next, behaviorHints: { ...next.behaviorHints, bingeGroup: 'other' } }];
        expect(await listen()).toEqual(scenes);
        // All of them: nothing can be said.
        lengths['next.mkv'] = 30;
        expect(await listen()).toBeNull();
    });

    it('cannot say when reads of the next episode come back short', async () => {
        mockSounds.played = (n) => noise(1, n);
        mockShort.seconds = 20;
        expect(await listen()).toBeNull();
        mockShort.seconds = Infinity;
    });

    it('takes the scene for one of this episode when there is no next one', async () => {
        mockSounds.played = (n) => noise(1, n);
        expect(await listen({ videos: job.videos.slice(0, 1) })).toEqual([]);
        expect(mockReads).toHaveLength(0);
    });
});

describe('the story end with a preview after the credits', () => {
    const found = { run: { start: curb.start, end: 2038.78, runsOut: false }, tail: { from: curb.framesFrom, fps: 0.5, frames: curb.frames } };
    const token = { cancelled: false, controller: new AbortController() };
    // Talking after the roll as in the real file.
    beforeEach(() => {
        mockSounds.played = (n) => noise(1, n);
        mockSpeech.heard = curb.speech;
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ cuts: [], blacks: [] }) }));
    });
    afterEach(() => { mockSpeech.heard = []; });
    const endWith = (previewsOf) => analyzer._findStoryEnd('played', curb.duration, found, token, { previewsOf });

    it('is where the credits start', async () => {
        expect(await endWith(async (scenes) => scenes)).toMatchObject({ end: curb.start, scene: false, heard: true, preview: true });
    });

    it('still waits for a scene of this episode', async () => {
        const story = await endWith(async () => []);
        expect(story).toMatchObject({ scene: true, preview: false, previewUnknown: false });
        expect(story.end).toBeGreaterThan(2073);
    });

    it('waits, and says so, when it could not be told', async () => {
        const story = await endWith(async () => null);
        expect(story.end).toBeGreaterThan(2073);
        expect(story.previewUnknown).toBe(true);
    });
});

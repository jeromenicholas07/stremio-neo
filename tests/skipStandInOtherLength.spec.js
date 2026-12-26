// A big file's end is read on a light stand-in release. Releases can differ
// more at the end than at the intro: a Blu-ray with 2 s of extra black at each
// act break is 2 s behind at the intro and 10 s at the credits (Two and a Half
// Men S10, NTb). The end was looked for in the played file at the stand-in's
// time, 10 s too early to hear 8 s of the credits, so auto-next stayed off and
// the popup came 8 s early; with a longer stand-in the credits fell past the
// end of the file and were lost (S10E07, S10E13).
const mockSounds = {};
jest.mock('../src/common/idbKeyval', () => ({
    available: () => false, get: async () => undefined, set: async () => true, del: async () => true, keys: async () => [], delMany: async () => true,
}));
jest.mock('../src/services/subtitleSync/audioExtractor', () => ({
    checkExtractServer: async () => true,
    resolveMediaUrl: async () => ({ url: 'http://127.0.0.1:11470/hash/0' }),
    extractChunkDirect: async (url, start, seconds) => {
        const audio = new Float32Array(Math.round(seconds * 16000));
        for (let i = 0; i < audio.length; i++) audio[i] = mockSounds[url](Math.round(start * 16000) + i);
        return { audio };
    },
}));
jest.mock('../src/services/skipSegments/textDetector', () => ({ judgeInWorker: async () => null, speechInWorker: async () => [] }));

const compute = require('../src/services/skipSegments/compute');
const { extractChunkDirect } = require('../src/services/subtitleSync/audioExtractor');
const analyzer = require('../src/services/skipSegments/analyzer');

const noise = (seed, n) => {
    let x = Math.imul(n ^ Math.imul(seed, 7919), 2654435761);
    x ^= x >>> 15;
    x = Math.imul(x, 2246822519);
    x ^= x >>> 13;
    return ((x >>> 0) / 4294967296 - 0.5) * 0.4;
};
const at = (seconds) => Math.round(seconds * 16000);

/**
 * The story end found on a stand-in, lined up with the file played: the two
 * share the credits music (from `music` on), mixed differently before it.
 */
async function lineUp({ standIn, played, credits, music, shift }) {
    mockSounds.standIn = (n) => (n >= at(music) ? noise(1, n) : noise(2, n));
    mockSounds.played = (n) => (n >= at(music + shift) ? noise(1, n - at(shift)) : noise(3, n));
    const to = Math.floor(standIn);
    const from = to - 180;
    const reference = { ...(await compute.fingerprint((await extractChunkDirect('standIn', from, 180.3)).audio, 180 * 16)), from, to };
    const frames = Array.from({ length: Math.floor((standIn - credits + 10) / 2) }, (_, i) => (i < 5 ? { dark: false, text: false, motion: 5 } : { dark: true, text: true, motion: 3 }));
    const found = { run: { start: credits, end: standIn, runsOut: true }, tail: { from: credits - 10, fps: 0.5, frames } };
    return analyzer._findStoryEnd('standIn', standIn, found, { cancelled: false, controller: new AbortController() }, { playedUrl: 'played', playedDuration: played, reference });
}

describe('a stand-in of another length', () => {
    it('is lined up at the credits, further apart there than at the intro (S10E02)', async () => {
        const story = await lineUp({ standIn: 1213.76, played: 1226, credits: 1185.73, music: 1189, shift: 9.9375 });
        expect(story.heard).toBe(true);
        expect(story.offset).toBeCloseTo(9.94, 1);
    });

    it('is lined up when it is the longer one (S10E07)', async () => {
        const story = await lineUp({ standIn: 1288.96, played: 1256, credits: 1260.55, music: 1263, shift: -34.625 });
        expect(story.heard).toBe(true);
        expect(story.offset).toBeCloseTo(-34.6, 1);
    });

    it('is lined up when the extra length comes after the credits', async () => {
        const story = await lineUp({ standIn: 1213.76, played: 1253, credits: 1165.73, music: 1166, shift: 0 });
        expect(story).toMatchObject({ heard: true });
        expect(story.offset).toBeCloseTo(0, 1);
    });
});

describe('credits from a stand-in, on the played file', () => {
    const creditsOf = (evidence) => analyzer._fuseForPlayback({ creditsStandIn: true, standIn: true, ...evidence }).find((segment) => segment.type === 'credits');

    it('are moved by the shift measured at the credits, not the one at the intro', () => {
        const credits = creditsOf({
            duration: 1226, offset: 1.9375,
            creditsRepetition: [{ start: 1187.1, end: 1213.8, bitErrorRate: 0.17, weight: 2 }],
            creditsPicture: { run: { start: 1185.726, end: 1209.125, runsOut: true }, story: { end: 1185.726, heard: true, offset: 9.9375 } },
        });
        expect(credits.start).toBeCloseTo(1195.66, 1);
        expect(credits).toMatchObject({ story: 'heard', sources: ['picture', 'audio'] });
    });

    it('are kept when the stand-in runs longer than the file (S10E07)', () => {
        const credits = creditsOf({
            duration: 1256, offset: null,
            creditsPicture: { run: { start: 1260.551, end: 1285.3, runsOut: true }, story: { end: 1260.551, heard: true, offset: -34.625 } },
        });
        expect(credits.start).toBeCloseTo(1225.93, 1);
        expect(credits.story).toBe('heard');
    });
});

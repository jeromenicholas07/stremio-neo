// Copyright (C) 2017-2026 Smart code 203358507

const { heardWords, prepare, matchWindow, buildTimeline, shiftOf, bestTimeline, playbackPlan, delayAt } = require('../src/services/subtitleSync/timeline');
const { syncSubtitles, windowStarts } = require('../src/services/subtitleSync/session');
const { parseSubtitles } = require('../src/services/subtitleSync/subtitleFile');
const { readSync, writeSync } = require('../src/services/subtitleSync/syncStore');
const { audioForSubtitles } = require('../src/routes/Player/subtitleChoice');

// A repeatable stand-in for dialogue: lines of six words from a big vocabulary.
function random(seed) {
    let state = seed;
    return () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
    };
}
const SYLLABLES = ['ba', 'ko', 'ri', 'ten', 'mus', 'la', 'vo', 'shi', 'per', 'dan', 'gul', 'fe'];
function dialogue(seed, lines, pauses = {}) {
    const next = random(seed);
    const word = () => Array.from({ length: 2 + Math.floor(next() * 2) }, () => SYLLABLES[Math.floor(next() * SYLLABLES.length)]).join('');
    const cues = [];
    let at = 5000;
    for (let i = 0; i < lines; i++) {
        at += pauses[i] || 0;
        cues.push({ start: at, end: at + 1900, text: Array.from({ length: 6 }, word).join(' ') });
        at += 2000 + Math.floor(next() * 600);
    }
    return cues;
}

// The words a recogniser would give for a window of a video in which each
// line is said at `video(cue)` ms.
function hear(cues, video, start, seconds = 28, { laughter = false } = {}) {
    const chunks = [];
    cues.forEach((cue, i) => {
        cue.text.split(' ').forEach((text, k) => {
            const from = video(cue) / 1000 + k * 0.3;
            // After a laugh the first word is stretched back over it.
            const early = laughter && k === 0 && i % 3 !== 0 ? 1.4 : 0;
            if (from >= start && from + 0.28 <= start + seconds) chunks.push({ text, start: from - early, end: from + 0.28 });
        });
    });
    return { start, chunks };
}

const ACTS = [[0, -500], [90000, 3150], [500000, 6840], [900000, 10490]];
const stepped = (cue) => cue.start + ACTS.filter(([from]) => cue.start >= from).pop()[1];
// An episode with a pause at each break, as advert breaks leave.
const episode = () => {
    const plain = dialogue(7, 420);
    const pauses = {};
    let act = 1;
    plain.forEach(({ start }, i) => {
        if (act < ACTS.length && start >= ACTS[act][0]) { pauses[i] = 5000; act++; }
    });
    const cues = dialogue(7, 420, pauses);
    // The breaks sit where the pauses are.
    Object.keys(pauses).forEach((i, k) => { ACTS[k + 1][0] = cues[i].start; });
    return cues;
};

describe('words heard', () => {
    it('drops stage directions, also when split over words', () => {
        const chunks = ['Hello', '[music', 'playing]', '(laughs)', 'there'].map((text, i) => ({ text, start: i, end: i + 1 }));
        expect(heardWords(chunks).map(({ word }) => word)).toEqual(['hello', 'there']);
    });

    it('cuts a line the recogniser repeats over music', () => {
        const chunks = Array.from({ length: 40 }, () => ['don\'t', 'think', 'so']).flat().map((text, i) => ({ text, start: i, end: i + 1 }));
        expect(heardWords(chunks).length).toBeLessThan(10);
    });
});

describe('timeline', () => {
    it('is not thrown by words stretched back over laughter', () => {
        const cues = dialogue(3, 60);
        const match = matchWindow(prepare(cues), hear(cues, (cue) => cue.start + 2000, 40, 28, { laughter: true }));
        const timeline = buildTimeline(prepare(cues), [match]);
        expect(Math.abs(shiftOf(timeline, 50000) - 2000)).toBeLessThan(200);
    });

    it('finds a file that runs steadily slow', () => {
        const cues = dialogue(5, 400);
        const video = (cue) => cue.start * 1.0427 - 1000;
        const subtitle = prepare(cues);
        const matches = [0, 120, 260, 400, 540, 680, 820].map((start) => matchWindow(subtitle, hear(cues, video, start)));
        const timeline = buildTimeline(subtitle, matches);
        [30000, 300000, 700000].forEach((at) => expect(Math.abs(at + shiftOf(timeline, at) - (at * 1.0427 - 1000))).toBeLessThan(350));
    });

    it('does not find a place for the subtitles of another episode', () => {
        const other = prepare(dialogue(99, 420));
        const match = matchWindow(other, hear(dialogue(7, 420), (cue) => cue.start, 300));
        expect(match.fits).toBe(false);
    });

    it('prefers the file timed with care, and keeps the one on screen when it is a close call', () => {
        const timeline = (steady, share = 0.9) => ({ steady, share, stretches: [{}], rate: 0 });
        expect(bestTimeline([timeline(0.5), timeline(0.8), null])).toBe(1);
        expect(bestTimeline([timeline(0.78), timeline(0.8)], 0)).toBe(0);
        expect(bestTimeline([timeline(0.5), timeline(0.9, 0.3)])).toBe(0);
        expect(bestTimeline([null, null])).toBe(-1);
    });

    it('changes the delay in the pause before the line that needs it', () => {
        const cues = [{ start: 1000, end: 2000, text: 'a' }, { start: 10000, end: 11000, text: 'b' }];
        const plan = playbackPlan(prepare(cues), { rate: 0, stretches: [{ cue: 0, from: -Infinity, shift: 0 }, { cue: 1, from: 10000, shift: 3000 }] });
        expect(delayAt(plan, 2000)).toBe(0);
        expect(delayAt(plan, 11400)).toBe(0);
        expect(delayAt(plan, 12000)).toBe(3000);
    });
});

describe('syncSubtitles', () => {
    const run = async (options) => {
        const cues = episode();
        const plans = [];
        const starts = [];
        const controller = new AbortController();
        const result = await syncSubtitles({
            files: [{ id: 'a', cues }],
            current: 0,
            canSwitch: false,
            position: 0,
            duration: 1150,
            read: (windows) => windows.map(async (start) => { starts.push(start); return { start, audio: start }; }),
            recognise: async (start) => hear(cues, stepped, start).chunks.map((chunk) => ({ ...chunk, start: chunk.start - start, end: chunk.end - start })),
            onPlan: (plan) => plans.push(plan),
            signal: controller.signal,
            ...options(cues, controller),
        });
        return { cues, plans, starts, result };
    };
    const within = (cues, plan, ms) => cues.filter((cue) => Math.abs(delayAt(plan, stepped(cue)) - (stepped(cue) - cue.start)) <= ms).length / cues.length;

    it('gives every act of an episode its own shift', async () => {
        const { cues, result } = await run(() => ({}));
        expect(result.plan.length).toBe(4);
        expect(within(cues, result.plan, 300)).toBeGreaterThan(0.98);
    });

    it('finds the last act when the video ends on music', async () => {
        // The last act is short, and music covers all but its first
        // seconds, between two windows: its shift comes from further in.
        const act = () => (ACTS[3][0] + ACTS[3][1]) / 1000;
        const { cues, result } = await run((cues) => ({
            recognise: async (start) => hear(cues, stepped, start).chunks
                .filter((chunk) => chunk.start < act() + 19)
                .map((chunk) => ({ ...chunk, start: chunk.start - start, end: chunk.end - start })),
        }));
        expect(within(cues, result.plan, 300)).toBeGreaterThan(0.98);
    });

    it('is not fooled by a longer pause near the break', async () => {
        // A quiet scene two thirds into the act: a longer pause than the
        // advert break after it, with no change of shift.
        const pauses = { 200: 5000, 258: 9500, 285: 5000 };
        const cues = dialogue(7, 420, pauses);
        const said = (cue) => cue.start + (cue.start >= cues[285].start ? 6000 : cue.start >= cues[200].start ? 3000 : 0);
        const { result } = await run(() => ({
            files: [{ id: 'a', cues }],
            recognise: async (start) => hear(cues, said, start, 15).chunks.map((chunk) => ({ ...chunk, start: chunk.start - start, end: chunk.end - start })),
        }));
        const wrong = cues.filter((cue) => Math.abs(delayAt(result.plan, said(cue)) - (said(cue) - cue.start)) > 300);
        expect(wrong.length).toBeLessThan(5);
    });

    it('is right at the playhead after the first window', async () => {
        const { plans, starts } = await run(() => ({ position: 600 }));
        expect(starts[0]).toBe(600);
        expect(Math.abs(delayAt(plans[0].plan, 610000) - 6840)).toBeLessThan(200);
    });

    it('moves on to a file that fits when it may', async () => {
        const wrong = { id: 'wrong', cues: dialogue(99, 420) };
        const files = (cues) => ({ files: [wrong, { id: 'right', cues }] });
        expect((await run((cues) => ({ ...files(cues), canSwitch: true }))).result.file).toBe(1);
        expect((await run((cues) => ({ ...files(cues), canSwitch: false }))).result).toBe(null);
    });

    it('leaves the subtitles alone when nothing fits', async () => {
        const { result, plans } = await run(() => ({ files: [{ id: 'wrong', cues: dialogue(99, 420) }] }));
        expect(result).toBe(null);
        expect(plans).toEqual([]);
    });

    it('bears lost reads, but not all of them', async () => {
        const some = await run(() => ({ read: (windows) => windows.map((start, i) => i % 4 === 1 ? Promise.reject(new Error('lost')) : Promise.resolve({ start, audio: start })) }));
        expect(within(some.cues, some.result.plan, 300)).toBeGreaterThan(0.95);
        await expect(run(() => ({ read: (windows) => windows.map(() => Promise.reject(new Error('gone'))) }))).rejects.toThrow('gone');
    });

    it('stops when it is cancelled', async () => {
        const plans = [];
        await expect(run((cues, controller) => ({ onPlan: (plan) => { plans.push(plan); controller.abort(); } }))).rejects.toThrow('Aborted');
        expect(plans.length).toBe(1);
    });

    it('listens nearest the playhead first, and longer in a film', () => {
        const cues = dialogue(1, 400);
        const starts = windowStarts(cues, 500, 1200);
        expect(starts[0]).toBe(500);
        expect(Math.abs(starts[1] - 500)).toBeLessThan(200);
        expect(windowStarts(dialogue(1, 2500), 0, 7200).length).toBeGreaterThan(starts.length);
    });
});

describe('subtitle files', () => {
    it('reads the formats add-ons serve', () => {
        expect(parseSubtitles('\ufeff1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i>\r\nthere\r\n\r\n2\r\n00:01:00,000 --> 00:01:01,000\r\nBye')).toEqual([
            { start: 1500, end: 3000, text: 'Hello there' }, { start: 60000, end: 61000, text: 'Bye' }]);
        expect(parseSubtitles('WEBVTT\n\n00:00:01.500 --> 00:00:03.000 align:start\nHello')[0]).toEqual({ start: 1500, end: 3000, text: 'Hello' });
        expect(parseSubtitles('[Script Info]\n[Events]\nDialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\an8}Hello, you\\Nthere')[0]).toEqual({ start: 1500, end: 3000, text: 'Hello, you there' });
    });
});

describe('audioForSubtitles', () => {
    const english = { id: 'extra', lang: 'eng' };
    const track = (n, lang) => ({ id: `EMBEDDED_${n}`, lang, label: '' });

    it('listens to the language of the subtitles in a file with dubs', () => {
        // German comes first in the releases that started this.
        const dubs = [track(1, 'deu'), track(2, 'eng'), track(3, 'spa')];
        expect(audioForSubtitles(english, dubs, 'EMBEDDED_1')).toEqual({ index: 1, language: 'en' });
        expect(audioForSubtitles(english, dubs, 'EMBEDDED_2')).toEqual({ index: 1, language: 'en' });
        expect(audioForSubtitles({ lang: 'spa' }, dubs, 'EMBEDDED_2')).toEqual({ index: 2, language: 'es' });
    });

    it('takes a track without a language as it comes, and refuses a foreign one', () => {
        expect(audioForSubtitles(english, [track(1, 'Track1')], 'EMBEDDED_1')).toEqual({ index: 0, language: 'en' });
        expect(audioForSubtitles(english, [track(1, 'jpn')], 'EMBEDDED_1')).toBe(null);
        expect(audioForSubtitles(english, [], null)).toEqual({ index: null, language: 'en' });
        expect(audioForSubtitles({ lang: 'local' }, [track(1, 'fre')], 'EMBEDDED_1')).toEqual({ index: 0, language: 'fr' });
    });
});

describe('syncStore', () => {
    const plan = [{ at: 0, shift: 1000, rate: 0 }];

    beforeEach(() => {
        const items = new Map();
        global.window = { localStorage: { getItem: (key) => items.has(key) ? items.get(key) : null, setItem: (key, value) => items.set(key, value) } };
    });
    afterEach(() => { delete global.window; });

    it('keeps the sync of the latest files', () => {
        writeSync('a', { track: 't', plan, trim: 250 });
        expect(readSync('a')).toEqual({ file: 'a', track: 't', plan, trim: 250 });
        expect(readSync('b')).toBe(null);
        for (let i = 0; i < 100; i++) writeSync(`f${i}`, { track: 't', plan, trim: 0 });
        expect(readSync('a')).toBe(null);
        expect(readSync('f99')).not.toBe(null);
    });
});

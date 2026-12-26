// Copyright (C) 2017-2026 Smart code 203358507

// One sync: listen to windows of the video, line them up with every
// downloaded subtitle file in the language, and listen again where a file's
// timing is still in doubt.
//
// The first window is at the playhead, so what is on screen is right within
// seconds; the rest of the episode follows.

const { prepare, matchWindow, buildTimeline, bestTimeline, spreadWindows, playbackPlan, shiftOf } = require('./timeline');

// Long enough for a run of words that fits one place only. Longer windows (up
// to the 30 s the speech model hears at once) are no more accurate, only slower.
const WINDOW_SECONDS = 15;
// Windows over an episode, and one more for every ten minutes past it.
const EPISODE_WINDOWS = 8;
const EPISODE_SECONDS = 1800;
const MOST_WINDOWS = 24;
const ROUNDS = 6;
// Lines needed in the first window before the subtitles are moved on it alone.
const FIRST_LINES = 4;
// A window with this many words has dialogue. Most of those have to be found
// in a file, or it is for another episode.
const TALK_WORDS = 15;

function windowStarts(cues, position, duration) {
    const length = duration || (cues.length > 0 ? cues[cues.length - 1].end / 1000 : 0);
    const count = Math.min(14, EPISODE_WINDOWS + Math.max(0, Math.ceil((length - EPISODE_SECONDS) / 600)));
    const latest = duration ? Math.max(0, duration - WINDOW_SECONDS) : Infinity;
    const spread = spreadWindows(cues, count, WINDOW_SECONDS).map((start) => Math.min(start, latest));
    if (!Number.isFinite(position)) return spread;
    const here = Math.max(0, Math.min(position, latest));
    // Nearest first: that is what is watched next.
    return [here, ...spread.filter((start) => Math.abs(start - here) > WINDOW_SECONDS / 2).sort((a, b) => Math.abs(a - here) - Math.abs(b - here))];
}

// Where to listen in a doubtful part of the video: where most of it is unheard.
function unheard({ from, to }, listened, latest) {
    const overlap = (a, b) => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
    let best = null;
    for (let start = Math.max(0, from - WINDOW_SECONDS / 2); start <= to; start += 2) {
        const at = Math.min(start, latest);
        const window = { from: at, to: at + WINDOW_SECONDS };
        const heard = listened.reduce((sum, other) => sum + overlap(window, { from: other, to: other + WINDOW_SECONDS }), 0);
        // The middle of the doubt, when nothing else decides.
        const centred = 1 - Math.abs(at + WINDOW_SECONDS / 2 - (from + to) / 2) / (to - from + WINDOW_SECONDS);
        const gain = overlap(window, { from, to }) - heard + centred;
        if (!best || gain > best.gain) best = { start: at, gain };
    }
    return best && best.gain >= 6 ? best.start : null;
}

// Whether lines heard close to the playhead bear a timeline out. Another act
// can be off by seconds more, so its lines say nothing about this one.
const NEAR_SECONDS = 150;
const NEAR_LINES = 3;
const NEAR_MS = 350;
const holdsAt = (position, timeline, matches) => matches.some(({ start, fits, samples }) => fits
    && Math.abs(start - position) <= NEAR_SECONDS
    && samples.filter(({ at, shift }) => Math.abs(shift - shiftOf(timeline, at)) <= NEAR_MS).length >= NEAR_LINES);

// At an end of the video there may be nothing but music. Its scene is then
// known from the nearest lines further in.
const FURTHER_SECONDS = 40;
const FURTHER_STEPS = 3;
function whereNext(doubt, listened, latest) {
    if (doubt.guess !== undefined) {
        const start = Math.max(0, Math.min(doubt.guess - WINDOW_SECONDS / 2, latest));
        if (!listened.some((other) => Math.abs(other - start) < WINDOW_SECONDS / 2)) return start;
    }
    let part = doubt;
    let start = unheard(part, listened, latest);
    for (let step = 0; start === null && doubt.inwards && step < FURTHER_STEPS; step++) {
        part = doubt.inwards > 0 ? { from: part.to, to: part.to + FURTHER_SECONDS } : { from: part.from - FURTHER_SECONDS, to: part.from };
        start = unheard(part, listened, latest);
    }
    return start;
}

const isMatch = (matches) => {
    const talk = matches.filter(({ heard }) => heard >= TALK_WORDS);
    const found = talk.filter(({ fits }) => fits);
    return found.length >= 2 && found.length >= talk.length / 2;
};

/**
 * @param {{
 *   files: Array<{ id: string, cues: Array<{ start: number, end: number, text: string }> }>,
 *   current: number,
 *   canSwitch: boolean,
 *   position: number | null,
 *   duration: number | null,
 *   read: (starts: number[], seconds: number) => Array<Promise<{ start: number, audio: Float32Array }>>,
 *   recognise: (audio: Float32Array) => Promise<Array<{ text: string, start: number, end: number }>>,
 *   onPlan: (result: { file: number, plan: Array<object>, final: boolean }) => void,
 *   onProgress?: (share: number) => void,
 *   signal: AbortSignal,
 * }} options - `current` is the file on screen; the others are only turned
 *   to when `canSwitch`. `read` answers with the second the audio really starts at
 * @returns {Promise<{ file: number, plan: Array<object>, final: true } | null>}
 *   null when no file fits what is said
 */
async function syncSubtitles({ files, current, canSwitch, position, duration, read, recognise, onPlan, onProgress, signal }) {
    const subtitles = files.map(({ cues }) => prepare(cues));
    const matches = files.map(() => []);
    const listened = [];
    const stop = () => { if (signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' }); };
    let expected = 0;
    let lastError = null;
    // The model takes one window at a time.
    let model = Promise.resolve();

    // The file being followed: the one on screen, until another is timed better.
    let lead = current;
    let moved = false;
    const latest = duration ? Math.max(0, duration - WINDOW_SECONDS) : Infinity;
    // One window is enough to start on; more have to agree.
    const timelineOf = (file) => {
        const found = matches[file];
        const enough = found.length === 1 ? found[0].samples.length >= FIRST_LINES : isMatch(found);
        return enough ? buildTimeline(subtitles[file], found) : null;
    };
    const choose = () => {
        const timelines = files.map((_, file) => canSwitch || file === current ? timelineOf(file) : null);
        const file = bestTimeline(timelines, lead);
        if (file < 0) return null;
        lead = file;
        return timelines[file];
    };

    const add = async (audio) => {
        stop();
        const chunks = (await recognise(audio.audio)).map(({ text, start, end }) => ({ text, start: audio.start + start, end: audio.start + end }));
        stop();
        listened.push(audio.start);
        subtitles.forEach((subtitle, file) => matches[file].push(matchWindow(subtitle, { start: audio.start, chunks })));
        if (onProgress) onProgress(listened.length / Math.max(expected, listened.length));
        // Better every window, until the whole is known.
        const timeline = moved ? timelineOf(lead) : choose();
        if (timeline && holdsAt(position || 0, timeline, matches[lead])) moved = true;
        if (timeline && moved) onPlan({ file: lead, plan: playbackPlan(subtitles[lead], timeline), final: false });
    };

    const listen = async (starts) => {
        expected += starts.length;
        await Promise.all(read(starts, WINDOW_SECONDS).map(async (reading) => {
            let audio;
            try {
                audio = await reading;
            } catch (error) {
                // One lost window is no harm.
                lastError = error;
                return;
            }
            const turn = model.then(() => add(audio));
            model = turn.catch(() => null);
            await turn;
        }));
        stop();
    };

    await listen(windowStarts(subtitles[current].cues, position, duration));
    if (listened.length === 0) throw lastError || new Error('The audio could not be read');

    let timeline = choose();
    for (let round = 0; round < ROUNDS && timeline !== null && timeline.doubts.length > 0; round++) {
        const starts = [];
        for (const doubt of timeline.doubts) {
            if (listened.length + starts.length >= MOST_WINDOWS) break;
            const start = whereNext(doubt, [...listened, ...starts], latest);
            if (start !== null) starts.push(start);
        }
        if (starts.length === 0) break;
        await listen(starts);
        timeline = choose();
    }
    if (timeline === null || !isMatch(matches[lead])) return null;
    const result = { file: lead, plan: playbackPlan(subtitles[lead], timeline), final: true };
    onPlan(result);
    return result;
}

module.exports = { syncSubtitles, windowStarts, WINDOW_SECONDS };

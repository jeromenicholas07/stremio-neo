// Copyright (C) 2017-2026 Smart code 203358507

// Fits downloaded subtitles to the video from what is said in it.
//
// Subtitles are timed for one release of an episode, and releases differ by
// more than a shift: the pauses at the advert breaks have other lengths, so
// every act is off by its own amount, and some files run slightly fast or
// slow. So the result is a timeline: stretches of the subtitles, each with
// its own shift.
//
// Speech recognised in a few windows of the video, with the time of every
// word, is lined up word by word with the subtitles. Twenty seconds of
// dialogue is dozens of words in order, which fits one place only.

// How far the subtitles may be off, in ms.
const MAX_SHIFT_MS = 240000;
// What a window needs to count: words lined up in order, and their share of
// the words heard.
const MIN_PAIRS = 8;
const MIN_SHARE = 0.4;
// Word times right at the edge of a window are guesses.
const EDGE_SECONDS = 0.35;

const APOSTROPHES = /['\u2018\u2019`\u00b4]/g;
function tokens(text) {
    return String(text)
        .replace(/<[^>]+>|\{[^}]+\}|\[[^\]]*\]|\([^)]*\)/g, ' ')
        // "ALAN:" in front of a line is not said.
        .replace(/(^|\n|[-\u2013] ?)[A-Z][A-Z .]{1,20}:/g, '$1 ')
        .toLowerCase()
        .replace(APOSTROPHES, '')
        // Written without spaces: every character is a word.
        .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' $& ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter(Boolean);
}

/** Subtitle lines as one row of words that know their line. */
function cueWords(cues) {
    const words = [];
    cues.forEach((cue, index) => tokens(cue.text).forEach((word, place) => words.push({ word, cue: index, place })));
    return words;
}

/**
 * Recognised words ({ text, start, end } in seconds of the video), split like
 * the subtitles. Over music and laughter the recogniser writes "[music
 * playing]" or says one line forty times; neither was said.
 */
function heardWords(chunks) {
    const words = [];
    let bracket = false;
    for (const { text, start, end } of chunks) {
        const inside = bracket || /^\s*[[(]/.test(text);
        bracket = inside && !/[\])]/.test(text);
        if (inside) continue;
        tokens(text).forEach((word) => words.push({ word, start, end }));
    }
    const LOOP = 3;
    const counts = new Map();
    return words.filter((_, i) => {
        const run = words.slice(Math.max(0, i - LOOP + 1), i + 1).map(({ word }) => word).join(' ');
        const count = (counts.get(run) || 0) + 1;
        counts.set(run, count);
        return i < LOOP - 1 || count <= 2;
    });
}

const alike = (a, b) => a === b ? 2 : (a.length > 3 && b.length > 3 && a.slice(0, 4) === b.slice(0, 4)) ? 1 : -1;

/**
 * The best run of heard words in the subtitle words, in order, allowing
 * words missed or misheard on either side (Smith-Waterman).
 *
 * @returns {Array<[number, number]>} pairs of indexes, exact matches only
 */
function lineUp(heard, said) {
    const GAP = -0.6;
    const width = said.length + 1;
    const score = new Float32Array((heard.length + 1) * width);
    const from = new Uint8Array((heard.length + 1) * width);
    let best = 0;
    let at = 0;
    for (let i = 1; i <= heard.length; i++) {
        for (let j = 1; j <= said.length; j++) {
            const cell = i * width + j;
            const diagonal = score[cell - width - 1] + alike(heard[i - 1].word, said[j - 1].word);
            const up = score[cell - width] + GAP;
            const left = score[cell - 1] + GAP;
            let value = 0;
            if (diagonal > value) { value = diagonal; from[cell] = 1; }
            if (up > value) { value = up; from[cell] = 2; }
            if (left > value) { value = left; from[cell] = 3; }
            score[cell] = value;
            if (value > best) { best = value; at = cell; }
        }
    }
    const pairs = [];
    while (score[at] > 0) {
        const i = Math.floor(at / width);
        const j = at % width;
        if (from[at] === 1) {
            if (heard[i - 1].word === said[j - 1].word) pairs.push([i - 1, j - 1]);
            at -= width + 1;
        } else if (from[at] === 2) at -= width;
        else at -= 1;
    }
    return pairs.reverse();
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// How long a word can take to say. The recogniser stretches the first word
// after a pause back over it (over the laugh, in a sitcom), up to two seconds
// early; where the word ends is right.
const wordSeconds = (word) => 0.12 + 0.05 * word.length;

// The value most samples agree on. Averages are no use here: errors all lie
// on one side.
const PEAK_MS = 250;
function peak(values, width = PEAK_MS) {
    let best = 0;
    let result = null;
    for (const centre of values) {
        let weight = 0;
        let sum = 0;
        for (const value of values) {
            const distance = (value - centre) / width;
            if (Math.abs(distance) >= 1) continue;
            const share = (1 - distance * distance) ** 2;
            weight += share;
            sum += share * value;
        }
        if (weight > best) { best = weight; result = sum / weight; }
    }
    return { value: result, weight: best };
}

/** Subtitles ready to be lined up; `cues` ({ start, end, text }, in ms) in order. */
function prepare(cues) {
    const sorted = [...cues].sort((a, b) => a.start - b.start);
    return { cues: sorted, words: cueWords(sorted) };
}

/**
 * Where one window of recognised speech belongs in the subtitles.
 *
 * @param {{ start: number, chunks: Array<{ text: string, start: number, end: number }> }} window -
 *   seconds of the video
 * @returns {{ start: number, heard: number, pairs: number, fits: boolean,
 *   samples: Array<{ cue: number, at: number, shift: number }> }} one sample per
 *   line whose first word was heard: how far it has to move, in ms
 */
function matchWindow({ cues, words }, window) {
    const heard = heardWords(window.chunks);
    const centre = window.start * 1000;
    const near = words.filter(({ cue }) => Math.abs(cues[cue].start - centre) < MAX_SHIFT_MS);
    const pairs = lineUp(heard, near);
    const fits = pairs.length >= MIN_PAIRS && pairs.length >= MIN_SHARE * heard.length;
    const samples = [];
    const known = new Set();
    if (fits) for (const [i, j] of pairs) {
        const { word, start, end } = heard[i];
        const { cue, place } = near[j];
        // A line whose first word was missed is timed from its second or third.
        if (place > 2 || known.has(cue) || start - window.start < EDGE_SECONDS) continue;
        known.add(cue);
        let lead = 0;
        for (let k = 1; k <= place; k++) lead += wordSeconds(near[j - k].word);
        const at = cues[cue].start;
        samples.push({ cue, at, shift: (Math.max(start, end - wordSeconds(word)) - lead) * 1000 - at });
    }
    return { start: window.start, heard: heard.length, pairs: pairs.length, fits, samples };
}

// Shifts this close are the same one.
const SAME_MS = 280;
// Lines it takes to believe in a stretch of its own: a few for an advert
// break's worth, more for a step that careless timing could also explain.
const MIN_LINES = 3;
const SMALL_STEP_MS = 700;
const SMALL_STEP_WEIGHT = 4.5;

// Samples in order, split where they move to another level and stay there.
function split(samples) {
    const whole = peak(samples.map(({ shift }) => shift));
    if (samples.length < 2 * MIN_LINES) return [{ samples, ...whole }];
    let best = null;
    for (let i = MIN_LINES; i <= samples.length - MIN_LINES; i++) {
        const left = peak(samples.slice(0, i).map(({ shift }) => shift));
        const right = peak(samples.slice(i).map(({ shift }) => shift));
        const step = Math.abs(left.value - right.value);
        const needed = step < SMALL_STEP_MS ? SMALL_STEP_WEIGHT : 1.8;
        if (step <= SAME_MS || left.weight < needed || right.weight < needed) continue;
        const weight = left.weight + right.weight;
        if (!best || weight > best.weight) best = { i, weight };
    }
    // Worth it only when both sides agree much better apart than together.
    if (!best || best.weight < whole.weight + 2) return [{ samples, ...whole }];
    return [...split(samples.slice(0, best.i)), ...split(samples.slice(best.i))];
}

// A file made for another frame rate runs steadily fast or slow: the shift
// grows by the same amount every minute, on top of the steps. The right rate
// is the one that leaves most neighbouring windows level with each other.
const MAX_RATE = 0.05;
const RATE_STEP = 0.0005;
function drift(matches) {
    if (matches.length < 4) return 0;
    const level = (rate) => {
        const levels = matches.map(({ samples }) => peak(samples.map(({ at, shift }) => shift - rate * at)));
        let score = levels.reduce((sum, { weight }, i) => sum + 0.5 * weight / matches[i].samples.length, 0);
        for (let i = 1; i < levels.length; i++) {
            const apart = Math.abs(levels[i].value - levels[i - 1].value) / 400;
            if (apart < 1) score += 1 - apart * apart;
        }
        return score;
    };
    const none = level(0);
    let best = { rate: 0, score: none };
    for (let rate = -MAX_RATE; rate <= MAX_RATE; rate += RATE_STEP) {
        const score = level(rate);
        if (score > best.score) best = { rate, score };
    }
    return best.score >= none + 1.5 + 0.1 * matches.length ? best.rate : 0;
}

// Where the shift changes between two lines: in the pause that can hold it.
// Moving the later lines earlier by 4 s takes a pause of at least 4 s, and an
// advert break is a long pause anyway.
const CLOSE_MS = 20000;
function breakBetween(cues, first, last, change) {
    let best = null;
    for (let i = first + 1; i <= last; i++) {
        const pause = cues[i].start - Math.max(cues[i - 1].end, cues[i - 1].start);
        if (pause + change < -300) continue;
        if (!best || pause > best.pause) best = { cue: i, pause };
    }
    if (!best) return { cue: last, pause: 0, sure: false };
    // Between lines this close it can only be a few lines off. Further apart,
    // the longest pause is just the likeliest: a quiet scene has one too.
    const close = cues[last].start - cues[first].start <= CLOSE_MS;
    let second = 0;
    for (let i = first + 1; i <= last; i++) {
        const pause = cues[i].start - cues[i - 1].end;
        if (i !== best.cue && pause + change >= -300) second = Math.max(second, pause);
    }
    return { ...best, sure: last - first <= 1 || (close && best.pause >= 2500 && best.pause >= 1.7 * second) };
}

/**
 * The shifts of a whole subtitle file from the windows lined up so far.
 *
 * @returns {{ rate: number, stretches: Array<{ cue: number, from: number, shift: number, lines: number }>,
 *   doubts: Array<{ from: number, to: number, guess?: number, inwards?: number }>, windows: number, share: number, steady: number } | null}
 *   the shift of a line at `at` is its stretch's `shift` + rate * at. `doubts`
 *   are parts of the video, in seconds, to listen to for where a change falls,
 *   `guess` first;
 *   at an end of the video, `inwards` is the way to go on when nothing is said there.
 */
function buildTimeline({ cues }, matches) {
    const useful = matches.filter(({ fits, samples }) => fits && samples.length > 0).sort((a, b) => a.start - b.start);
    if (useful.length === 0) return null;
    const rate = drift(useful.filter(({ samples }) => samples.length >= MIN_LINES));
    const samples = useful.flatMap((match) => match.samples)
        .map((sample) => ({ ...sample, shift: sample.shift - rate * sample.at }))
        .sort((a, b) => a.at - b.at);
    const parts = split(samples).filter(({ weight }) => weight >= 1.5);
    if (parts.length === 0) return null;
    const joined = [];
    for (const part of parts) {
        const last = joined[joined.length - 1];
        if (last && Math.abs(last.value - part.value) <= SAME_MS) {
            last.samples = [...last.samples, ...part.samples];
            Object.assign(last, peak(last.samples.map(({ shift }) => shift)));
        } else joined.push({ ...part });
    }
    const doubts = [];
    const stretches = joined.map((part, i) => {
        const stretch = { cue: 0, from: -Infinity, shift: part.value, lines: part.samples.length };
        if (i === 0) return stretch;
        const before = joined[i - 1];
        const near = (sample, value) => Math.abs(sample.shift - value) <= SAME_MS;
        const last = [...before.samples].reverse().find((sample) => near(sample, before.value)) || before.samples[before.samples.length - 1];
        const first = part.samples.find((sample) => near(sample, part.value)) || part.samples[0];
        const found = breakBetween(cues, last.cue, first.cue, part.value - before.value);
        if (!found.sure) doubts.push({
            from: (cues[last.cue].start + before.value + rate * cues[last.cue].start) / 1000,
            to: (cues[first.cue].start + part.value + rate * cues[first.cue].start) / 1000,
            // Lines on both sides of the pause tell at once.
            guess: (cues[found.cue].start - found.pause / 2 + before.value + rate * cues[found.cue].start) / 1000,
        });
        return { ...stretch, cue: found.cue, from: cues[found.cue].start };
    });
    // The first and last scenes are short and off by their own amount: neither
    // is known until a few of its lines were heard.
    const edges = 45000;
    const known = samples.filter(({ at, shift }) => Math.abs(shift + rate * at - shiftOf({ rate, stretches }, at)) <= SAME_MS);
    const [first, last] = [cues[0], cues[cues.length - 1]];
    const video = (at) => (at + shiftOf({ rate, stretches }, at)) / 1000;
    if (known.filter(({ at }) => at < first.start + edges).length < MIN_LINES) doubts.push({ from: video(first.start) - 2, to: video(first.start + edges), inwards: 1 });
    if (known.filter(({ at }) => at > last.start - edges).length < MIN_LINES) doubts.push({ from: video(last.start - edges), to: video(last.end) + 2, inwards: -1 });
    const heard = matches.reduce((sum, match) => sum + match.heard, 0);
    const paired = matches.reduce((sum, match) => sum + (match.fits ? match.pairs : 0), 0);
    const timeline = { rate, stretches, doubts, windows: useful.length, share: heard > 0 ? paired / heard : 0 };
    // How closely the lines keep to it: careless files wander by half a second.
    const errors = useful.flatMap((match) => match.samples).map(({ at, shift }) => Math.abs(shift - shiftOf(timeline, at)));
    timeline.steady = errors.reduce((sum, error) => sum + Math.max(0, 1 - (error / 350) ** 2), 0) / errors.length;
    return timeline;
}

/** How far the line at `at` (ms in the subtitle file) has to move, in ms. */
function shiftOf(timeline, at) {
    let stretch = timeline.stretches[0];
    for (const next of timeline.stretches) if (at >= next.from) stretch = next;
    return stretch.shift + timeline.rate * at;
}

// The new shift is in place this long before the first line that needs it.
const AHEAD_MS = 1500;

/**
 * A timeline in the video's time, to follow while it plays: from `at` on (ms),
 * lines move by `shift`, plus `rate` for every ms into the subtitles. Each
 * change falls in the pause between two lines.
 *
 * @returns {Array<{ at: number, shift: number, rate: number }>}
 */
function playbackPlan({ cues }, timeline) {
    const { rate, stretches } = timeline;
    return stretches.map(({ cue, shift }, i) => {
        if (i === 0) return { at: 0, shift, rate };
        const line = cues[cue].start + shift + rate * cues[cue].start;
        const { end } = cues[cue - 1];
        const over = end + stretches[i - 1].shift + rate * end;
        return { at: Math.round(over < line ? Math.max(over, line - AHEAD_MS) : line - 50), shift, rate };
    });
}

/** The subtitle delay, in ms, for a moment of the video. */
function delayAt(plan, time) {
    let step = plan[0];
    for (const next of plan) if (time >= next.at) step = next;
    const at = (time - step.shift) / (1 + step.rate);
    return Math.round(step.shift + step.rate * at);
}

/**
 * Of several files for one video, the one to show: among those whose text is
 * what is said, the one timed with the most care, and in the fewest pieces.
 *
 * @param {Array<object | null>} timelines
 * @param {number} [current] - the one on screen, kept unless another is clearly better
 * @returns {number} its index, or -1
 */
const KEEP = 0.04;
function bestTimeline(timelines, current = -1) {
    const text = Math.max(0, ...timelines.map((timeline) => timeline ? timeline.share : 0));
    let best = -1;
    let score = 0;
    timelines.forEach((timeline, i) => {
        if (!timeline || timeline.share < 0.85 * text) return;
        const value = timeline.steady * (0.5 + 0.5 * timeline.share / text) - 0.01 * (timeline.stretches.length - 1) - (timeline.rate ? 0.03 : 0) + (i === current ? KEEP : 0);
        if (value > score) { score = value; best = i; }
    });
    return best;
}

/** Where to listen, in seconds: both ends (short scenes, off by their own amount) and evenly between. */
function spreadWindows(cues, count, seconds) {
    if (cues.length === 0) return [];
    const first = Math.max(0, cues[0].start / 1000 - 1);
    const last = Math.max(first, cues[cues.length - 1].end / 1000 - seconds);
    if (last - first < seconds || count < 2) return [first];
    return Array.from({ length: count }, (_, i) => first + (last - first) * i / (count - 1));
}

module.exports = { tokens, cueWords, heardWords, lineUp, median, peak, prepare, matchWindow, buildTimeline, shiftOf, bestTimeline, spreadWindows, playbackPlan, delayAt };

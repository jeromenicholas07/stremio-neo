// Pictures from across the whole film, to see what kind of copy it is. The
// streaming server cuts them out of the file (/thumb.jpg), whether it is being
// played or not.

const { measure } = require('./look');
const { fitGrade } = require('./grade');
const { resolveMediaUrl, getFetchBase } = require('../subtitleSync/audioExtractor');
const { sizeOf } = require('../skipSegments/neighbours');

const SAMPLES = 24;
// Not the logos at the start, nor the credits.
const FROM = 0.03;
const TO = 0.91;
// Read at once. On a debrid link one takes up to 10 s, nearly all of it
// waiting, so a few together take hardly longer than one; with a film playing
// they share its connection.
const LANES_PLAYING = 2;
const LANES_ALONE = 4;
// This many spots in a row that cannot be read: it is the file.
const HOPELESS = 6;
// What is kept of each: the colors, the whole picture for the screen's
// outline, and its middle at full size for how soft it is.
const COLORS_WIDTH = 240;
const WHOLE_WIDTH = 960;
const DETAIL = { width: 1920, height: 1080 };
const DETAIL_EVERY = 2; // pictures; they are large
const READ_TIMEOUT_MS = 45000;
// Newer codecs make as good a picture of fewer bits.
const NEWER_CODEC = /x265|h\.?265|hevc|av1/i;
const NEWER_CODEC_WORTH = 1.6;

const samplePoints = (duration) => Array.from({ length: SAMPLES }, (_, i) => Math.round(duration * (FROM + (TO - FROM) * (i / (SAMPLES - 1)))));

/**
 * @param {number} duration - seconds
 * @param {(at: number, signal: AbortSignal) => Promise<object>} read - the picture at a time
 * @param {{ signal: AbortSignal, lanes?: number, have?: Map<number, object>,
 *   onProgress?: (done: number, total: number) => void }} options - `have`:
 *   pictures by number, from an earlier try; new ones are added to it
 * @returns {Promise<object[] | null>} the pictures that could be read, null if stopped
 */
async function sampleFilm(duration, read, { signal, lanes = LANES_PLAYING, have = new Map(), onProgress = () => { /* nobody looks */ } }) {
    const points = samplePoints(duration);
    const left = points.map((at, index) => ({ at, index })).filter(({ index }) => !have.has(index));
    let done = points.length - left.length;
    let missed = 0;
    onProgress(done, points.length);
    await Promise.all(Array.from({ length: lanes }, async () => {
        while (left.length > 0 && !signal.aborted && missed < HOPELESS) {
            const { at, index } = left.shift();
            try {
                have.set(index, await read(at, signal));
                missed = 0;
            } catch { // a slow or broken spot: the others are enough
                missed++;
            }
            if (signal.aborted) return;
            onProgress(++done, points.length);
        }
    }));
    return signal.aborted ? null : Array.from(have.keys()).sort((x, y) => x - y).map((index) => have.get(index));
}

/**
 * Reads pictures from a stream as the streaming server sees it.
 *
 * @returns {Promise<(at: number, signal?: AbortSignal) => Promise<{ width: number, height: number, colors: object, whole: object, detail: object | null }>>}
 */
async function pictureReader(streamingServerUrl, stream) {
    const { url } = await resolveMediaUrl(streamingServerUrl, stream);
    const base = getFetchBase(streamingServerUrl);
    let pictures = 0;
    const draw = (bitmap, width, height, from) => {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, ...from, 0, 0, width, height);
        return context.getImageData(0, 0, width, height);
    };
    return async (at, signal) => {
        const controller = new AbortController();
        const stop = () => controller.abort();
        const timer = setTimeout(stop, READ_TIMEOUT_MS);
        if (signal) signal.addEventListener('abort', stop);
        try {
            const response = await fetch(`${base}/thumb.jpg?from=${encodeURIComponent(url)}&at=${at}`, { signal: controller.signal });
            if (!response.ok) throw new Error(`no picture: ${response.status}`);
            const bitmap = await createImageBitmap(await response.blob());
            const { width, height } = bitmap;
            const all = [0, 0, width, height];
            const shrunk = (to) => draw(bitmap, Math.min(to, width), Math.max(2, Math.round(Math.min(to, width) * height / width)), all);
            const w = Math.min(DETAIL.width, width);
            const h = Math.min(DETAIL.height, height);
            const detail = pictures++ % DETAIL_EVERY === 0 ? draw(bitmap, w, h, [Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h]) : null;
            const picture = { width, height, colors: shrunk(COLORS_WIDTH), whole: shrunk(WHOLE_WIDTH), detail };
            bitmap.close();
            return picture;
        } finally {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', stop);
        }
    };
}

/**
 * How long a copy is, read from the file: in seconds, or null when it cannot
 * be told.
 */
async function copyLength(stream, { streamingServerUrl, signal }) {
    const { url } = await resolveMediaUrl(streamingServerUrl, stream);
    const response = await fetch(`${getFetchBase(streamingServerUrl)}/probe?url=${encodeURIComponent(url)}`, { signal });
    const info = response.ok ? await response.json() : null;
    return info && Number.isFinite(info.duration) ? info.duration / 1000 : null;
}

/**
 * What the pictures say about the copy: its look (look.js) and the color
 * correction (grade.js), or null when there are too few to tell.
 */
function study(pictures, bitrate) {
    if (pictures.length === 0) return null;
    const { width, height } = pictures[0];
    const same = pictures.filter((picture) => picture.width === width && picture.height === height);
    const look = measure({ width, height, bitrate, details: same.map(({ detail }) => detail).filter(Boolean), wholes: same.map(({ whole }) => whole) });
    const grade = fitGrade(same.map(({ colors }) => colors), look.screen, look.need);
    return grade === null ? null : { grade, look };
}

function bitrateOf(stream, seconds) {
    const size = sizeOf(stream);
    const hints = stream.behaviorHints || {};
    return size ? size * 8 / seconds * (NEWER_CODEC.test(`${hints.filename || ''} ${stream.name || ''}`) ? NEWER_CODEC_WORTH : 1) : null;
}

// The pictures of the copy last stopped halfway: started ahead of time, it is
// finished by the player, or the other way round. One copy's, as they are large.
let halfway = { key: null, pictures: new Map() };

/**
 * Looks at a copy and says what it needs.
 *
 * @param {{ streamingServerUrl: string, stream: object, key: string, seconds: number,
 *   signal: AbortSignal, playing?: boolean, onProgress?: Function }} copy - `key`:
 *   what its study is kept under (settings.js)
 * @returns {Promise<{ grade: object, look: object } | null>} null when stopped,
 *   or when too little of it could be read
 */
async function studyCopy({ streamingServerUrl, stream, key, seconds, signal, playing = false, onProgress }) {
    if (halfway.key !== key) halfway = { key, pictures: new Map() };
    const { pictures } = halfway;
    const read = await pictureReader(streamingServerUrl, stream);
    const found = await sampleFilm(seconds, read, { signal, lanes: playing ? LANES_PLAYING : LANES_ALONE, have: pictures, onProgress });
    if (found === null) return null;
    if (halfway.pictures === pictures) halfway = { key: null, pictures: new Map() };
    return study(found, bitrateOf(stream, seconds));
}

module.exports = { samplePoints, sampleFilm, pictureReader, copyLength, study, studyCopy };

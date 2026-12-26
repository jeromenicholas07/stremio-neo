// Pictures from across the whole film, to see what kind of copy it is. The
// streaming server cuts them out of the file being played (/thumb.jpg).

const { measure } = require('./look');
const { fitGrade } = require('./grade');
const { resolveMediaUrl, getFetchBase } = require('../subtitleSync/audioExtractor');

const SAMPLES = 24;
// Not the logos at the start, nor the credits.
const FROM = 0.03;
const TO = 0.91;
// The reads share the connection with the player.
const LANES = 2;
// What is kept of each: the colors, the whole picture for the screen's
// outline, and its middle at full size for how soft it is.
const COLORS_WIDTH = 240;
const WHOLE_WIDTH = 960;
const DETAIL = { width: 1920, height: 1080 };
const DETAIL_EVERY = 2; // pictures; they are large
const READ_TIMEOUT_MS = 45000;

const samplePoints = (duration) => Array.from({ length: SAMPLES }, (_, i) => Math.round(duration * (FROM + (TO - FROM) * (i / (SAMPLES - 1)))));

/**
 * @param {number} duration - seconds
 * @param {(at: number) => Promise<object>} read - the picture at a time
 * @param {{ cancelled: boolean }} token
 * @returns {Promise<object[]>} the pictures that could be read, none if cancelled
 */
async function sampleFilm(duration, read, token) {
    const points = samplePoints(duration);
    const found = [];
    let next = 0;
    await Promise.all(Array.from({ length: LANES }, async () => {
        while (next < points.length && !token.cancelled) {
            const at = points[next++];
            try {
                found.push(await read(at));
            } catch { /* a slow or broken spot: the others are enough */ }
        }
    }));
    return token.cancelled ? [] : found;
}

/**
 * Reads pictures from a stream as the streaming server sees it.
 *
 * @returns {Promise<(at: number) => Promise<{ width: number, height: number, colors: object, whole: object, detail: object | null }>>}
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
    return async (at) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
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
        }
    };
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

module.exports = { samplePoints, sampleFilm, pictureReader, study };

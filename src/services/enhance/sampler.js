// Small pictures from across the whole film, for its color correction. The
// streaming server cuts them out of the file being played (/thumb.jpg).

const { resolveMediaUrl, getFetchBase } = require('../subtitleSync/audioExtractor');

const SAMPLES = 24;
// Not the logos at the start, nor the credits.
const FROM = 0.03;
const TO = 0.91;
// The reads share the connection with the player.
const LANES = 2;
const WIDTH = 240;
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
 * @returns {Promise<(at: number) => Promise<{ data: Uint8ClampedArray, width: number, height: number }>>}
 */
async function pictureReader(streamingServerUrl, stream) {
    const { url } = await resolveMediaUrl(streamingServerUrl, stream);
    const base = getFetchBase(streamingServerUrl);
    let size = null;
    return async (at) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
        try {
            const response = await fetch(`${base}/thumb.jpg?from=${encodeURIComponent(url)}&at=${at}`, { signal: controller.signal });
            if (!response.ok) throw new Error(`no picture: ${response.status}`);
            const bitmap = await createImageBitmap(await response.blob());
            size = size || { width: WIDTH, height: Math.max(2, Math.round(WIDTH * bitmap.height / bitmap.width)) };
            const canvas = new OffscreenCanvas(size.width, size.height);
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.imageSmoothingQuality = 'high';
            context.drawImage(bitmap, 0, 0, size.width, size.height);
            bitmap.close();
            return context.getImageData(0, 0, size.width, size.height);
        } finally {
            clearTimeout(timer);
        }
    };
}

module.exports = { samplePoints, sampleFilm, pictureReader };

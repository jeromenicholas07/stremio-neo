// What kind of copy a downloaded film is, before the AI starts on it: its colors
// (grade.js), how soft it is and where the cinema's screen sits in it (look.js),
// from samples across the whole film. Also what the worker needs to know about
// the video itself: its rate, its size, its black bars. A clean film that is only
// made larger needs no more than the last (`planUpscale`).

const { spawn } = require('child_process');
const fsp = require('fs/promises');

const { fitGrade } = require('./grade');
const { measure } = require('./look');

const SAMPLES = 24;
const FROM = 0.03;
const TO = 0.91;
const LANES = 3;
const COLORS_WIDTH = 240;
const WHOLE_WIDTH = 960;
const DETAIL = { width: 1920, height: 1080 };
const DETAIL_EVERY = 2;
const NEWER_CODEC = /hevc|av1|vp9/i;
const NEWER_CODEC_WORTH = 1.6;
const PROBE_MS = 60000;
const PICTURE_MS = 60000;

// The AI smooths noise away itself: before it, only a third of what a filter
// alone would need. More, and there was less true detail in what came out.
const SOFTEN = 0.35;
// The picture is worked on at this size, whatever its shape.
const WIDTH = 1920;
const PIXELS = 1920 * 1080;
// 50 or 60 pictures a second in such a copy are the film's own, shown twice
// or more, and would only take twice as long.
const MOST_RATE = 31;
// A clean film has what it says it has.
const MOST_RATE_CLEAN = 61;
// What a clean film is made larger to: 4K, but no more than four times itself,
// and nothing that is nearly there.
const LARGE = { width: 3840, height: 2160 };
const MOST_LARGER = 4;
const LEAST_LARGER = 1.4;
const INTERLACED = /^(tt|bb|tb|bt)$/;

class StudyError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

function run(program, args, { signal, timeoutMs, maxBytes }) {
    return new Promise((resolve, reject) => {
        const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        const chunks = [];
        let size = 0;
        let failure = null;
        const stop = (code) => {
            failure = failure || new StudyError(code);
            child.kill();
        };
        const timer = setTimeout(() => stop('unreadable'), timeoutMs);
        const onAbort = () => stop('stopped');
        if (signal) {
            if (signal.aborted) onAbort();
            signal.addEventListener('abort', onAbort);
        }
        child.stdout.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) stop('unreadable');
            else chunks.push(chunk);
        });
        const end = (code) => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            if (failure) reject(failure);
            else if (code !== 0) reject(new StudyError('unreadable'));
            else resolve(Buffer.concat(chunks));
        };
        child.on('error', () => end(-1));
        child.on('close', end);
    });
}

const ratio = (text) => {
    const [over, under = '1'] = String(text || '').split('/');
    const value = Number(over) / Number(under);
    return Number.isFinite(value) && value > 0 ? value : null;
};

/** What the file says about its video. */
async function probe({ ffprobe, file, signal }) {
    const text = await run(ffprobe, [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=codec_name,width,height,sample_aspect_ratio,field_order,avg_frame_rate,r_frame_rate,color_space,color_transfer,start_time,duration:stream_disposition=attached_pic:format=duration,start_time',
        '-of', 'json', file,
    ], { signal, timeoutMs: PROBE_MS, maxBytes: 1024 * 1024 });
    let info;
    try { info = JSON.parse(text.toString('utf8')); } catch { throw new StudyError('unreadable'); }
    const video = (info.streams || [])[0];
    const format = info.format || {};
    const seconds = Number((video && video.duration) || format.duration);
    if (!video || !(video.width > 0) || !(video.height > 0) || !(seconds > 0)) throw new StudyError('unreadable');
    return { ...video, seconds, late: (Number(video.start_time) || 0) - (Number(format.start_time) || 0) };
}

/** The rate to work at, as ffmpeg writes it, and as a number. */
function rateOf({ avg_frame_rate: average, r_frame_rate: base }, most = MOST_RATE) {
    const known = ratio(average) !== null ? average : base;
    let value = ratio(known) || 24;
    let [over, under = 1] = (ratio(known) ? known : '24').split('/').map(Number);
    while (value > most) {
        value /= 2;
        under *= 2;
    }
    return { fps: under === 1 ? String(over) : `${over}/${under}`, rate: value };
}

// Averaged down, as the page's canvas does.
function shrink({ data, width, height }, to) {
    if (width <= to) return { data, width, height };
    const w = to;
    const h = Math.max(2, Math.round(to * height / width));
    const small = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        const [y0, y1] = [Math.floor(y * height / h), Math.floor((y + 1) * height / h)];
        for (let x = 0; x < w; x++) {
            const [x0, x1] = [Math.floor(x * width / w), Math.floor((x + 1) * width / w)];
            let r = 0;
            let g = 0;
            let b = 0;
            for (let j = y0; j < y1; j++) {
                for (let i = x0; i < x1; i++) {
                    const at = (j * width + i) * 4;
                    r += data[at];
                    g += data[at + 1];
                    b += data[at + 2];
                }
            }
            const count = (y1 - y0) * (x1 - x0);
            small.set([r / count, g / count, b / count, 255], (y * w + x) * 4);
        }
    }
    return { data: small, width: w, height: h };
}

function middle({ data, width, height }) {
    const w = Math.min(DETAIL.width, width);
    const h = Math.min(DETAIL.height, height);
    if (w === width && h === height) return { data, width, height };
    const [left, top] = [(width - w) >> 1, (height - h) >> 1];
    const cut = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) cut.set(data.subarray(((y + top) * width + left) * 4, ((y + top) * width + left + w) * 4), y * w * 4);
    return { data: cut, width: w, height: h };
}

async function picturesOf({ ffmpeg, file, width, height, seconds, signal, onProgress }) {
    const points = Array.from({ length: SAMPLES }, (_, i) => seconds * (FROM + (TO - FROM) * (i / (SAMPLES - 1))));
    const found = new Array(SAMPLES).fill(null);
    let next = 0;
    let done = 0;
    await Promise.all(Array.from({ length: LANES }, async () => {
        while (next < SAMPLES) {
            const index = next++;
            try {
                const raw = await run(ffmpeg, [
                    '-nostdin', '-loglevel', 'error', '-threads', '2', '-ss', points[index].toFixed(3), '-i', file, '-map', '0:v:0', '-frames:v', '1',
                    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-',
                ], { signal, timeoutMs: PICTURE_MS, maxBytes: width * height * 4 });
                if (raw.length === width * height * 4) {
                    const full = { data: new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.length), width, height };
                    found[index] = { colors: shrink(full, COLORS_WIDTH), whole: shrink(full, WHOLE_WIDTH), detail: index % DETAIL_EVERY === 0 ? middle(full) : null };
                }
            } catch (error) {
                if (error.code === 'stopped') throw error;
                // A damaged spot: the others are enough.
            }
            onProgress(++done / SAMPLES);
        }
    }));
    return found.filter(Boolean);
}

// The picture without its bars, in the video's own pixels, or null when it has
// none. A camera makes them dark grey, not black, and more so in dark scenes:
// what they are is flat and empty, in every picture. Subtitles printed into a
// bar are not, and then the bar stays.
const BAR_LIGHT = 0.3; // at most, on average
const BAR_ROUGH = 0.035; // how much a line of it varies
const MOST_BAR = 0.3; // of the picture, on one side
const LEAST_BAR = 0.012;
const ODD = 0.05; // of the pictures may say otherwise: a flash, a damaged one

function barsOf(wholes, across) {
    const { width, height } = wholes[0];
    const [lines, length] = across ? [width, height] : [height, width];
    const empty = new Uint16Array(lines);
    for (const { data } of wholes) {
        for (let line = 0; line < lines; line++) {
            let sum = 0;
            let squares = 0;
            for (let i = 0; i < length; i++) {
                const at = (across ? i * width + line : line * width + i) * 4;
                const light = (data[at] + data[at + 1] + data[at + 2]) / 765;
                sum += light;
                squares += light * light;
            }
            const mean = sum / length;
            if (mean < BAR_LIGHT && Math.sqrt(Math.max(0, squares / length - mean * mean)) < BAR_ROUGH) empty[line]++;
        }
    }
    const enough = wholes.length * (1 - ODD);
    const most = Math.floor(lines * MOST_BAR);
    let from = 0;
    let to = lines;
    while (from < most && empty[from] >= enough) from++;
    while (lines - to < most && empty[to - 1] >= enough) to--;
    // The line where bar and picture meet is some of both and goes too. Not one
    // that is empty now and then: that is where subtitles are.
    const both = (line) => (empty[line] < wholes.length * 0.2 ? 1 : 0);
    return [from > lines * LEAST_BAR ? (from + both(from)) / lines : 0, lines - to > lines * LEAST_BAR ? (to - both(to - 1)) / lines : 1];
}

function cropOf(wholes, { width, height }) {
    const [top, bottom] = barsOf(wholes, false);
    const [left, right] = barsOf(wholes, true);
    if (left === 0 && top === 0 && right === 1 && bottom === 1) return null;
    const even = (value) => 2 * Math.round(value / 2);
    const x = even(left * width);
    const y = even(top * height);
    const crop = { x, y, w: Math.min(width - x, even((right - left) * width)), h: Math.min(height - y, even((bottom - top) * height)) };
    return crop.w >= 160 && crop.h >= 90 ? crop : null;
}

const matrixOf = ({ color_space: space, width, height }) => (space === 'bt2020nc' ? 'bt2020'
    : /470|601|170m|fcc/.test(space || '') || (!/bt709/.test(space || '') && width < 1280 && height < 720) ? 'bt601' : 'bt709');
const isHdr = ({ color_transfer: transfer }) => /smpte2084|arib-std-b67/.test(transfer || '');

/** The size the picture is worked on in: 1920 wide, less where it is tall. */
function sizeFor(aspect) {
    const width = 16 * Math.round(Math.min(WIDTH, Math.sqrt(PIXELS * aspect)) / 16);
    return { width, height: 2 * Math.round(width / aspect / 2) };
}

/**
 * @param {{ ffmpeg: string, ffprobe: string, file: string, signal?: AbortSignal,
 *   onProgress?: (share: number) => void }} copy
 * @returns {Promise<object>} what the worker's job says about the film.
 *   Fails with a StudyError: 'unreadable', 'hdr' or 'stopped'.
 */
async function studyFile({ ffmpeg, ffprobe, file, signal, onProgress = () => { /* nobody looks */ } }) {
    const video = await probe({ ffprobe, file, signal });
    if (isHdr(video)) throw new StudyError('hdr');
    const { width, height, seconds } = video;
    const pictures = await picturesOf({ ffmpeg, file, width, height, seconds, signal, onProgress });
    if (pictures.length < SAMPLES / 3) throw new StudyError('unreadable');
    const { size } = await fsp.stat(file);
    const wholes = pictures.map(({ whole }) => whole);
    const look = measure({
        width, height, wholes,
        bitrate: size * 8 / seconds * (NEWER_CODEC.test(video.codec_name) ? NEWER_CODEC_WORTH : 1),
        details: pictures.map(({ detail }) => detail).filter(Boolean),
    });
    const grade = fitGrade(pictures.map(({ colors }) => colors), look.screen, look.need);
    // A filmed screen is cut out by the worker itself, bars and all.
    const crop = look.screen ? null : cropOf(wholes, { width, height });
    const { fps, rate } = rateOf(video);
    const shown = crop ? { width: crop.w, height: crop.h } : { width, height };
    return {
        source: { width, height },
        seconds, fps, rate,
        frames: Math.round(seconds * rate),
        late: video.late,
        matrix: matrixOf(video),
        crop,
        ...sizeFor(look.screen ? look.screen.aspect : shown.width / shown.height),
        need: SOFTEN * look.need,
        study: { grade, look },
    };
}

/**
 * The size a clean film is taken in (`from`, with square pixels) and made to;
 * null when it is as good as 4K already.
 */
function largerSize({ width, height, sample_aspect_ratio: shape }) {
    const even = (value) => 2 * Math.round(value / 2);
    const pixel = ratio(String(shape || '').replace(':', '/')) || 1;
    // Never narrower than it is: pixels that stand tall are spread upwards.
    const from = pixel >= 1 ? { width: even(width * pixel), height: even(height) } : { width: even(width), height: even(height / pixel) };
    const times = Math.min(MOST_LARGER, LARGE.width / from.width, LARGE.height / from.height);
    return times < LEAST_LARGER ? null : { from, width: even(from.width * times), height: even(from.height * times) };
}

/**
 * What the worker's job says about a clean film that is made larger. Nothing is
 * cut off or corrected: bars, colors and light stay what they are.
 * Fails with a StudyError: 'unreadable', 'hdr', 'sharp' or 'stopped'.
 */
async function planUpscale({ ffprobe, file, signal }) {
    const video = await probe({ ffprobe, file, signal });
    if (isHdr(video)) throw new StudyError('hdr');
    const size = largerSize(video);
    if (size === null) throw new StudyError('sharp');
    const { fps, rate } = rateOf(video, MOST_RATE_CLEAN);
    return {
        source: { width: video.width, height: video.height },
        seconds: video.seconds, fps, rate,
        frames: Math.round(video.seconds * rate),
        late: video.late,
        matrix: matrixOf(video),
        interlaced: INTERLACED.test(video.field_order || ''),
        crop: null, need: 0, study: null,
        ...size,
    };
}

module.exports = { studyFile, planUpscale, largerSize, probe, rateOf, cropOf, sizeFor, StudyError };

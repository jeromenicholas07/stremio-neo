// The color correction of a poor copy, from small pictures taken across the
// whole film: what its black, white and grey have become, and how much of the
// color is left. A camera pointed at a screen changes every scene the same way
// (lifted blacks, a tint, faded colors) while a film's own scenes differ, so
// each number is taken over all of the samples, never from one scene, and a
// tint only as far as every scene has it: a golden film stays golden.
//
// Checked on made-up copies of two films, one of them golden throughout, and
// on real phone recordings of a screen, whose true black and white were known
// from what else was on that screen.

// Fewer samples than this say too little about the film.
const MIN_SAMPLES = 8;
const PIXELS_PER_SAMPLE = 6000;
// A frame's darkest and brightest, away from single odd pixels...
const DARKEST = 0.007;
const BRIGHTEST = 0.993;
// ...and which of the frames show the film's black and its white.
const BLACK_FRAMES = 0.15;
// Not every film has a true black in it: taken for one, its shadows were lost.
const BLACK_SHARE = 0.85;
const WHITE_FRAMES = 0.88;
const MIN_RANGE = 0.25;
// Greys are looked for in the middle tones, among the least colored pixels.
const GREY_FROM = 0.12;
const GREY_TO = 0.85;
// A tint is the camera's when all but this share of the scenes have it.
const SHARED = 0.25;
// How bright a film's middle usually is, and how far to go towards it. A
// brighter one is the film's own: darkened as far as a dark one is brightened,
// real recordings came out a third too dark. Only where the white has run out
// is it the camera that let in too much light.
const MIDDLE = 0.27;
const BRIGHTEN = 0.7;
const DARKEN_BLOWN = 0.9;
// The color left, relative to brightness: 0.155 in the clean film, 0.08 in
// washed-out copies. Under MONOCHROME there is none to bring back.
const FULL_COLOR = 0.155;
const MONOCHROME = 0.02;
const MOST_SATURATION = 1.25; // a dull film looks the same as a faded one
// Darker than this along a whole edge, in every sample: a black bar.
const BAR = 0.05;
const MOST_BAR = 0.3;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function quantile(values, share) {
    const sorted = Float64Array.from(values).sort();
    const at = share * (sorted.length - 1);
    const low = Math.floor(at);
    return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

/**
 * The picture without the black bars around it: they are blacker than the
 * film's own black in a washed-out copy, and would hide it.
 *
 * @param {Array<{ data: Uint8ClampedArray, width: number, height: number }>} samples - RGBA pictures of one size
 */
function trimBars(samples) {
    const { width, height } = samples[0];
    const rows = new Float64Array(height);
    const columns = new Float64Array(width);
    for (const { data } of samples) {
        const row = new Float64Array(height);
        const column = new Float64Array(width);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const at = (y * width + x) * 4;
                const light = Math.max(data[at], data[at + 1], data[at + 2]) / 255;
                row[y] += light / width;
                column[x] += light / height;
            }
        }
        // Whole lines, on average: compression leaves odd bright spots in a bar.
        row.forEach((light, y) => { rows[y] = Math.max(rows[y], light); });
        column.forEach((light, x) => { columns[x] = Math.max(columns[x], light); });
    }
    const dark = (line) => {
        const most = Math.floor(line.length * MOST_BAR);
        let from = 0;
        let to = line.length;
        while (from < most && line[from] < BAR) from++;
        while (line.length - to < most && line[to - 1] < BAR) to--;
        // The line where bar and picture meet is some of both.
        return [from > 0 ? from + 1 : 0, to < line.length ? to - 1 : to];
    };
    const [top, bottom] = dark(rows);
    const [left, right] = dark(columns);
    return { left, top, right, bottom };
}

// The upright part of a filmed screen (look.js), in a sample's pixels.
function insideScreen({ corners }, { width, height }) {
    const [topLeft, topRight, bottomRight, bottomLeft] = corners;
    return {
        left: Math.ceil(Math.max(topLeft[0], bottomLeft[0]) * width) + 1,
        right: Math.floor(Math.min(topRight[0], bottomRight[0]) * width) - 1,
        top: Math.ceil(Math.max(topLeft[1], topRight[1]) * height) + 1,
        bottom: Math.floor(Math.min(bottomLeft[1], bottomRight[1]) * height) - 1,
    };
}

// A sample's pixels as rows of [r, g, b], 0 to 1.
function pixels({ data, width }, { left, top, right, bottom }) {
    const total = (right - left) * (bottom - top);
    const step = Math.max(1, Math.floor(total / PIXELS_PER_SAMPLE));
    const list = [];
    for (let i = 0; i < total; i += step) {
        const at = ((top + Math.floor(i / (right - left))) * width + left + (i % (right - left))) * 4;
        list.push([data[at] / 255, data[at + 1] / 255, data[at + 2] / 255]);
    }
    return list;
}

// How far from a clean film the copy is before any of this is worth doing:
// 0 for a good copy, whose colors are the film's own, to 1.
const damage = (black, white, saturation) => clamp((Math.max(...black) - 0.02) / 0.04, 0, 1)
    + clamp((0.93 - Math.min(...white)) / 0.08, 0, 1)
    + clamp((Math.max(...white) - Math.min(...white) - 0.03) / 0.05, 0, 1)
    + clamp((saturation - 1.1) / 0.25, 0, 1);

/**
 * @param {object[]} samples - small RGBA pictures across the film
 * @param {object | null} [screen] - where the filmed screen is, from look.js
 * @param {number} [need] - how much help the copy needs, likewise: a sharp one
 *   is no recording of a screen, and its colors are meant to be
 * @returns {{ black: number[], white: number[], gamma: number[], saturation: number } | null}
 *   per channel: `black` and `white` as they are in this copy, and the `gamma`
 *   that brings the greys and the middle back; null when it cannot tell
 */
function fitGrade(samples, screen = null, need = 1) {
    if (!samples || samples.length < MIN_SAMPLES) return null;
    const area = screen ? insideScreen(screen, samples[0]) : trimBars(samples);
    const frames = samples.map((sample) => pixels(sample, area))
        // Not the blank ones: a fade, a black screen.
        .filter((list) => quantile(list.map((p) => luma(...p)), 0.98) - quantile(list.map((p) => luma(...p)), 0.02) > 0.06);
    if (frames.length < MIN_SAMPLES) return null;

    const channels = [0, 1, 2];
    const black = channels.map((c) => BLACK_SHARE * quantile(frames.map((list) => quantile(list.map((p) => p[c]), DARKEST)), BLACK_FRAMES));

    // The camera's tint: what every scene has in common. A film can be golden
    // or cold for long stretches, but not in each and every scene; where some
    // are neutral, or lean the other way, the color is the film's own.
    const tintOf = (pixelsOfFrame) => {
        const sums = channels.map((c) => pixelsOfFrame.reduce((sum, p) => sum + p[c], 0) / pixelsOfFrame.length);
        const logs = sums.map((value) => Math.log(Math.max(value, 0.004)));
        const mean = (logs[0] + logs[1] + logs[2]) / 3;
        return logs.map((value) => value - mean);
    };
    const shared = (tints) => channels.map((c) => {
        if (tints.length < MIN_SAMPLES) return 0;
        const values = tints.map((tint) => tint[c]);
        const low = quantile(values, SHARED);
        const high = quantile(values, 1 - SHARED);
        return low > 0 ? low : (high < 0 ? high : 0);
    });
    const raised = frames.map((list) => list.map((p) => p.map((v, c) => Math.max(0, v - black[c]))));
    const tint = shared(raised.map((list) => {
        const bright = quantile(list.map((p) => luma(...p)), 0.95);
        return bright > 0.08 ? tintOf(list.filter((p) => luma(...p) >= bright)) : null;
    }).filter(Boolean));
    const most = Math.max(...tint);
    const range = Math.max(MIN_RANGE, ...channels.map((c) => quantile(raised.map((list) => quantile(list.map((p) => p[c]), BRIGHTEST)), WHITE_FRAMES)));
    const white = channels.map((c) => black[c] + range * Math.exp(tint[c] - most));
    let stretched = raised.map((list) => list.map((p) => p.map((v, c) => clamp(v / (white[c] - black[c]), 0, 1))));

    // And what is left of it in the greys, evened out by a gamma per channel.
    const greys = shared(stretched.map((list) => {
        const colored = list.map((p) => Math.max(...p) - Math.min(...p));
        const limit = quantile(colored, 0.6);
        const grey = list.filter((p, i) => { const l = luma(...p); return l > GREY_FROM && l < GREY_TO && colored[i] <= limit; });
        return grey.length > 50 ? tintOf(grey) : null;
    }).filter(Boolean));
    // A grey sits near 0.35 here: the gamma that moves it by that much.
    const gamma = greys.map((value) => clamp(1 - value / Math.log(0.35), 0.75, 1.33));
    const bend = (exponents) => stretched.map((list) => list.map((p) => p.map((v, c) => v ** exponents[c])));
    stretched = bend(gamma);

    // How bright its middle is.
    const middles = stretched.map((list) => list.map((p) => luma(...p)).filter((l) => l > 0.03)).filter((list) => list.length > 0).map((list) => quantile(list, 0.5));
    const now = clamp(quantile(middles, 0.5), 0.01, 0.95);
    const blown = clamp((Math.max(...white) - 0.93) / 0.05, 0, 1);
    const towards = now > MIDDLE ? DARKEN_BLOWN * blown : BRIGHTEN;
    const overall = 1 + (clamp(Math.log(MIDDLE) / Math.log(now), 0.72, 1.6) - 1) * towards;
    stretched = bend([overall, overall, overall]);

    const color = quantile(stretched.map((list) => {
        let off = 0;
        let light = 0;
        for (const p of list) {
            const l = luma(...p);
            light += l;
            off += (Math.abs(p[0] - l) + Math.abs(p[1] - l) + Math.abs(p[2] - l)) / 3;
        }
        return off / Math.max(light, 0.02 * list.length);
    }), 0.5);
    const saturation = color < MONOCHROME ? 1 : clamp(FULL_COLOR / color, 1, MOST_SATURATION);
    const share = Math.min(1, damage(black, white, saturation)) * need;
    const eased = (value, plain) => plain + (value - plain) * share;
    return {
        black: black.map((value) => eased(value, 0)),
        white: white.map((value) => eased(value, 1)),
        gamma: gamma.map((value) => eased(value * overall, 1)),
        saturation: eased(saturation, 1),
    };
}

module.exports = { fitGrade, trimBars };

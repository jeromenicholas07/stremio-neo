// Light that spreads in a camera's lens, and on the way to the screen: around
// everything bright lies a glow, near and far, and nothing in between is black
// any more. It is the same for the whole recording, a share of the light that
// is there. A film has places that are black beside a light: how bright those
// are, in many scenes, tells how much of it there is. ai/picture.py takes it
// off frame by frame.
//
// Fitted on four films through ten made-up cameras, as recorded and with the
// contrast raised afterwards, as such copies often are. That cut the same amount
// off everywhere, mostly glow: without it back, all of the glow would be too much.

const { LIGHT, valueOf } = require('./veil');

// How far it goes, as a share of the picture's width, and how much of it. Worked
// out in pictures that much smaller than a sample.
const SPREAD = [{ far: 0.008, share: 0.4, less: 1 }, { far: 0.025, share: 0.2, less: 2 }, { far: 0.08, share: 0.1, less: 4 }, { far: 0.25, share: 0.3, less: 8 }];
// Of a scene's spots, next to nothing is darker than the glow alone.
const LOWEST = 0.003;
const STEP = 0.04;
const MOST = 0.6;
const EVERY = 3; // spots looked at
// A film's own fog or glow is in some scenes, the lens's in all of them.
const SCENES = 0.25;
const TRUE = 0.69; // what is found, against what was best in the trials
const MOST_TAKEN = 0.2;
const CUT_SCENES = 0.1; // the scenes where the most is missing tell how much was cut
const MOST_CUT = 0.06;

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function quantile(values, share) {
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function kernel(sigma) {
    const reach = Math.ceil(3 * sigma);
    const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
    const sum = weights.reduce((total, weight) => total + weight, 0);
    return weights.map((weight) => weight / sum);
}

// Along one side; beyond the picture it is dark.
function blurLines(from, w, h, weights, across) {
    const to = new Float32Array(from.length);
    const reach = (weights.length - 1) / 2;
    const [length, step, lines, next] = across ? [w, 1, h, w] : [h, w, w, 1];
    for (let line = 0; line < lines; line++) {
        for (let i = 0; i < length; i++) {
            let sum = 0;
            for (let k = Math.max(0, i - reach); k <= Math.min(length - 1, i + reach); k++) sum += from[line * next + k * step] * weights[k - i + reach];
            to[line * next + i * step] = sum;
        }
    }
    return to;
}

/** The light around every spot of a picture (one channel, as light), as the lens spreads it. */
function around(light, width, height) {
    const total = new Float32Array(light.length);
    for (const { far, share, less } of SPREAD) {
        const w = Math.ceil(width / less);
        const h = Math.ceil(height / less);
        const small = new Float32Array(w * h);
        const count = new Float32Array(w * h);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const at = Math.floor(y / less) * w + Math.floor(x / less);
                small[at] += light[y * width + x];
                count[at]++;
            }
        }
        for (let i = 0; i < small.length; i++) small[i] /= count[i];
        const weights = kernel(far * width / less);
        const wide = blurLines(blurLines(small, w, h, weights, true), w, h, weights, false);
        for (let y = 0; y < height; y++) {
            const v = Math.min(h - 1, Math.max(0, (y + 0.5) / less - 0.5));
            const top = Math.floor(v);
            const low = Math.min(h - 1, top + 1);
            for (let x = 0; x < width; x++) {
                const u = Math.min(w - 1, Math.max(0, (x + 0.5) / less - 0.5));
                const left = Math.floor(u);
                const right = Math.min(w - 1, left + 1);
                const upper = wide[top * w + left] + (wide[top * w + right] - wide[top * w + left]) * (u - left);
                const lower = wide[low * w + left] + (wide[low * w + right] - wide[low * w + left]) * (u - left);
                total[y * width + x] += share * (upper + (lower - upper) * (v - top));
            }
        }
    }
    return total;
}

const channel = ({ data }, c) => Float32Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4 + c] / 255) ** LIGHT);

// A scene's spots: how light they are, and how much there is around them.
function spotsOf(sample, { left, top, right, bottom }) {
    const { data, width, height } = sample;
    const light = Float32Array.from({ length: width * height }, (_, i) => luma((data[i * 4] / 255) ** LIGHT, (data[i * 4 + 1] / 255) ** LIGHT, (data[i * 4 + 2] / 255) ** LIGHT));
    const glow = around(light, width, height);
    const spots = [];
    for (let y = top, n = 0; y < bottom; y++) for (let x = left; x < right; x++) if (n++ % EVERY === 0) spots.push([light[y * width + x], glow[y * width + x]]);
    return spots;
}

const lowestOf = (spots, slope) => quantile(spots.map(([light, glow]) => light - slope * glow), LOWEST);

// How steeply a scene's darkest rise with the light around them.
function slopeOf(spots) {
    const mean = spots.reduce((sum, [light]) => sum + light, 0) / spots.length;
    let best = { cost: Infinity, slope: 0 };
    for (let slope = 0; slope <= MOST + 1e-9; slope += STEP) {
        const low = lowestOf(spots, slope);
        let cost = 0;
        for (const [light, glow] of spots) {
            const off = light - slope * glow - low;
            cost += (off >= 0 ? LOWEST * off : (LOWEST - 1) * off) / (light + 0.3 * mean + 1e-4);
        }
        if (cost < best.cost - 1e-12) best = { cost, slope };
    }
    return best.slope;
}

/**
 * How much of the light is scattered in this recording (`amount`, 0 for none),
 * and what was cut off below since (`cut`, as light).
 *
 * @param {Array<{ data: Uint8ClampedArray, width: number, height: number }>} samples - RGBA pictures across the film, not the blank ones
 * @param {{ left: number, top: number, right: number, bottom: number }} area - of them, without black bars
 * @returns {{ amount: number, cut: number }}
 */
function scatterOf(samples, area) {
    const scenes = samples.map((sample) => spotsOf(sample, area));
    const amount = Math.min(MOST_TAKEN, TRUE * quantile(scenes.map(slopeOf), SCENES));
    return { amount, cut: Math.min(MOST_CUT, Math.max(0, -quantile(scenes.map((spots) => lowestOf(spots, amount)), CUT_SCENES))) };
}

/**
 * A sample without it. What was lost to the glow goes back to where it came
 * from. Where something had been cut off there is less than nothing left: that
 * is negative here, and taken for the scene's black (veil.js).
 */
function takeOff(sample, amount) {
    if (!(amount > 0)) return sample;
    const { width, height } = sample;
    const data = new Float32Array(sample.data.length).fill(255);
    for (let c = 0; c < 3; c++) {
        const light = channel(sample, c);
        const glow = around(light, width, height);
        for (let i = 0; i < light.length; i++) data[i * 4 + c] = valueOf(Math.min(1, (light[i] - amount * glow[i]) / (1 - amount))) * 255;
    }
    return { data, width, height };
}

module.exports = { SPREAD, scatterOf, takeOff, around };

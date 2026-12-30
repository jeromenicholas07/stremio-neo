// The grey veil over a filmed screen, scene by scene. A projector's black is
// not quite dark, light spills over the screen, and a camera turns itself up
// when a scene gets dark, which lifts all of that with it: a night scene comes
// out as grey as a day one. So it differs from scene to scene, and is taken
// off frame by frame (ai/picture.py); here is the same sum
// for the pictures of the study, to fit the rest of the colors on.
//
// It was added as light, but cameras bend the dark each in their own way: taken
// off somewhere between light and the video's own values, it fits them all best.
// What is left is brought down by as much as the camera had turned itself up,
// which the veil tells: the same faint light in every scene, it is as bright as
// the camera made it.

const LIGHT = 1.8; // from a video's values; 2.4 would be light itself
// A picture is looked at in this many cells: noise averages out in them.
const CELLS = { width: 64, height: 36 };
const DARKEST = 0.02; // of the cells: they show the veil alone
// gain = e^base * veil^(by veil) * light^(by light). Fitted on 20 scenes through
// eight made-up cameras, each one judged by the fit on the other seven.
const GAIN = { base: -1.65, veil: -0.42, light: 0.31 };
const LEAST_GAIN = 0.2;
// Fog and snow have no black in them, and their darkest is no veil: never more
// than this times what the film's darker scenes have.
const MOST_VEIL = 1.2;
const SMALLEST = 1e-5;

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
// From a video's value to light and back, also below nothing (scatter.js).
const lightOf = (value) => Math.sign(value) * Math.abs(value) ** LIGHT;
const valueOf = (light) => Math.sign(light) * Math.abs(light) ** (1 / LIGHT);

function quantile(values, share) {
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

/**
 * A picture as light, in cells.
 *
 * @param {{ data: Uint8ClampedArray, width: number }} sample - RGBA
 * @param {{ left: number, top: number, right: number, bottom: number }} area - of it, without black bars
 */
function cellsOf({ data, width }, { left, top, right, bottom }) {
    const w = Math.min(CELLS.width, right - left);
    const h = Math.min(CELLS.height, bottom - top);
    const sums = new Float64Array(w * h * 4);
    for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
            const cell = (Math.floor((y - top) * h / (bottom - top)) * w + Math.floor((x - left) * w / (right - left))) * 4;
            const at = (y * width + x) * 4;
            for (let c = 0; c < 3; c++) sums[cell + c] += data[at + c] / 255;
            sums[cell + 3]++;
        }
    }
    return Array.from({ length: w * h }, (_, i) => [0, 1, 2].map((c) => lightOf(sums[i * 4 + c] / sums[i * 4 + 3])));
}

/** The veil over one scene, per channel, as light. */
const veilOf = (cells) => [0, 1, 2].map((c) => quantile(cells.map((cell) => cell[c]), DARKEST));

/** The most there can be of it in this film. */
function mostVeil(films) {
    const scenes = films.map((cells) => ({ veil: luma(...veilOf(cells)), light: cells.reduce((sum, cell) => sum + luma(...cell), 0) }))
        .sort((a, b) => a.light - b.light);
    return Math.max(SMALLEST, MOST_VEIL * quantile(scenes.slice(0, Math.ceil(scenes.length / 2)).map(({ veil }) => veil), 0.75));
}

/** What takes the veil off one scene. `cut`: so much may be missing below (scatter.js). */
function sceneOf(cells, most, cut = 0) {
    const found = veilOf(cells);
    const capped = Math.min(1, most / Math.max(luma(...found), SMALLEST));
    const veil = found.map((value) => Math.max(-cut, value * capped));
    const light = cells.reduce((sum, cell) => sum + luma(...cell.map((value, c) => Math.max(0, value - veil[c]))), 0) / cells.length;
    const gain = Math.exp(GAIN.base) * Math.max(luma(...veil), SMALLEST) ** GAIN.veil * Math.max(light, SMALLEST) ** GAIN.light;
    return { veil, gain: Math.min(1, Math.max(LEAST_GAIN, gain)) };
}

/** A pixel ([r, g, b], 0 to 1) without it. */
const unveil = (pixel, { veil, gain }) => pixel.map((value, c) => (Math.max(0, lightOf(value) - veil[c]) * gain) ** (1 / LIGHT));

module.exports = { LIGHT, valueOf, CELLS, DARKEST, GAIN, LEAST_GAIN, SMALLEST, cellsOf, mostVeil, sceneOf, unveil };

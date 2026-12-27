// What kind of copy this is, from full-size pictures across the film: how
// soft it is, and where the cinema's screen sits in it. The cleaning and
// sharpening follow from it (shader.js), so a good copy is left alone and a
// very soft one gets more help.

const luma = (data, at) => (0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2]) / 255;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function quantile(values, share) {
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.round(share * (sorted.length - 1))];
}

// ── Softness ────────────────────────────────────────────────────────────────

// An edge blurred by a lens is as steep as its height divided by the blur
// (2.507 for a Gaussian). Looked at along rows, on edges high enough to stand
// clear of the noise; the sharpest of them show the lens, the rest are out
// of focus or moving. Subtitles or a logo printed over the film are sharper
// than it ever was, and in a dark scene next to nothing else is: so the picture
// is judged in tiles, and what only a few of them show does not count.
const EDGE_HEIGHT = 0.14;
const EDGE_REACH = 14;
const SHARPEST = 0.12;
const TILES = { across: 16, down: 9 };
const MIN_EDGES = 5; // in a tile
const MIN_TILES = 14; // of the 144; a line of subtitles fills up to ten
const PRINTED = 0.3; // of the tiles with edges can be sharper than the film
const STEEPNESS = 2.507;

function softnessOf({ data, width, height }) {
    const tiles = Array.from({ length: TILES.across * TILES.down }, () => []);
    const row = new Float32Array(width);
    for (let y = Math.floor(height * 0.12); y < height * 0.88; y += 5) {
        for (let x = 0; x < width; x++) row[x] = luma(data, (y * width + x) * 4);
        for (let x = EDGE_REACH + 1; x < width - EDGE_REACH - 1; x++) {
            const slope = Math.abs(row[x + 1] - row[x - 1]) / 2;
            if (slope < 0.012 || slope < Math.abs(row[x + 2] - row[x]) / 2 || slope <= Math.abs(row[x] - row[x - 2]) / 2) continue;
            let low = 1;
            let high = 0;
            // Only as far as it goes on rising or falling.
            const up = row[x + 1] > row[x - 1];
            for (const side of [-1, 1]) {
                let last = row[x];
                for (let k = 1; k <= EDGE_REACH; k++) {
                    const value = row[x + side * k];
                    if ((value - last) * side * (up ? 1 : -1) < -0.008) break;
                    last = value;
                    low = Math.min(low, value);
                    high = Math.max(high, value);
                }
            }
            if (high - low >= EDGE_HEIGHT) tiles[Math.floor(y / height * TILES.down) * TILES.across + Math.floor(x / width * TILES.across)].push((high - low) / (slope * STEEPNESS));
        }
    }
    const each = tiles.filter((found) => found.length >= MIN_EDGES).map((found) => quantile(found, SHARPEST));
    return each.length >= MIN_TILES ? quantile(each, PRINTED) : null;
}

/** The blur of the sharpest things in the copy, in its own pixels (sigma). */
function measureSoftness(samples) {
    const each = samples.map(softnessOf).filter((value) => value !== null);
    return each.length >= 4 ? quantile(each, 0.4) : null;
}

// ── The cinema's screen ─────────────────────────────────────────────────────

// Over the whole film every part of the screen lights up at some point, and
// the room around it stays dark: the brightest each spot ever gets shows the
// screen's outline, tilted or not.
const GRID = 480;
const ROOM = 0.13; // no darker than this around it: the camera saw only the screen
const BAND = 0.012; // of the picture's side: this much room counts
const TILT = 0.006; // a third of a degree
const LEAST_SCREEN = 0.3; // of the picture
const INSET = 0.004; // the soft rim of the screen is left out
const RAGGED = 0.008; // an outline less straight than this is no screen

function brightestEver(samples) {
    const { width, height } = samples[0];
    const cell = Math.max(1, Math.round(width / GRID));
    const w = Math.floor(width / cell);
    const h = Math.floor(height / cell);
    const first = new Float32Array(w * h);
    const second = new Float32Array(w * h);
    for (const { data } of samples) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let sum = 0;
                for (let k = 0; k < 4; k++) sum += luma(data, ((y * cell + ((k * cell / 2) % cell | 0)) * width + x * cell + (k >> 1) * (cell >> 1)) * 4);
                const value = sum / 4;
                const at = y * w + x;
                if (value > first[at]) { second[at] = first[at]; first[at] = value; } else if (value > second[at]) second[at] = value;
            }
        }
    }
    return { light: second, w, h };
}

// The straight line most points agree on: at + slope * i.
function fitLine(points) {
    const slopes = [];
    for (let a = 0; a < points.length; a++) for (let b = a + 12; b < points.length; b += 5) slopes.push((points[b][1] - points[a][1]) / (points[b][0] - points[a][0]));
    if (slopes.length === 0) return null;
    const slope = quantile(slopes, 0.5);
    const at = quantile(points.map(([i, v]) => v - slope * i), 0.5);
    return { at, slope, off: quantile(points.map(([i, v]) => Math.abs(v - at - slope * i)), 0.7) };
}

/**
 * Where the filmed screen is in the picture, when the camera saw more than
 * the screen or held it at an angle.
 *
 * @returns {{ corners: Array<[number, number]>, aspect: number } | null}
 *   top left, top right, bottom right, bottom left, as shares of the picture;
 *   null when there is nothing to straighten or crop
 */
function findScreen(samples) {
    const { light, w, h } = brightestEver(samples);
    const ring = [];
    for (let x = 0; x < w; x++) ring.push(light[x], light[(h - 1) * w + x]);
    for (let y = 0; y < h; y++) ring.push(light[y * w], light[y * w + w - 1]);
    const room = quantile(ring, 0.1);
    if (room > ROOM) return null;
    const inner = [];
    for (let y = Math.floor(h * 0.35); y < h * 0.65; y += 2) for (let x = Math.floor(w * 0.35); x < w * 0.65; x += 2) inner.push(light[y * w + x]);
    const bright = quantile(inner, 0.5);
    if (bright < room + 0.12) return null;
    const limit = room + Math.max(0.04, 0.22 * (bright - room));
    const lit = (x, y) => light[y * w + x] > limit;
    // From each side inwards, the first spot of the screen on every line.
    const side = (lines, length, spot) => {
        const points = [];
        for (let i = Math.floor(lines * 0.2); i < lines * 0.8; i++) {
            for (let k = 0; k < length / 2; k++) {
                if (spot(k, i) && spot(k + 1, i) && spot(k + 2, i)) { points.push([i, k]); break; }
            }
        }
        return points.length > lines * 0.4 ? fitLine(points) : null;
    };
    const left = side(h, w, (k, y) => lit(k, y));
    const right = side(h, w, (k, y) => lit(w - 1 - k, y));
    const top = side(w, h, (k, x) => lit(x, k));
    const bottom = side(w, h, (k, x) => lit(x, h - 1 - k));
    const sides = [left, right, top, bottom];
    if (sides.some((line) => line === null) || left.off > RAGGED * w || right.off > RAGGED * w || top.off > RAGGED * w || bottom.off > RAGGED * w) return null;

    const middle = (line, length) => line.at + line.slope * length / 2;
    const besides = middle(left, h) > BAND * w && middle(right, h) > BAND * w;
    const above = middle(top, w) > BAND * h && middle(bottom, w) > BAND * h;
    const tilted = sides.filter((line, i) => Math.abs(line.slope) > TILT && middle(line, i < 2 ? h : w) > 1).length >= 2;
    // Bars above and below alone are how wide films are stored.
    if (!tilted && !(besides && above)) return null;

    const cross = (vertical, fromRight, horizontal, fromBottom) => {
        // x = a + b y, y = c + d x
        const a = fromRight ? w - 1 - vertical.at : vertical.at;
        const b = fromRight ? -vertical.slope : vertical.slope;
        const c = fromBottom ? h - 1 - horizontal.at : horizontal.at;
        const d = fromBottom ? -horizontal.slope : horizontal.slope;
        const x = (a + b * c) / (1 - b * d);
        return [(x + 0.5) / w, (c + d * x + 0.5) / h];
    };
    const corners = [cross(left, false, top, false), cross(right, true, top, false), cross(right, true, bottom, true), cross(left, false, bottom, true)];
    const centre = [0, 1].map((k) => corners.reduce((sum, corner) => sum + corner[k], 0) / 4);
    const inset = corners.map((corner) => corner.map((value, k) => clamp(value + (centre[k] - value) * INSET * 2, 0, 1)));
    const size = (from, to) => Math.hypot((inset[to][0] - inset[from][0]) * w, (inset[to][1] - inset[from][1]) * h);
    const across = (size(0, 1) + size(3, 2)) / 2;
    const down = (size(0, 3) + size(1, 2)) / 2;
    if (across * down < LEAST_SCREEN * w * h) return null;
    return { corners: inset, aspect: across / down };
}

// ── All of it ───────────────────────────────────────────────────────────────

// How large a picture is made: as fits a 4K screen, never smaller than it is.
const scaleFor = (width, height) => Math.max(1, Math.min(3840 / width, 2160 / height));

// How much help it needs, 0 to 1, by how soft it is once it fills the
// screen: a sharp 1080p film comes to 2.2, a filmed screen to 3.2 and more.
const SHARP = 2.3;
const SOFT = 3.2;
const HARDLY = 0.05; // as good as none
// Bits for each pixel of each frame: with less, compression shows as blocks
// and ragged edges, which sharpening would only bring out.
const ENOUGH_BITS = 0.035;
const FEW_BITS = 0.015;

/**
 * @param {{
 *   width: number, height: number, bitrate?: number | null,
 *   details: object[], wholes: object[],
 * }} film - the video's size, its bits a second when known, and RGBA pictures
 *   across it: `details` at full size (the middle will do), `wholes` of the
 *   whole picture, at any size
 * @returns {{ width: number, height: number, softness: number | null, need: number, rough: number, screen: object | null }}
 */
function measure({ width, height, bitrate = null, details, wholes }) {
    const softness = measureSoftness(details);
    const screen = findScreen(wholes);
    // With the room around the screen in view it was filmed, whatever else.
    const soft = softness === null || screen !== null ? 1 : clamp((softness * scaleFor(width, height) - SHARP) / (SOFT - SHARP), 0, 1);
    const need = soft < HARDLY ? 0 : soft;
    const bits = bitrate ? bitrate / (width * height * 24) : ENOUGH_BITS;
    return { width, height, softness, need, rough: clamp((ENOUGH_BITS - bits) / (ENOUGH_BITS - FEW_BITS), 0, 1), screen };
}

module.exports = { measure, measureSoftness, findScreen, scaleFor };

// How a poor copy of a film is measured before the AI starts on it: its colors,
// how soft it is, and where the cinema's screen sits in it.
const { fitGrade, trimBars } = require('../downloads/grade');
const { LIGHT, cellsOf, sceneOf, unveil } = require('../downloads/veil');
const { measure, measureSoftness, findScreen } = require('../downloads/look');

const W = 64;
const H = 36;
// Scenes of a made-up film: soft shapes of many colors, some dark, some bright.
function scene(seed, change = (rgb) => rgb, bars = 0) {
    const data = new Uint8ClampedArray(W * H * 4);
    let s = seed * 9301 + 49297;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const light = 0.35 + 0.65 * rnd();
    const blocks = Array.from({ length: 24 }, () => { const v = rnd() ** 1.6; return [0, 1, 2].map(() => v * (0.4 + 1.2 * rnd())); });
    blocks[0] = [0, 0, 0];
    blocks[1] = [1 / light, 1 / light, 1 / light];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const block = blocks[Math.floor(y / 9) * 6 + Math.min(5, Math.floor(x / 11))];
        const inside = y >= bars && y < H - bars;
        const rgb = inside ? change(block.map((v) => Math.min(1, v * light))) : [0, 0, 0];
        rgb.forEach((v, c) => { data[(y * W + x) * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, v))); });
        data[(y * W + x) * 4 + 3] = 255;
    }
    return { data, width: W, height: H };
}
const film = (change, bars) => Array.from({ length: 24 }, (_, i) => scene(i + 1, change, bars));
// The washed-out green look of a recording off a screen.
const cam = ([r, g, b]) => { const l = 0.3 * r + 0.6 * g + 0.1 * b; const k = (v, gain, lift) => lift + gain * (l + (v - l) * 0.6); return [k(r, 0.62, 0.08), k(g, 0.7, 0.11), k(b, 0.55, 0.08)]; };

describe('the color correction', () => {
    it('finds the black and white of each color in a washed-out copy', () => {
        const grade = fitGrade(film(cam));
        const { veil } = sceneOf(cellsOf(film(cam)[3], { left: 0, top: 0, right: W, bottom: H }), grade.veil.most);
        [0.08, 0.11, 0.08].forEach((v, c) => expect(veil[c] ** (1 / LIGHT)).toBeCloseTo(v, 1));
        expect(grade.white[1]).toBeGreaterThan(grade.white[2] + 0.05);
        expect(grade.white[1]).toBeCloseTo(0.81, 1);
        expect(grade.saturation).toBeGreaterThan(1.2);
    });

    it('leaves a good copy alone', () => {
        const grade = fitGrade(film());
        expect(grade.veil.share).toBeLessThan(0.1);
        grade.white.forEach((v) => expect(v).toBeGreaterThan(0.99));
        grade.gamma.forEach((v) => expect(v).toBeCloseTo(1, 1));
        expect(grade.saturation).toBeLessThan(1.05);
    });

    // Golden through and through, but for a grey scene now and then.
    const golden = (change = (rgb) => rgb) => Array.from({ length: 24 }, (_, i) => scene(i + 1, ([r, g, b]) => change(i % 3 === 0 ? [r, g, b] : [r, g * 0.8, b * 0.45])));

    it('leaves a golden film golden', () => {
        const { white, gamma } = fitGrade(golden(([r, g, b]) => [0.05 + r * 0.8, 0.05 + g * 0.8, 0.05 + b * 0.8]));
        // Its blue is at less than half; all but a little of that stays.
        expect(Math.max(...white) - Math.min(...white)).toBeLessThan(0.1);
        expect(Math.max(...gamma) - Math.min(...gamma)).toBeLessThan(0.1);
    });

    it('takes out the tint that every scene has', () => {
        const { white } = fitGrade(film(([r, g, b]) => [r * 0.9, g * 0.65, b * 0.4]));
        expect(white[2] / white[0]).toBeLessThan(0.62);
        expect(white[1] / white[0]).toBeLessThan(0.85);
    });

    it('never recolors a copy that is sharp, whatever its colors', () => {
        const grade = fitGrade(film(([r, g, b]) => [r, g * 0.7, b * 0.4]), null, 0);
        expect(grade).toMatchObject({ veil: { share: 0 }, white: [1, 1, 1], range: 1, gamma: [1, 1, 1], saturation: 1 });
    });

    // Bright scenes, as a phone recorded them off a screen: greyer, not lighter.
    const bright = (white, black = 0.03) => film(([r, g, b]) => [r, g, b].map((v) => black + (white - black) * v ** 0.45));

    it('does not darken a bright film', () => {
        fitGrade(bright(0.6)).gamma.forEach((v) => expect(v).toBeLessThan(1.1));
    });

    it('darkens a copy whose white has run out', () => {
        fitGrade(bright(1, 0.12)).gamma.forEach((v) => expect(v).toBeGreaterThan(1.3));
    });

    it('does not color a black and white film', () => {
        expect(fitGrade(film(([r, g, b]) => { const l = (r + g + b) / 3; return [l, l, l]; })).saturation).toBe(1);
    });

    it('is not fooled by black bars around the picture', () => {
        const samples = film(cam, 5);
        expect(trimBars(samples)).toEqual({ left: 0, top: 6, right: W, bottom: H - 6 });
        const { most, area } = fitGrade(samples).veil;
        expect(most ** (1 / LIGHT)).toBeGreaterThan(0.05);
        expect(area).toEqual([0, 6 / H, 1, 1 - 6 / H]);
    });

    describe('in the dark', () => {
        const all = { left: 0, top: 0, right: W, bottom: H };
        // A camera that turns itself up in the dark, over a screen that is
        // never quite black: `up` times as bright.
        const seen = (light, up) => (rgb) => rgb.map((v) => Math.min(1, up * ((v * light) ** LIGHT + 0.006)) ** (1 / LIGHT));
        const night = scene(5, seen(0.3, 4));
        const day = scene(5, seen(1, 1));
        const { most } = fitGrade(Array.from({ length: 24 }, (_, i) => scene(i + 1, i % 2 ? seen(0.3, 4) : seen(1, 1)))).veil;
        const without = (sample) => { const cells = cellsOf(sample, all); const found = sceneOf(cells, most); return { ...found, darkest: unveil([1, 2, 3].map((_, c) => sample.data[c] / 255), found) }; };

        it('takes the grey off a night scene, and off a day one', () => {
            [night, day].forEach((sample) => {
                const { darkest } = without(sample);
                expect(sample.data[0]).toBeGreaterThan(12);
                darkest.forEach((v) => expect(v).toBeLessThan(0.05));
            });
        });

        it('brings a night scene down by more, as the camera had turned itself up', () => {
            expect(without(night).gain).toBeLessThan(without(day).gain * 0.75);
        });

        it('leaves fog its grey', () => {
            const fog = scene(5, (rgb) => rgb.map((v) => 0.45 + 0.4 * v));
            const { veil } = sceneOf(cellsOf(fog, all), most);
            veil.forEach((v) => expect(v ** (1 / LIGHT)).toBeLessThan(0.25));
        });

        it('does not brighten a film for having many nights', () => {
            const nights = Array.from({ length: 24 }, (_, i) => scene(i + 1, (rgb) => rgb.map((v) => 0.1 + 0.88 * v * (i % 4 ? 0.25 : 1))));
            fitGrade(nights).gamma.forEach((v) => expect(v).toBeGreaterThan(0.95));
            // A camera that made all of it darker is another matter.
            fitGrade(film((rgb) => rgb.map((v) => 0.02 + 0.45 * v ** 1.4))).gamma.forEach((v) => expect(v).toBeLessThan(0.9));
        });
    });

    it('needs enough of the film to say anything', () => {
        expect(fitGrade([])).toBeNull();
        expect(fitGrade(film(cam).slice(0, 5))).toBeNull();
        expect(fitGrade(Array.from({ length: 24 }, () => scene(1, () => [0, 0, 0])))).toBeNull();
    });
});

// A picture drawn from a function of position (0 to 1), as RGBA.
function draw(width, height, light) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const v = Math.round(255 * light((x + 0.5) / width, (y + 0.5) / height));
        data.set([v, v, v, 255], (y * width + x) * 4);
    }
    return { data, width, height };
}

describe('what kind of copy it is', () => {
    // Upright edges every 40 pixels, blurred by a lens of `sigma` pixels.
    const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
    const edges = (sigma) => Array.from({ length: 6 }, (_, k) => draw(640, 360, (x) => {
        const at = (x * 640 + k * 7) % 80;
        return 0.5 + 0.3 * erf((at < 40 ? at - 20 : 60 - at) / (sigma * Math.SQRT2));
    }));

    it.each([1.2, 1.7, 2.4, 3.2])('measures a blur of %s pixels', (sigma) => {
        expect(Math.abs(measureSoftness(edges(sigma)) - sigma)).toBeLessThan(Math.max(0.25, sigma * 0.15)); // reads a little high on sharp edges
    });

    it('judges the film, not the subtitles or a logo printed over it', () => {
        // Sharp stripes in one place: over a blurred film, and over a dark one.
        const printed = (samples) => samples.map((sample) => {
            const top = draw(640, 360, (x) => (Math.floor(x * 640 / 6) % 2 ? 0.9 : 0.1));
            for (let y = 300; y < 330; y++) sample.data.set(top.data.subarray((y * 640 + 200) * 4, (y * 640 + 440) * 4), (y * 640 + 200) * 4);
            return sample;
        });
        expect(Math.abs(measureSoftness(printed(edges(2.4))) - 2.4)).toBeLessThan(0.36);
        expect(measureSoftness(printed(Array.from({ length: 6 }, () => draw(640, 360, () => 0.03))))).toBeNull();
    });

    // Scenes of a film on a screen with these corners, in a dark room.
    const filmed = (corners, room = 0.03) => Array.from({ length: 12 }, (_, k) => draw(480, 270, (x, y) => {
        const inside = corners.every(([x0, y0], i) => { const [x1, y1] = corners[(i + 1) % 4]; return (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0) > 0; });
        return inside ? 0.25 + 0.5 * Math.abs(Math.sin(x * 9 + k) * Math.cos(y * 7 + k * 2)) : room;
    }));
    const tilted = [[0.10, 0.12], [0.92, 0.18], [0.93, 0.86], [0.07, 0.80]];

    it('finds a tilted screen', () => {
        const screen = findScreen(filmed(tilted));
        screen.corners.forEach((corner, i) => corner.forEach((value, k) => expect(Math.abs(value - tilted[i][k])).toBeLessThan(0.012)));
        expect(screen.aspect).toBeCloseTo((0.845 * 480) / (0.68 * 270), 1);
    });

    it('finds an upright screen with the room all around it', () => {
        expect(findScreen(filmed([[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]))).not.toBeNull();
    });

    it('leaves a film that fills the picture, or has bars above and below', () => {
        expect(findScreen(filmed([[-0.1, -0.1], [1.1, -0.1], [1.1, 1.1], [-0.1, 1.1]]))).toBeNull();
        expect(findScreen(filmed([[-0.1, 0.12], [1.1, 0.12], [1.1, 0.88], [-0.1, 0.88]], 0))).toBeNull();
    });

    it('does not take a bright corner of dark film for a screen', () => {
        // A lamp in one spot, in every scene.
        const lamp = Array.from({ length: 12 }, (_, k) => draw(480, 270, (x, y) => (Math.hypot(x - 0.4, y - 0.5) < 0.2 ? 0.7 : 0.03 + 0.002 * k)));
        expect(findScreen(lamp)).toBeNull();
    });

    it('gives a filmed screen all the help, a sharp film none, and few bits less sharpening', () => {
        const film = { width: 1920, height: 1080, wholes: filmed([[-0.1, -0.1], [1.1, -0.1], [1.1, 1.1], [-0.1, 1.1]]) };
        expect(measure({ ...film, details: edges(0.7) }).need).toBe(0);
        expect(measure({ ...film, details: edges(1.9) }).need).toBe(1);
        expect(measure({ ...film, details: edges(0.7), wholes: filmed(tilted) }).need).toBe(1);
        expect(measure({ ...film, details: edges(1.9), bitrate: 6e5 }).rough).toBe(1);
        expect(measure({ ...film, details: edges(1.9), bitrate: 4e6 }).rough).toBe(0);
        expect(measure({ ...film, details: edges(1.9) }).rough).toBe(0);
    });
});

describe('light that spreads in the lens', () => {
    const { around, scatterOf, takeOff } = require('../downloads/scatter');
    const [SW, SH] = [240, 100];
    const area = { left: 0, top: 0, right: SW, bottom: SH };
    // Lit things of all sizes on a black stage, another one in every scene.
    const stage = (seed) => {
        const light = new Float32Array(SW * SH);
        let state = seed * 7919 + 13;
        const random = () => { state = state * 16807 % 2147483647; return state / 2147483647; };
        for (let n = 0; n < 16; n++) {
            const [x, y, w, h, value] = [random() * SW, random() * SH, 3 + random() * 45, 3 + random() * 30, 0.05 + random() * 0.9];
            for (let j = Math.floor(y); j < Math.min(SH, y + h); j++) for (let i = Math.floor(x); i < Math.min(SW, x + w); i++) light[j * SW + i] = value;
        }
        return light;
    };
    const sampleOf = (light) => {
        const data = new Uint8ClampedArray(SW * SH * 4).fill(255);
        light.forEach((value, i) => { for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.max(0, value) ** (1 / LIGHT) * 255; });
        return { data, width: SW, height: SH };
    };
    // `cut`: the contrast raised afterwards.
    const filmed = (amount, cut = 0) => Array.from({ length: 9 }, (_, n) => {
        const light = stage(n + 1);
        const glow = around(light, SW, SH);
        return sampleOf(light.map((value, i) => (1 - amount) * value + amount * glow[i] - cut));
    });
    const blackest = (sample) => { const values = []; for (let i = 0; i < sample.data.length; i += 4) values.push(sample.data[i]); return values.sort((a, b) => a - b)[Math.floor(values.length * 0.2)]; };

    test('a film without it has none, and more of it is found where there is more', () => {
        expect(scatterOf(filmed(0), area)).toEqual({ amount: 0, cut: 0 });
        const [little, much] = [0.08, 0.2].map((amount) => scatterOf(filmed(amount), area).amount);
        expect(little).toBeGreaterThan(0.02);
        expect(much).toBeGreaterThan(little * 1.6);
        expect(much).toBeLessThanOrEqual(0.2);
    });

    test('taken off, black is black again and what is lit keeps its light', () => {
        const [clean] = filmed(0);
        const [hazy] = filmed(0.15);
        const back = takeOff(hazy, 0.15);
        expect(blackest(clean)).toBe(0);
        expect(blackest(hazy)).toBeGreaterThan(8);
        expect(Math.abs(blackest(back))).toBeLessThan(5);
        const brightest = clean.data.indexOf(Math.max(...clean.data.filter((_, i) => i % 4 !== 3)));
        expect(Math.abs(back.data[brightest] - clean.data[brightest])).toBeLessThan(12);
    });

    test('with the contrast raised afterwards it is found all the same, and so is what that cut off', () => {
        const { amount, cut } = scatterOf(filmed(0.2, 0.003), area);
        expect(amount).toBeGreaterThan(0.03);
        expect(cut).toBeGreaterThan(0);
        expect(cut).toBeLessThan(0.06);
    });

    test('a film without true black keeps its colors', () => {
        // All of it lifted: the most there can be of a veil must not turn negative.
        const lifted = filmed(0.2, 0.012).map((sample) => ({ ...sample, data: sample.data.map((value, i) => (i % 4 === 3 ? 255 : value * 0.8 + 12)) }));
        const { veil } = fitGrade(lifted, null, 1);
        expect(veil.most).toBeGreaterThan(0);
    });

    test('a copy with a good black and white is no good copy when there is a glow in it', () => {
        const copy = filmed(0.2, 0.003);
        expect(fitGrade(copy, null, 1).veil.share).toBeGreaterThan(0.5);
        expect(fitGrade(copy, null, 0)).toMatchObject({ scatter: 0, cut: 0, veil: { share: 0 } });
    });
});

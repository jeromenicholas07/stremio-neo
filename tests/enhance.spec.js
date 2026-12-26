// "4K Enhance": a poor copy of a film gets its colors corrected from samples
// taken across the whole film, and is cleaned, sharpened and scaled to 4K by
// the player's own filter chain.
const mockStorage = new Map();
global.localStorage = { getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null), setItem: (k, v) => mockStorage.set(k, String(v)), removeItem: (k) => mockStorage.delete(k) };

const { fitGrade, trimBars } = require('../src/services/enhance/grade');
const { buildFilter, buildShader } = require('../src/services/enhance/shader');
const { samplePoints, sampleFilm } = require('../src/services/enhance/sampler');
const settings = require('../src/services/enhance/settings');
const createEnhancer = require('../src/services/enhance/enhancer');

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
        [0.08, 0.11, 0.08].forEach((v, c) => expect(grade.black[c]).toBeCloseTo(v, 1));
        expect(grade.white[1]).toBeGreaterThan(grade.white[2] + 0.05);
        expect(grade.white[1]).toBeCloseTo(0.81, 1);
        expect(grade.saturation).toBeGreaterThan(1.2);
    });

    it('leaves a good copy alone', () => {
        const grade = fitGrade(film());
        grade.black.forEach((v) => expect(v).toBeLessThan(0.02));
        grade.white.forEach((v) => expect(v).toBeGreaterThan(0.95));
        expect(grade.saturation).toBeLessThan(1.15);
    });

    it('does not color a black and white film', () => {
        expect(fitGrade(film(([r, g, b]) => { const l = (r + g + b) / 3; return [l, l, l]; })).saturation).toBe(1);
    });

    it('is not fooled by black bars around the picture', () => {
        const samples = film(cam, 5);
        expect(trimBars(samples)).toEqual({ left: 0, top: 5, right: W, bottom: H - 5 });
        fitGrade(samples).black.forEach((v) => expect(v).toBeGreaterThan(0.05));
    });

    it('needs enough of the film to say anything', () => {
        expect(fitGrade([])).toBeNull();
        expect(fitGrade(film(cam).slice(0, 5))).toBeNull();
        expect(fitGrade(Array.from({ length: 24 }, () => scene(1, () => [0, 0, 0])))).toBeNull();
    });
});

describe('the filter chain', () => {
    const decode = (filter) => Buffer.from(filter.match(/custom_shader_bin=([0-9a-f]+)/)[1], 'hex').toString();

    it('fetches GPU-decoded frames first, or the player shows the plain picture', () => {
        expect(buildFilter(null).startsWith('format=fmt=yuv420p,lavfi=[')).toBe(true);
    });

    it('scales to 4K whatever the shape, never down', () => {
        expect(buildFilter(null)).toContain('max(1\\,min(3840/iw\\,2160/ih))');
    });

    it('corrects the colors only once they are known', () => {
        const grade = { black: [0.02, 0.04, 0.01], white: [0.77, 0.77, 0.72], gamma: [1.03, 1.01, 1.03], saturation: 1.4 };
        expect(decode(buildFilter(null))).not.toContain('neo color correction');
        expect(decode(buildFilter(grade))).toContain('neo color correction');
        expect(decode(buildFilter(grade))).toContain('vec3(0.02000,0.04000,0.01000)');
        // Cleaned before it is enlarged, sharpened after.
        const stages = buildShader(grade).match(/\/\/!HOOK \w+/g).map((line) => line.slice(8));
        expect(stages.slice(0, 3)).toEqual(['LUMA', 'CHROMA', 'MAIN']);
        expect(new Set(stages.slice(3))).toEqual(new Set(['OUTPUT']));
    });
});

describe('samples across the film', () => {
    it('are spread over all of it, without the logos and credits', () => {
        const points = samplePoints(7200);
        expect(points).toHaveLength(24);
        expect(points[0]).toBeGreaterThan(120);
        expect(points[23]).toBeLessThan(7200 * 0.92);
        const gaps = points.slice(1).map((at, i) => at - points[i]);
        expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1.01);
    });

    it('go on when some fail, a few at a time', async () => {
        let running = 0;
        let most = 0;
        const read = async (at) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 1)); running--; if (Math.round(at) % 5 === 0) throw new Error('x'); return { at }; };
        const samples = await sampleFilm(7200, read, { cancelled: false });
        expect(most).toBeLessThanOrEqual(2);
        expect(samples.length).toBeGreaterThan(12);
        expect(await sampleFilm(7200, read, { cancelled: true })).toEqual([]);
    });
});

describe('the choice, per title', () => {
    beforeEach(() => mockStorage.clear());

    it('is remembered for the title, and off for others', () => {
        settings.setEnhanced('tt1', true);
        expect(settings.isEnhanced('tt1')).toBe(true);
        expect(settings.isEnhanced('tt2')).toBe(false);
        settings.setEnhanced('tt1', false);
        expect(settings.isEnhanced('tt1')).toBe(false);
    });

    it('keeps the color correction of the last files', () => {
        for (let i = 0; i < 60; i++) settings.saveGrade(`file${i}`, { saturation: i });
        expect(settings.loadGrade('file59')).toEqual({ saturation: 59 });
        expect(settings.loadGrade('file0')).toBeNull();
    });
});

describe('in the player', () => {
    const shell = () => {
        const listeners = [];
        const sent = [];
        return { sent, send: (event, args) => sent.push([event, args]), on: (event, fn) => listeners.push([event, fn]), off: (event, fn) => { const i = listeners.findIndex(([e, f]) => e === event && f === fn); if (i >= 0) listeners.splice(i, 1); },
            say: (name, data) => listeners.filter(([e]) => e === 'mpv-prop-change').forEach(([, fn]) => fn({ name, data })), filters: () => sent.filter(([e, a]) => e === 'mpv-set-prop' && a[0] === 'vf').map(([, a]) => a[1]), listeners };
    };

    it('puts the filters back when the Shell clears them', () => {
        const transport = shell();
        const enhancer = createEnhancer(transport);
        enhancer.set('A');
        expect(transport.filters()).toEqual(['A']);
        transport.say('vf', 'A');
        transport.say('vf', ''); // the Shell does this once it knows the video's height
        expect(transport.filters()).toEqual(['A', 'A']);
        enhancer.set('B');
        expect(transport.filters()).toEqual(['A', 'A', 'B']);
    });

    it('stops trying when the player will not take them', () => {
        const transport = shell();
        const enhancer = createEnhancer(transport);
        enhancer.set('A');
        for (let i = 0; i < 50; i++) transport.say('vf', '');
        expect(transport.filters().length).toBeLessThan(10);
    });

    it('leaves the next video plain when it is closed', () => {
        const transport = shell();
        const enhancer = createEnhancer(transport);
        enhancer.set('A');
        enhancer.dispose();
        expect(transport.filters()).toEqual(['A', '']);
        expect(transport.listeners).toHaveLength(0);
        transport.say('vf', '');
        expect(transport.filters()).toEqual(['A', '']);
    });

    it('sends nothing for a video that is not enhanced', () => {
        const transport = shell();
        const enhancer = createEnhancer(transport);
        enhancer.set('');
        transport.say('vf', '');
        enhancer.dispose();
        expect(transport.filters()).toEqual([]);
    });
});

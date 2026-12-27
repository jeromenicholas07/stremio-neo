// "4K Enhance": a poor copy of a film gets its colors corrected from samples
// taken across the whole film, and is cleaned, sharpened and scaled to 4K by
// the player's own filter chain.
const mockStorage = new Map();
global.localStorage = { getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null), setItem: (k, v) => mockStorage.set(k, String(v)), removeItem: (k) => mockStorage.delete(k) };

const { fitGrade, trimBars } = require('../src/services/enhance/grade');
const { buildFilter, buildShader } = require('../src/services/enhance/shader');
const { measure, measureSoftness, findScreen } = require('../src/services/enhance/look');
const { samplePoints, sampleFilm, study } = require('../src/services/enhance/sampler');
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
        grade.black.forEach((v) => expect(v).toBeLessThan(0.01));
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
        expect(grade).toEqual({ black: [0, 0, 0], white: [1, 1, 1], gamma: [1, 1, 1], saturation: 1 });
    });

    // Bright scenes, as a phone recorded them off a screen: greyer, not lighter.
    const bright = (white, black = 0.03) => film(([r, g, b]) => [r, g, b].map((v) => black + (white - black) * v ** 0.45));

    it('does not darken a bright film', () => {
        const { gamma, black } = fitGrade(bright(0.6));
        gamma.forEach((v) => expect(v).toBeLessThan(1.1));
        // Nor loses its shadows: a little of the grey over them stays.
        black.forEach((v) => expect(v).toBeLessThan(0.031));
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
        const order = ['LUMA', 'CHROMA', 'MAIN', 'OUTPUT'];
        expect(stages).toEqual([...stages].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
        expect(new Set(stages)).toEqual(new Set(order));
    });

    const cam = { width: 1920, height: 1080, softness: 1.8, need: 1, rough: 0, screen: null };

    it('only enlarges a copy that is already good', () => {
        const filter = buildFilter({ black: [0, 0, 0], white: [1, 1, 1], gamma: [1, 1, 1], saturation: 1 }, { ...cam, softness: 0.9, need: 0 });
        expect(filter).not.toContain('hqdn3d');
        expect(filter).not.toContain('deband');
        // Nothing drawn over it at all.
        expect(filter).not.toContain('custom_shader_bin');
        expect(filter).toContain('upscaler=ewa_lanczossharp');
    });

    it('smooths rainbow stripes out of a poor copy only', () => {
        expect(decode(buildFilter(null, cam))).toContain('neo ripples');
        // Before the colors are corrected, which would bring them out.
        const shader = decode(buildFilter({ black: [0.1, 0.1, 0.1], white: [0.8, 0.8, 0.8], gamma: [1, 1, 1], saturation: 1.3 }, cam));
        expect(shader.lastIndexOf('neo ripples')).toBeLessThan(shader.indexOf('neo color correction'));
    });

    it('takes out as much blur as the copy has', () => {
        const reach = (softness) => Math.max(...decode(buildFilter(null, { ...cam, softness })).match(/_texOff\((\d+)\.0\*d\)/g).map((tap) => Number(tap.match(/\d+/)[0])));
        expect(reach(2.5)).toBeGreaterThan(reach(1.5));
        expect(decode(buildFilter(null, { ...cam, softness: 1 }))).not.toContain('neo correct the guess');
    });

    it('cuts a filmed screen out and gives it its own shape', () => {
        const filter = buildFilter(null, { ...cam, screen: { corners: [[0.1, 0.1], [0.9, 0.15], [0.92, 0.85], [0.08, 0.8]], aspect: 2.24 } });
        expect(decode(filter)).toContain('neo straighten the screen');
        expect(filter).toContain('w=3840:h=1714');
        // Else the player stretches it back to the whole picture's proportions.
        expect(filter.endsWith(',setsar=1]')).toBe(true);
        expect(buildFilter(null, cam)).not.toContain('setsar');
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
    const edges = (sigma) => Array.from({ length: 6 }, (_, k) => draw(640, 120, (x) => {
        const at = (x * 640 + k * 7) % 80;
        return 0.5 + 0.3 * erf((at < 40 ? at - 20 : 60 - at) / (sigma * Math.SQRT2));
    }));

    it.each([1.2, 1.7, 2.4, 3.2])('measures a blur of %s pixels', (sigma) => {
        expect(Math.abs(measureSoftness(edges(sigma)) - sigma)).toBeLessThan(Math.max(0.25, sigma * 0.15)); // reads a little high on sharp edges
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

    it('says nothing from too few pictures', () => {
        expect(study([], null)).toBeNull();
        const few = filmed(tilted).slice(0, 3).map((whole) => ({ width: 480, height: 270, whole, colors: whole, detail: whole }));
        expect(study(few, null)).toBeNull();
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
        const samples = await sampleFilm(7200, read, { signal: new AbortController().signal });
        expect(most).toBeLessThanOrEqual(2);
        expect(samples.length).toBeGreaterThan(12);
        const stopped = new AbortController();
        stopped.abort();
        expect(await sampleFilm(7200, read, { signal: stopped.signal })).toBeNull();
    });

    it('carry on where they were stopped, and say how far they are', async () => {
        const have = new Map();
        const first = new AbortController();
        const seen = [];
        const read = async (at) => { seen.push(at); return { at }; };
        const progress = [];
        expect(await sampleFilm(7200, read, { signal: first.signal, lanes: 1, have, onProgress: (done) => { progress.push(done); if (done === 10) first.abort(); } })).toBeNull();
        expect(have.size).toBe(10);
        const samples = await sampleFilm(7200, read, { signal: new AbortController().signal, have, onProgress: (done, total) => progress.push(`${done}/${total}`) });
        expect(seen).toHaveLength(24); // none twice
        expect(samples.map(({ at }) => at)).toEqual(samplePoints(7200));
        expect(progress.slice(0, 12)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, '10/24']);
        expect(progress[progress.length - 1]).toBe('24/24');
    });

    it('give up on a file that cannot be read', async () => {
        let tries = 0;
        const read = async () => { tries++; throw new Error('x'); };
        expect(await sampleFilm(7200, read, { signal: new AbortController().signal, lanes: 4 })).toEqual([]);
        expect(tries).toBeLessThan(12);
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

    it('never gives one film what it found out about another', () => {
        const key = settings.studyKeyOf;
        const named = { filename: 'Film.2020.mkv', videoSize: 5000 };
        // The same file from another place, and played again later.
        expect(key('tt1', { url: 'https://a/x', behaviorHints: named })).toBe(key('tt1', { url: 'https://b/y', behaviorHints: named }));
        // Names that say nothing: another title, or another address.
        const plain = { url: 'https://a/video.mp4' };
        expect(key('tt1', plain)).toBe(key('tt1', { ...plain }));
        expect(key('tt1', plain)).not.toBe(key('tt2', plain));
        expect(key('tt1', plain)).not.toBe(key('tt1', { url: 'https://a/other/video.mp4' }));
        expect(key('tt1', { infoHash: 'aa', fileIdx: 0 })).not.toBe(key('tt1', { infoHash: 'aa', fileIdx: 1 }));
        // An address can hold a private key.
        expect(key('tt1', { url: 'https://a/SECRET/video.mp4' })).not.toContain('SECRET');
    });

    it('is kept while the page is open when it cannot be stored', () => {
        const { setItem } = global.localStorage;
        global.localStorage.setItem = () => { throw new Error('quota'); };
        settings.setEnhanced('tt-full', true);
        settings.saveStudy('full', { look: 'x' });
        expect(settings.isEnhanced('tt-full')).toBe(true);
        expect(settings.loadStudy('full')).toEqual({ look: 'x' });
        global.localStorage.setItem = setItem;
        settings.setEnhanced('tt-full', false);
        expect(settings.isEnhanced('tt-full')).toBe(false);
    });

    it('keeps what it found out about the last files', () => {
        for (let i = 0; i < 160; i++) settings.saveStudy(`file${i}`, { look: i });
        expect(settings.loadStudy('file159')).toEqual({ look: 159 });
        expect(settings.loadStudy('file0')).toBeNull();
    });
});

describe('in the player', () => {
    const shell = () => {
        const listeners = [];
        const sent = [];
        return { sent, send: (event, args) => sent.push([event, args]), on: (event, fn) => listeners.push([event, fn]), off: (event, fn) => { const i = listeners.findIndex(([e, f]) => e === event && f === fn); if (i >= 0) listeners.splice(i, 1); },
            say: (name, data) => listeners.filter(([e]) => e === 'mpv-prop-change').forEach(([, fn]) => fn({ name, data })), filters: () => sent.filter(([e, a]) => e === 'mpv-set-prop' && a[0] === 'vf').map(([, a]) => a[1]), listeners };
    };

    // The Shell, with a way to load files as the player does.
    const player = () => {
        const transport = shell();
        const files = new Set();
        const enhancer = createEnhancer(transport, (listener) => { files.add(listener); return () => files.delete(listener); });
        return { transport, files, enhancer, filters: transport.filters, load: () => files.forEach((listener) => listener()), picture: () => transport.say('video-params', { w: 1920, h: 1080, gamma: 'bt.1886' }) };
    };

    it('clears what a page before this one left on the player, once', () => {
        const first = player();
        first.load();
        first.load();
        expect(first.filters()).toEqual(['']);
        const second = player();
        second.load();
        second.enhancer.dispose();
        expect(second.filters()).toEqual([]);
    });

    // Without Vulkan, a file loading with the filters in place shows nothing.
    it('adds the filters only once there is a picture, for every file', () => {
        const { enhancer, filters, load, picture } = player();
        enhancer.set('A');
        load();
        expect(filters()).toEqual([]);
        picture();
        expect(filters()).toEqual(['A']);
        load(); // the next episode: off before it loads
        expect(filters()).toEqual(['A', '']);
        enhancer.set('B');
        expect(filters()).toEqual(['A', '']);
        picture();
        expect(filters()).toEqual(['A', '', 'B']);
    });

    it('puts the filters back when the Shell clears them', () => {
        const { transport, enhancer, filters, load, picture } = player();
        enhancer.set('A');
        load();
        transport.say('vf', ''); // nothing to put back before there is a picture
        picture();
        expect(filters()).toEqual(['A']);
        transport.say('vf', 'A');
        transport.say('vf', ''); // the Shell does this once it knows the video's height
        expect(filters()).toEqual(['A', 'A']);
        enhancer.set('B');
        expect(filters()).toEqual(['A', 'A', 'B']);
        enhancer.set(''); // turned off while watching
        transport.say('vf', '');
        expect(filters()).toEqual(['A', 'A', 'B', '']);
        enhancer.set('B');
        expect(filters()).toEqual(['A', 'A', 'B', '', 'B']);
    });

    it('leaves an HDR film alone, and does the plain one after it', () => {
        const { transport, enhancer, filters, load, picture } = player();
        enhancer.set('A');
        load();
        transport.say('video-params', { w: 3840, h: 2160 }); // mpv knows the size first
        transport.say('video-params', { w: 3840, h: 2160, gamma: 'pq' });
        transport.say('vf', '');
        expect(filters()).toEqual([]);
        load();
        picture();
        expect(filters()).toEqual(['A']);
    });

    it('stops trying when the player will not take them', () => {
        const { transport, enhancer, filters, picture } = player();
        enhancer.set('A');
        picture();
        for (let i = 0; i < 50; i++) transport.say('vf', '');
        expect(filters().length).toBeLessThan(10);
    });

    it('leaves the next video plain when it is closed', () => {
        const { transport, files, enhancer, filters, picture } = player();
        enhancer.set('A');
        picture();
        enhancer.dispose();
        expect(filters()).toEqual(['A', '']);
        expect(transport.listeners).toHaveLength(0);
        expect(files.size).toBe(0);
        transport.say('vf', '');
        expect(filters()).toEqual(['A', '']);
    });

    it('sends nothing for a video that is not enhanced', () => {
        const { transport, enhancer, filters, load, picture } = player();
        enhancer.set('');
        load();
        picture();
        transport.say('vf', '');
        enhancer.dispose();
        expect(transport.sent).toEqual([]);
        expect(filters()).toEqual([]);
    });
});

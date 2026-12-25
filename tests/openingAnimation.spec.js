// Copyright (C) 2017-2026 Smart code 203358507

// The script in index.html that runs the opening animation. It covers the whole
// window, so it must always go away.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?neoSplash[\s\S]*?)<\/script>/)[1];

// worker: 'draws', 'late' (is never done), 'silent' (never answers), 'fails', or null (not possible)
function open({ shell = true, search = '', opened = null, storage = true, worker = 'draws', still = false, app = true, hidden = false } = {}) {
    const timers = [];
    const sent = [];
    const listeners = {};
    const classes = [];
    const workers = [];
    let now = 0;
    const later = (run, ms) => {
        const timer = { run, at: now + ms };
        timers.push(timer);
        return timer;
    };
    const canvas = { transferControlToOffscreen: () => ({ offscreen: true }) };
    const splash = {
        removed: false,
        remove() { this.removed = true; },
        classList: { add: (name) => classes.push(name), contains: (name) => classes.includes(name) },
        addEventListener(name, listener) { this[name] = listener; },
        querySelector: () => canvas,
    };
    const session = { neo_opened: opened };
    class Worker {
        constructor() {
            if (worker === null) throw new Error('no workers here');
            this.got = [];
            this.stopped = false;
            workers.push(this);
        }

        postMessage(message) {
            this.got.push(message);
            if (message.canvas && worker === 'fails') later(() => this.onmessage({ data: 'failed' }), 40);
            if (message.start && ['draws', 'late'].includes(worker)) later(() => this.onmessage({ data: 'drawn' }), 30);
            if (message.start && worker === 'draws') later(() => this.onmessage({ data: 'calm' }), 1530);
            if (message.behind && worker === 'draws') later(() => this.onmessage({ data: 'smooth' }), 90);
        }

        terminate() { this.stopped = true; }
    }
    const window = {
        chrome: shell ? { webview: { postMessage: (message) => sent.push(JSON.parse(message).args) } } : {},
        document: { getElementById: (id) => id === 'neo-splash' ? splash : { textContent: 'code', remove() {} } },
        location: { search },
        get sessionStorage() {
            if (!storage) throw new Error('blocked');
            return { getItem: (key) => session[key], setItem: (key, value) => { session[key] = value; } };
        },
        performance: { now: () => now },
        innerWidth: 1000,
        innerHeight: 600,
        devicePixelRatio: 1.5,
        matchMedia: () => ({ matches: still }),
        URL: { createObjectURL: () => 'blob:x' },
        Blob: class {},
        Worker,
        setTimeout: later,
        clearTimeout: (timer) => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1); },
        requestAnimationFrame: (run) => hidden || later(run, 16),
        addEventListener: (name, listener) => { listeners[name] = listener; },
        removeEventListener: (name) => { delete listeners[name]; },
    };
    window.window = window;
    vm.runInNewContext(script, window);
    // The script tag after the app's own
    if (app) later(() => window.neoSplash && window.neoSplash.start(), 250);
    const wait = (ms) => {
        const until = now + ms;
        for (;;) {
            const next = timers.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            timers.splice(timers.indexOf(next), 1);
            now = Math.max(now, next.at);
            next.run();
        }
        now = until;
    };
    return { window, splash, classes, sent, listeners, workers, wait };
}

describe('opening animation', () => {
    it('lifts the app\'s still logo, plays to the end, then goes', () => {
        const page = open();
        page.wait(250);
        expect(page.classes).toEqual(['on']);
        expect(page.sent).toEqual([['app-error']]);
        expect(page.workers[0].got.slice(1)).toEqual([{ width: 1500, height: 900 }, { start: true }]);
        page.window.neoSplash.ready();
        page.wait(1520);
        expect(page.classes).toEqual(['on']);
        page.wait(10);
        expect(page.classes).toEqual(['on', 'over']);
        // The app is painted behind it first
        page.wait(110);
        expect(page.classes).toEqual(['on', 'over']);
        page.wait(20);
        expect(page.classes).toEqual(['on', 'over', 'off']);
        page.wait(500);
        expect(page.splash.removed).toBe(true);
        expect(page.workers[0].stopped).toBe(true);
        expect(page.listeners).toEqual({});
    });

    it('waits for a slow start, and ends at once when Neo is ready', () => {
        const page = open();
        page.wait(4000);
        expect(page.classes).toEqual(['on']);
        page.window.neoSplash.ready();
        page.wait(130);
        expect(page.classes).toEqual(['on', 'over', 'off']);
    });

    it('waits for an animation that takes longer, but not for ever', () => {
        const page = open({ worker: 'late' });
        page.window.neoSplash.ready();
        page.wait(3200);
        expect(page.classes).toEqual(['on']);
        page.wait(150);
        expect(page.classes).toEqual(['on', 'over']);
        page.wait(450);
        expect(page.classes).toEqual(['on', 'over', 'off']);
    });

    it('goes in a hidden window too, which has no frames', () => {
        const page = open({ hidden: true });
        page.window.neoSplash.ready();
        page.wait(1800);
        expect(page.classes).toEqual(['on', 'over']);
        page.wait(1000);
        expect(page.splash.removed).toBe(true);
    });

    it('ends sooner on a click, but not before there is something to see', () => {
        const page = open();
        page.wait(300);
        page.listeners.pointerdown();
        expect(page.classes).toEqual(['on']);
        page.window.neoSplash.ready();
        page.wait(40);
        expect(page.classes).toEqual(['on', 'over', 'off']);
    });

    it('ends sooner on a click while the app is painted behind it, too', () => {
        const page = open();
        page.window.neoSplash.ready();
        page.wait(1800);
        expect(page.classes).toEqual(['on', 'over']);
        page.splash.pointerdown();
        expect(page.classes).toEqual(['on', 'over', 'off']);
        page.wait(600);
        expect(page.classes).toEqual(['on', 'over', 'off']);
        expect(page.splash.removed).toBe(true);
    });

    it('follows the window\'s size, which is only known once the still logo is gone', () => {
        const page = open();
        page.wait(300);
        page.window.innerWidth = 2000;
        page.listeners.resize();
        expect(page.workers[0].got.at(-1)).toEqual({ width: 3000, height: 900 });
    });

    it.each([
        ['there are no workers', { worker: null }, 1290],
        ['drawing fails', { worker: 'fails' }, 1290],
        ['the worker never answers', { worker: 'silent' }, 1990],
        ['less motion is wanted', { still: true }, 1290],
        ['asked for', { search: '?splash=plain' }, 1290],
    ])('shows the plain logo when %s', (_, options, ms) => {
        const page = open(options);
        page.window.neoSplash.ready();
        page.wait(ms - 60);
        expect(page.classes).toContain('plain');
        expect(page.classes).not.toContain('off');
        page.wait(60);
        expect(page.classes.filter((name) => name === 'plain')).toHaveLength(1);
        expect(page.classes.at(-1)).toBe('off');
        page.wait(500);
        expect(page.splash.removed).toBe(true);
        expect(page.workers.every(({ stopped }) => stopped)).toBe(true);
    });

    it('starts, and goes, even when the app\'s script never comes', () => {
        const page = open({ app: false });
        page.wait(2900);
        expect(page.classes).toEqual([]);
        page.wait(200);
        expect(page.classes).toEqual(['on']);
        page.wait(13000);
        expect(page.splash.removed).toBe(true);
    });

    it.each(['draws', 'silent', 'fails', null])('never stays when Neo doesn\'t start (worker: %s)', (worker) => {
        const page = open({ worker });
        page.wait(13000);
        expect(page.splash.removed).toBe(true);
    });

    it('is not shown in a browser, on a Mac or when the page reloads', () => {
        for (const page of [open({ shell: false }), open({ opened: '1' })]) {
            expect(page.splash.removed).toBe(true);
            expect(page.window.neoSplash).toBeUndefined();
            page.wait(13000);
            expect(page.sent).toEqual([]);
            expect(page.workers).toEqual([]);
        }
        expect(open({ shell: false, search: '?v=1&splash' }).splash.removed).toBe(false);
        expect(open({ storage: false }).splash.removed).toBe(false);
    });

    describe('the drawing', () => {
        const drawing = fs.readFileSync(path.join(__dirname, '..', 'src', 'openingAnimation.js'), 'utf8');
        const read = () => vm.runInNewContext(`${drawing}
            ({ CALM_AT, SWEEP, MOTION, SPACING, DOT, DUST, R: HALF_DIAGONAL, values: Array.from(scatterDots()) })`, { self: {} });
        const { CALM_AT, SWEEP, MOTION, SPACING, DOT, DUST, R, values } = read();
        const dots = Array.from({ length: values.length / 8 }, (_, i) => {
            const [x, y, kind] = values.slice(i * 8, i * 8 + 3);
            return { x: x * R, y: y * R, kind };
        });

        it('has all dots in line, melted and black before it says that the logo stands still', () => {
            const ends = ['linedUp', 'melted', 'dark'].map((name) => Number(MOTION.match(new RegExp(`float ${name}\\(.*smoothstep\\([\\d.]+, ([\\d.]+)`))[1]));
            // The left end of the ribbon is the last
            expect(Math.max(...ends) + SWEEP).toBeLessThan(CALM_AT);
            // The page's limit is only for when it gets stuck
            expect(Number(script.match(/DRAWN_MS = (\d+)/)[1])).toBeGreaterThan(CALM_AT * 1000 + 500);
        });

        describe('in its worker', () => {
            const play = () => {
                const sent = [];
                const drawn = [];
                let next = null;
                const self = { postMessage: (message) => sent.push(message), requestAnimationFrame: (frame) => { next = frame; } };
                vm.runInNewContext(`${drawing}\ncreateScene = () => (time) => drawn.push(time);`, { self, drawn });
                [{ canvas: {} }, { width: 1600, height: 900 }, { start: true }].forEach((data) => self.onmessage({ data }));
                return { self, sent, drawn, pictures: (...times) => times.forEach((now) => next(now)) };
            };
            const every10 = (from, to) => Array.from({ length: (to - from) / 10 }, (_, i) => from + i * 10);

            it('goes on where it was after a hitch, and says when the logo stands still', () => {
                const { sent, drawn, pictures } = play();
                pictures(1000, 1010, 1020, 1400, 1410);
                expect(drawn.map((time) => Math.round(time * 1000))).toEqual([0, 10, 20, 60, 70]);
                expect(sent).toEqual(['drawn']);
                pictures(...every10(1420, 5000));
                expect(sent).toEqual(['drawn', 'calm']);
            });

            it('says when pictures come in time again after the app was painted behind it', () => {
                const { self, sent, pictures } = play();
                pictures(...every10(1000, 3000));
                self.onmessage({ data: { behind: true } });
                pictures(...every10(3000, 3050), 3150, ...every10(3160, 3230));
                expect(sent).toEqual(['drawn', 'calm']);
                pictures(...every10(3230, 4000));
                expect(sent).toEqual(['drawn', 'calm', 'smooth']);
            });
        });

        it('has the dust first, behind everything else', () => {
            expect(dots.findIndex(({ kind }) => kind !== 2)).toBe(DUST);
            expect(dots.slice(DUST).filter(({ kind }) => kind === 2)).toEqual([]);
        });

        it('fills the whole logo and its play button, and nothing else', () => {
            const [ribbon, button] = [0, 1].map((kind) => dots.filter((dot) => dot.kind === kind));
            // How big both shapes are with a rim around them, or without the outermost part
            const diamond = (rim) => 98891 + 1184 * rim + Math.PI * rim ** 2;
            const play = (rim) => 9401 + 404 * rim + Math.PI * rim ** 2;
            const rim = SPACING / 2 - DOT;
            expect(ribbon.length * SPACING ** 2 / diamond(rim)).toBeCloseTo(1, 1);
            expect(button.length * SPACING ** 2 / play(rim)).toBeCloseTo(1, 1);
            // No dot sticks out of them: how far the middle of the outermost is from the edge
            const inDiamond = ({ x, y }) => 159 - Math.max(Math.abs(x + y), Math.abs(y - x)) * Math.SQRT1_2;
            const inPlay = ({ x, y }) => Math.min(x + 36, 11 - ((x - 64) * 60 + Math.abs(y - 10) * 89) / Math.hypot(60, 89));
            expect(Math.min(...ribbon.map(inDiamond))).toBeCloseTo(DOT, 1);
            expect(Math.min(...button.map(inPlay))).toBeCloseTo(DOT, 1);
        });

        it('is the same every time', () => {
            expect(read().values).toEqual(values);
        });
    });
});

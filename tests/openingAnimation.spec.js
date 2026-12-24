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
            if (message.start && worker === 'draws') later(() => this.onmessage({ data: 'calm' }), 2230);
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
        page.wait(2220);
        expect(page.classes).toEqual(['on']);
        page.wait(10);
        expect(page.classes).toEqual(['on', 'over']);
        page.wait(40);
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
        page.wait(40);
        expect(page.classes).toEqual(['on', 'over', 'off']);
    });

    it('waits for an animation that takes longer, but not for ever', () => {
        const page = open({ worker: 'late' });
        page.window.neoSplash.ready();
        page.wait(3200);
        expect(page.classes).toEqual(['on']);
        page.wait(150);
        expect(page.classes).toEqual(['on', 'over', 'off']);
    });

    it('goes in a hidden window too, which has no frames', () => {
        const page = open({ hidden: true });
        page.window.neoSplash.ready();
        page.wait(2500);
        expect(page.classes).toEqual(['on', 'over']);
        page.wait(800);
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
            ({ moments: [0, FLAT_AT, TURN_AT, TURN_AT + TURN, CALM_AT], SPACING, DUST, R: HALF_DIAGONAL, values: Array.from(scatterDots()) })`, { self: {} });
        const { moments, SPACING, DUST, R, values } = read();
        const dots = Array.from({ length: values.length / 8 }, (_, i) => {
            const [x, y, kind] = values.slice(i * 8, i * 8 + 3);
            return { x: x * R, y: y * R, kind };
        });
        // The play button without its rounded corners, which is a little less than all of it
        const within = ({ x, y }) => x > -25 && Math.abs(y - 10) < 60 * (64 - x) / 89;

        it('has the logo open and its play button turned over before it ends', () => {
            expect(moments.every((moment, i) => !i || moment > moments[i - 1])).toBe(true);
            // The page's limit is only for when it gets stuck
            expect(Number(script.match(/DRAWN_MS = (\d+)/)[1])).toBeGreaterThan(moments.at(-1) * 1000 + 500);
        });

        it('goes on where it was after a hitch, and says when the logo is there to stay', () => {
            const sent = [];
            const drawn = [];
            let next = null;
            const self = { postMessage: (message) => sent.push(message), requestAnimationFrame: (frame) => { next = frame; } };
            vm.runInNewContext(`${drawing}\ncreateScene = () => (time) => drawn.push(time);`, { self, drawn });
            self.onmessage({ data: { canvas: {} } });
            self.onmessage({ data: { width: 1600, height: 900 } });
            self.onmessage({ data: { start: true } });
            [1000, 1010, 1020, 1400, 1410].forEach((now) => next(now));
            expect(drawn.map((time) => Math.round(time * 1000))).toEqual([0, 10, 20, 60, 70]);
            expect(sent).toEqual(['drawn']);
            for (let now = 1420; now < 5000; now += 10) next(now);
            expect(sent).toEqual(['drawn', 'calm']);
        });

        it('has the dust first, behind everything else', () => {
            expect(dots.findIndex(({ kind }) => kind !== 2)).toBe(DUST);
            expect(dots.slice(DUST).filter(({ kind }) => kind === 2)).toEqual([]);
        });

        it('fills the whole logo and nothing else', () => {
            const [ribbon, button] = [0, 1].map((kind) => dots.filter((dot) => dot.kind === kind));
            // How big both shapes are with a rim around them, or without the outermost part:
            // the dots stay clear of the edges
            const diamond = (rim) => 98891 + 1184 * rim + Math.PI * rim ** 2;
            const play = (rim) => 9401 + 404 * rim + Math.PI * rim ** 2;
            const size = SPACING * 0.53;
            expect(ribbon.length * SPACING ** 2 / (diamond(-size) - play(2.2 + size))).toBeCloseTo(1, 1);
            expect(button.length * SPACING ** 2 / play(-0.7 * size)).toBeCloseTo(1, 1);
            const outside = ({ x, y }) => Math.max(Math.abs(x + y), Math.abs(y - x)) * Math.SQRT1_2 > 159;
            expect(dots.slice(DUST).filter(outside)).toEqual([]);
            expect(ribbon.filter(within)).toEqual([]);
        });

        it('is the same every time', () => {
            expect(read().values).toEqual(values);
        });
    });
});

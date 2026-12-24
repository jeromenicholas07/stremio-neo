// Copyright (C) 2017-2026 Smart code 203358507

// The script in index.html that runs the opening animation. It covers the whole
// window, so it must always go away.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?neoSplash[\s\S]*?)<\/script>/)[1];

// worker: 'draws', 'silent' (never answers), 'fails', or null (not possible)
function open({ shell = true, search = '', opened = null, storage = true, worker = 'draws', still = false, app = true } = {}) {
    const timers = [];
    const sent = [];
    const listeners = {};
    const classes = [];
    const workers = [];
    let now = 0;
    const later = (run, ms) => timers.push({ run, at: now + ms });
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
            if (message.start && worker === 'draws') later(() => this.onmessage({ data: 'drawn' }), 30);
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
        page.wait(1900);
        expect(page.classes).toEqual(['on']);
        page.wait(50);
        expect(page.classes).toEqual(['on', 'off']);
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
        expect(page.classes).toEqual(['on', 'off']);
    });

    it('ends sooner on a click, but not before there is something to see', () => {
        const page = open();
        page.wait(300);
        page.listeners.pointerdown();
        expect(page.classes).toEqual(['on']);
        page.window.neoSplash.ready();
        expect(page.classes).toEqual(['on', 'off']);
    });

    it('follows the window\'s size, which is only known once the still logo is gone', () => {
        const page = open();
        page.wait(300);
        page.window.innerWidth = 2000;
        page.listeners.resize();
        expect(page.workers[0].got.at(-1)).toEqual({ width: 3000, height: 900 });
    });

    it.each([
        ['there are no workers', { worker: null }, 1250],
        ['drawing fails', { worker: 'fails' }, 1250],
        ['the worker never answers', { worker: 'silent' }, 1950],
        ['less motion is wanted', { still: true }, 1250],
        ['asked for', { search: '?splash=plain' }, 1250],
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
            ({ moments: { FIRST_AT, LAST_AT, CLOSED_AT, CALM_AT }, turn: TURN, wanted: GRAINS, values: Array.from(scatterGrains()) })`, { self: {} });
        const { moments, turn, wanted, values } = read();
        const { FIRST_AT, LAST_AT, CLOSED_AT, CALM_AT } = moments;
        const grains = Array.from({ length: values.length / 11 }, (_, i) => {
            const [x, y, , , , , fromX, fromY, , , lands] = values.slice(i * 11, i * 11 + 11);
            return { x: x * 204, y: y * 204, fromX, fromY, lands };
        });

        it('has every piece turned and the logo closed before it ends', () => {
            expect([0, FIRST_AT, LAST_AT, LAST_AT + turn, CLOSED_AT, CALM_AT].every((moment, i, all) => !i || moment > all[i - 1])).toBe(true);
            expect(Math.min(...grains.map(({ lands }) => lands))).toBeGreaterThanOrEqual(FIRST_AT);
            expect(Math.max(...grains.map(({ lands }) => lands))).toBeLessThanOrEqual(LAST_AT);
            expect(Number(script.match(/DRAWN_MS = (\d+)/)[1])).toBe(CALM_AT * 1000);
        });

        it('fills the whole logo and nothing else', () => {
            expect(Math.abs(grains.length / wanted - 1)).toBeLessThan(0.02);
            const outside = ({ x, y }) => Math.abs(x + y) * Math.SQRT1_2 > 159 || Math.abs(y - x) * Math.SQRT1_2 > 159;
            expect(grains.filter(outside)).toEqual([]);
        });

        it('lets the grains come from every side and land in no order', () => {
            for (const side of [({ fromX }) => fromX > 0, ({ fromX }) => fromX < 0, ({ fromY }) => fromY > 0, ({ fromY }) => fromY < 0]) {
                expect(grains.filter(side).length / grains.length).toBeGreaterThan(0.4);
            }
            // Where a piece belongs says next to nothing about when it lands
            const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
            const alike = (one, other) => {
                const [a, b] = [mean(one), mean(other)];
                const spread = (list, middle) => Math.sqrt(mean(list.map((value) => (value - middle) ** 2)));
                return mean(one.map((value, i) => (value - a) * (other[i] - b))) / spread(one, a) / spread(other, b);
            };
            const times = grains.map(({ lands }) => lands);
            for (const place of [({ x }) => x, ({ y }) => y, ({ x, y }) => Math.hypot(x, y)]) {
                expect(Math.abs(alike(times, grains.map(place)))).toBeLessThan(0.15);
            }
        });

        it('is the same every time', () => {
            expect(read().values).toEqual(values);
        });
    });
});

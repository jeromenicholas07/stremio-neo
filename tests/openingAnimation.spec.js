// Copyright (C) 2017-2026 Smart code 203358507

// The script in index.html that runs the opening animation. It covers the whole
// window, so it must always go away.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?neoSplash[\s\S]*?)<\/script>/)[1];

function open({ shell = true, search = '', opened = null, storage = true } = {}) {
    const timers = [];
    const sent = [];
    const listeners = {};
    const classes = [];
    let now = 0;
    const splash = { removed: false, remove() { this.removed = true; }, classList: { add: (name) => classes.push(name) } };
    const session = { neo_opened: opened };
    const window = {
        chrome: shell ? { webview: { postMessage: (message) => sent.push(JSON.parse(message).args) } } : {},
        document: { getElementById: () => splash },
        location: { search },
        get sessionStorage() {
            if (!storage) throw new Error('blocked');
            return { getItem: (key) => session[key], setItem: (key, value) => { session[key] = value; } };
        },
        performance: { now: () => now },
        requestAnimationFrame: () => {}, // behind the still logo there may be none
        setTimeout: (run, ms) => timers.push({ run, at: now + ms }),
        addEventListener: (name, listener) => { listeners[name] = listener; },
        removeEventListener: (name) => { delete listeners[name]; },
    };
    window.window = window;
    vm.runInNewContext(script, window);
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
    return { window, splash, classes, sent, listeners, wait };
}

describe('opening animation', () => {
    it('lifts the app\'s still logo, plays to the end, then goes', () => {
        const page = open();
        page.wait(250);
        expect(page.classes).toEqual(['on']);
        expect(page.sent).toEqual([['app-error']]);
        page.window.neoSplash.ready();
        page.wait(700);
        expect(page.classes).toEqual(['on']);
        page.wait(100);
        expect(page.classes).toEqual(['on', 'off']);
        page.wait(400);
        expect(page.splash.removed).toBe(true);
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

    it('also ends when Neo was ready before the animation began', () => {
        const page = open();
        page.window.neoSplash.ready();
        expect(page.classes).toEqual([]);
        page.wait(1250);
        expect(page.classes).toEqual(['on', 'off']);
    });

    it('never stays when Neo doesn\'t start', () => {
        const page = open();
        page.wait(13000);
        expect(page.splash.removed).toBe(true);
    });

    it('is not shown in a browser, on a Mac or when the page reloads', () => {
        for (const page of [open({ shell: false }), open({ opened: '1' })]) {
            expect(page.splash.removed).toBe(true);
            expect(page.window.neoSplash).toBeUndefined();
            page.wait(13000);
            expect(page.sent).toEqual([]);
        }
        expect(open({ shell: false, search: '?v=1&splash' }).splash.removed).toBe(false);
        expect(open({ storage: false }).splash.removed).toBe(false);
    });
});

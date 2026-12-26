// Copyright (C) 2017-2026 Smart code 203358507

const { isWindowClosed, askWindowState } = require('../src/common/shellWindow');

describe('whether the window is open', () => {
    test('closed with the X, and with Alt+F4 in full screen', () => {
        expect(isWindowClosed({ visible: false, visibility: 0, isFullscreen: false })).toBe(true);
        expect(isWindowClosed({ visible: false, visibility: 1, isFullscreen: true })).toBe(true);
    });

    test('open, in a window and in full screen', () => {
        expect(isWindowClosed({ visible: true, visibility: 0, isFullscreen: false })).toBe(false);
        expect(isWindowClosed({ visible: true, visibility: 1, isFullscreen: true })).toBe(false);
        // What the shell says when the page has loaded.
        expect(isWindowClosed({ visible: true, visibility: 1, isFullscreen: false })).toBe(false);
        expect(isWindowClosed(null)).toBe(false);
    });

    test('asks in the only way the shell answers', () => {
        const sent = [];
        askWindowState((...message) => sent.push(message));
        expect(sent).toEqual([['win-set-visibility', { fullscreen: false }]]);
    });
});

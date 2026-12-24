// Copyright (C) 2017-2026 Smart code 203358507

const loadingProgress = require('../src/routes/Player/loadingProgress');

const MB = 1024 * 1024;

describe('loadingProgress', () => {
    it('counts anything but a torrent as full, and a torrent without news as empty', () => {
        expect(loadingProgress(null, null)).toBe(100);
        expect(loadingProgress(undefined, { peers: 3 })).toBe(100);
        expect(loadingProgress('abc', null)).toBe(0);
        expect(loadingProgress('abc', {})).toBe(0);
    });

    it('fills with peers, the first megabytes and speed, and leaves the rest for the video itself', () => {
        const at = (statistics) => loadingProgress('abc', { streamLen: 500 * MB, ...statistics });
        expect(at({ peers: 4 })).toBe(10);
        expect(at({ peers: 40 })).toBe(20);
        expect(at({ peers: 40, downloaded: 2 * MB })).toBe(55);
        expect(at({ peers: 40, downloaded: 2 * MB, downloadSpeed: MB })).toBe(65);
        expect(at({ peers: 40, downloaded: 100 * MB, downloadSpeed: 9 * MB })).toBe(99);
        // A big file needs more before it starts, up to 8 MB
        expect(loadingProgress('abc', { streamLen: 60000 * MB, downloaded: 4 * MB })).toBe(35);
    });
});

const path = require('path');
const {
    GB, MB, DEFAULT_SETTINGS, defaultLimit, mergeSettings, usedBytes, committedBytes, removable, checkRoom,
    nextToStart, retryDelayMs, safeName, videoExtension, fileNames, isInside,
} = require('../downloads/policy');

const ROOT = 'C:\\Videos\\Stremio Neo';
let order = 0;
const make = (patch) => ({
    id: `i${++order}`, order, kind: 'torrent', auto: false, status: 'queued', size: 2 * GB, received: 0, root: ROOT, ...patch,
});
const done = (patch) => make({ status: 'done', received: 2 * GB, ...patch });
const watched = (watchedAt, patch) => done({ auto: true, watchedAt, ...patch });
const room = (patch) => checkRoom({ limitBytes: 50 * GB, floorBytes: 20 * GB, freeBytes: 500 * GB, playingId: null, items: [], ...patch });

describe('default limit', () => {
    test('is 50 GB, or a quarter of the free space when that is smaller', () => {
        expect(defaultLimit(1000 * GB)).toBe(50 * GB);
        expect(defaultLimit(100 * GB)).toBe(25 * GB);
        expect(defaultLimit(NaN)).toBe(50 * GB);
    });
});

describe('settings', () => {
    test('ignores unknown keys and bad values, clamps the rest', () => {
        const next = mergeSettings({ limitBytes: 10 * GB }, {
            limitBytes: 1, floorBytes: 0, autoEnabled: 'yes', autoMaxQuality: '8k', evil: true, autoEpisodes: 99, root: 'C:\\',
        });
        expect(next.limitBytes).toBe(GB);
        expect(next.floorBytes).toBe(2 * GB);
        expect(next.autoEnabled).toBe(false);
        expect(next.autoMaxQuality).toBe('1080p');
        expect(next.autoEpisodes).toBe(5);
        expect(next).not.toHaveProperty('evil');
        expect(next).not.toHaveProperty('root');
    });

    test('a null or text limit leaves the old one alone', () => {
        expect(mergeSettings({ limitBytes: 10 * GB }, { limitBytes: null }).limitBytes).toBe(10 * GB);
        expect(mergeSettings({ limitBytes: 10 * GB }, { limitBytes: 'lots' }).limitBytes).toBe(10 * GB);
    });

    test('auto-download is off until someone turns it on', () => {
        expect(DEFAULT_SETTINGS.autoEnabled).toBe(false);
        expect(mergeSettings(null, null).autoEnabled).toBe(false);
    });
});

describe('space accounting', () => {
    test('a started download counts at its full size, a queued one at what is on disk', () => {
        const items = [done(), make({ reserved: true, received: 100 * MB, status: 'downloading' }), make({ received: 5 })];
        expect(usedBytes(items)).toBe(2 * GB + 100 * MB + 5);
        expect(committedBytes(items)).toBe(4 * GB + 5);
    });

    test('a file deleted by hand takes no space', () => {
        expect(usedBytes([done({ missing: 'file' })])).toBe(0);
    });
});

describe('room for a download', () => {
    test('fits exactly at the limit, and not one byte over', () => {
        const items = [done({ size: 48 * GB, received: 48 * GB })];
        expect(room({ item: make({ size: 2 * GB }), items })).toEqual({ ok: true, remove: [] });
        expect(room({ item: make({ size: 2 * GB + 1 }), items })).toEqual({ ok: false, reason: 'limit', missingBytes: 1 });
    });

    test('a torrent needs its size twice above the free-space floor', () => {
        const torrent = make({ size: 5 * GB });
        const direct = make({ size: 5 * GB, kind: 'direct' });
        expect(room({ item: torrent, freeBytes: 30 * GB }).ok).toBe(true);
        expect(room({ item: torrent, freeBytes: 30 * GB - 1 })).toEqual({ ok: false, reason: 'floor', missingBytes: 1 });
        expect(room({ item: direct, freeBytes: 25 * GB }).ok).toBe(true);
        expect(room({ item: direct, freeBytes: 25 * GB - 1 }).reason).toBe('floor');
    });

    test('space promised to a running download on the same drive is not promised twice', () => {
        const running = make({ kind: 'direct', status: 'downloading', reserved: true, size: 6 * GB, received: GB });
        const item = make({ kind: 'direct', size: 5 * GB });
        expect(room({ item, items: [running], freeBytes: 30 * GB }).ok).toBe(true);
        expect(room({ item, items: [running], freeBytes: 29 * GB }).reason).toBe('floor');
        expect(room({ item, items: [{ ...running, root: 'D:\\Films' }], freeBytes: 29 * GB }).ok).toBe(true);
    });

    test('what is already downloaded is not asked for again', () => {
        expect(room({ item: make({ kind: 'direct', size: 10 * GB, received: 9 * GB }), freeBytes: 21 * GB }).ok).toBe(true);
    });

    test('reports the full drive, which a bigger limit would not fix', () => {
        expect(room({ item: make({ size: 60 * GB }), freeBytes: 30 * GB }).reason).toBe('floor');
    });
});

describe('what may be removed', () => {
    const items = [
        done({ id: 'manual-watched', watchedAt: 1 }),
        done({ id: 'auto-unwatched', auto: true }),
        watched(30, { id: 'newer' }),
        watched(10, { id: 'oldest' }),
        watched(20, { id: 'playing' }),
        watched(5, { id: 'gone', missing: 'file' }),
        make({ id: 'half', auto: true, watchedAt: 2, status: 'paused', received: GB }),
    ];

    test('only finished, watched, automatic downloads that are not playing, oldest first', () => {
        expect(removable(items, 'playing').map(({ id }) => id)).toEqual(['oldest', 'newer']);
    });

    test('takes no more than it needs', () => {
        const need = room({ item: make({ size: GB }), items, limitBytes: committedBytes(items), playingId: 'playing' });
        expect(need).toEqual({ ok: true, remove: ['oldest'] });
    });

    test('removes nothing when it would not be enough', () => {
        const need = room({ item: make({ size: 5 * GB }), items, limitBytes: committedBytes(items), playingId: 'playing' });
        expect(need).toEqual({ ok: false, reason: 'limit', missingBytes: GB });
    });

    test('a file on another drive is not removed to free this one', () => {
        const other = watched(1, { id: 'other-drive', root: 'D:\\Films' });
        const here = watched(2, { id: 'here' });
        const need = room({ item: make({ kind: 'direct', size: 2 * GB }), items: [other, here], freeBytes: 20 * GB });
        expect(need).toEqual({ ok: true, remove: ['here'] });
    });

    test('never offers a manual or unwatched download, whatever the pressure', () => {
        for (let round = 0; round < 500; round++) {
            const pool = Array.from({ length: 8 }, () => make({
                auto: Math.random() < 0.5,
                status: Math.random() < 0.7 ? 'done' : 'paused',
                watchedAt: Math.random() < 0.5 ? Math.floor(Math.random() * 100) : undefined,
                size: Math.ceil(Math.random() * 5) * GB,
            }));
            const playingId = pool[0].id;
            const result = room({ item: make({ size: 4 * GB }), items: pool, limitBytes: 10 * GB, freeBytes: 25 * GB, playingId });
            (result.remove || []).forEach((id) => {
                const item = pool.find((other) => other.id === id);
                expect(item.auto && item.status === 'done' && Number.isFinite(item.watchedAt) && id !== playingId).toBe(true);
            });
        }
    });
});

describe('queue', () => {
    const next = (items, options) => nextToStart(items, { now: 1000, holdAuto: false, ...options });

    test('one torrent at a time', () => {
        const [a, b] = [make(), make()];
        expect(next([a, b])).toEqual([a.id]);
        expect(next([{ ...a, status: 'downloading' }, b])).toEqual([]);
    });

    test('two direct links at a time, and none beside a torrent', () => {
        const direct = [1, 2, 3].map(() => make({ kind: 'direct' }));
        expect(next(direct)).toEqual([direct[0].id, direct[1].id]);
        expect(next([make({ status: 'downloading' }), ...direct])).toEqual([]);
        // A torrent whose turn it is waits for the links before it; later ones
        // don't overtake it.
        expect(next([{ ...direct[0], status: 'downloading' }, make({ order: 0 }), direct[1]])).toEqual([]);
    });

    test('manual before automatic, then in the order added', () => {
        const auto = make({ auto: true });
        const manual = make();
        expect(next([auto, manual])).toEqual([manual.id]);
    });

    test('automatic downloads wait while something is streaming', () => {
        const auto = make({ auto: true });
        expect(next([auto], { holdAuto: true })).toEqual([]);
        expect(next([auto, make({ id: 'mine' })], { holdAuto: true })).toEqual(['mine']);
    });

    test('a retry waits for its time; paused and failed ones are left alone', () => {
        expect(next([make({ retryAt: 2000 }), make({ status: 'paused' }), make({ status: 'error' }), make({ status: 'needs-stream' })])).toEqual([]);
        const due = make({ retryAt: 900 });
        expect(next([due])).toEqual([due.id]);
    });

    test('retries slow down to every five minutes', () => {
        expect([0, 1, 2, 3, 4, 50].map(retryDelayMs)).toEqual([5000, 15000, 60000, 180000, 300000, 300000]);
    });
});

describe('file names', () => {
    test('episodes and films', () => {
        expect(fileNames({ type: 'series', name: 'The Show', season: 1, episode: 2, title: 'Pilot?' }))
            .toEqual({ folder: 'The Show', base: 'The Show - S01E02 - Pilot' });
        expect(fileNames({ type: 'movie', name: 'Sintel', year: '2010-' })).toEqual({ folder: 'Sintel (2010)', base: 'Sintel (2010)' });
    });

    test('nothing a title contains can leave its folder or upset Windows', () => {
        expect(safeName('..\\..\\Windows\\x')).toBe('.. .. Windows x');
        expect(safeName('../../etc/passwd')).toBe('.. .. etc passwd');
        expect(safeName('..')).toBe('Video');
        expect(safeName('CON')).toBe('_CON');
        expect(safeName('nul.txt')).toBe('_nul.txt');
        expect(safeName('Trailing dots...  ')).toBe('Trailing dots');
        expect(safeName('a\u202egpj.exe')).toBe('a gpj.exe');
        expect(safeName('x'.repeat(500)).length).toBe(100);
        expect(safeName(null, 'Film')).toBe('Film');
    });

    test('only video extensions are kept', () => {
        expect(videoExtension('a.MKV')).toBe('mkv');
        expect(videoExtension('setup.exe', 'film.mp4?key=1')).toBe('mp4');
        expect(videoExtension('film.mp4.lnk', 'x.scr', undefined)).toBeNull();
    });
});

describe('isInside', () => {
    const win = path.win32;
    test('accepts files below the folder and nothing else', () => {
        expect(isInside(ROOT, `${ROOT}\\Show\\a.mkv`, win)).toBe(true);
        expect(isInside(ROOT, `${ROOT}\\..name\\a.mkv`, win)).toBe(true);
        [ROOT, `${ROOT}\\`, `${ROOT} 2\\a.mkv`, `${ROOT}\\..\\a.mkv`, 'C:\\Windows\\a.mkv', 'D:\\a.mkv', 'Show\\a.mkv', '', null, `${ROOT}\\a\\..\\..\\b.mkv`]
            .forEach((file) => expect(isInside(ROOT, file, win)).toBe(false));
    });
});

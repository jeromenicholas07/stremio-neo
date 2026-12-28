// "AI Enhance" gets copies ready in the background: which ones, in what order,
// and never while something plays.
const mockStorage = new Map();
global.localStorage = { getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null), setItem: (k, v) => mockStorage.set(k, String(v)), removeItem: (k) => mockStorage.delete(k) };

const { createQueue } = require('../src/services/enhance/queue');
const { findCopies, isHdr, canEnhance, describeCopy } = require('../src/services/enhance/copies');
const { statusText, percentOf, currentCopy, copyState, isReady } = require('../src/services/enhance/status');
const { studyKeyOf, loadStudy, saveStudy, loadChoice } = require('../src/services/enhance/settings');

const GB = 1024 ** 3;
const copy = (name, extra = {}) => ({ url: `https://files.example/SECRET/${name}.mkv`, name: '[RD+] Torrentio\n1080p', behaviorHints: { filename: `${name}.mkv`, videoSize: 2 * GB }, ...extra });
const readyIn = (item) => item.list.filter(({ ready }) => ready).length;
const film = (id) => ({ type: 'movie', metaId: id, videoId: id, name: `Film ${id}` });
const turns = async (count = 30) => { for (let i = 0; i < count; i++) await Promise.resolve(); };

// A queue whose copies are studied when the test says so.
function setUp({ copies = {}, seconds = 6000, now = () => 1000, find } = {}) {
    const studies = [];
    const queue = createQueue({
        now,
        find: find || (async (title) => ({ streams: copies[title.metaId] || [], reason: (copies[title.metaId] || []).length > 0 ? null : 'none' })),
        lengthOf: async (stream) => (typeof seconds === 'function' ? seconds(stream) : seconds),
        studyCopy: ({ key, signal, onProgress }) => new Promise((resolve) => {
            studies.push({ key, signal, onProgress, finish: async (result = { grade: {}, look: {} }) => { resolve(result); await turns(); } });
            signal.addEventListener('abort', () => resolve(null));
        }),
    });
    const item = (id) => queue.get().items.find(({ metaId }) => metaId === id);
    return { queue, studies, item, start: () => queue.setContext({ addons: [], streamingServerUrl: 'http://127.0.0.1:11470/' }) };
}

beforeEach(() => mockStorage.clear());

describe('getting copies ready', () => {
    it('gets a film ready again whose findings are gone, or of an older kind', async () => {
        const first = setUp({ copies: { a: [copy('1')], b: [copy('2')] } });
        first.start();
        first.queue.want(film('a'));
        await turns();
        await first.studies[0].finish();
        first.queue.want(film('b'));
        await turns();
        await first.studies[1].finish();
        expect(['a', 'b'].map((id) => first.item(id).status)).toEqual(['ready', 'ready']);
        const kept = JSON.parse(mockStorage.get('neo_enhance_studies')).filter(([key]) => key !== studyKeyOf('a', copy('1')));
        mockStorage.set('neo_enhance_studies', JSON.stringify(kept));

        const again = setUp({ copies: { a: [copy('1')], b: [copy('2')] } });
        expect(isReady(again.item('a'))).toBe(false);
        expect(isReady(again.item('b'))).toBe(true);
        again.start();
        again.queue.run();
        await turns();
        expect(again.item('a').status).toBe('reading');
        await again.studies[0].finish();
        expect(isReady(again.item('a'))).toBe(true);
    });

    it('goes through the likeliest three, and is ready with the first', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: ['1', '2', '3', '4'].map((n) => copy(n)) } });
        start();
        queue.want(film('a'));
        await turns();
        expect(item('a')).toMatchObject({ status: 'reading', copy: 1, chosen: false, name: 'Film a' });
        expect(item('a').list.map(({ detail, ready }) => [detail, ready])).toEqual([['1.mkv · 2 GB', false], ['2.mkv · 2 GB', false], ['3.mkv · 2 GB', false]]);
        studies[0].onProgress(6, 24);
        expect(percentOf(item('a'))).toBe(25);
        await studies[0].finish();
        expect(item('a')).toMatchObject({ status: 'reading', copy: 2 });
        expect(readyIn(item('a'))).toBe(1);
        expect(isReady(item('a'))).toBe(true);
        expect(statusText(item('a'), false)).toBe('Ready to play. Preparing copy 2 of 3 too.');
        // Which one Play starts, and how the streams of the list are marked.
        expect(currentCopy(item('a')).key).toBe(studyKeyOf('a', copy('1')));
        expect(copyState(item('a'), studyKeyOf('a', copy('1')))).toEqual({ current: true, ready: true, percent: null });
        expect(copyState(item('a'), studyKeyOf('a', copy('2')))).toEqual({ current: false, ready: false, percent: 0 });
        expect(copyState(item('a'), studyKeyOf('a', copy('4')))).toBe(null);
        await studies[1].finish();
        await studies[2].finish();
        expect(studies).toHaveLength(3);
        expect(item('a')).toMatchObject({ status: 'ready' });
        expect(readyIn(item('a'))).toBe(3);
        expect(loadStudy(studyKeyOf('a', copy('1')))).toEqual({ grade: {}, look: {} });
    });

    it('takes the title opened last first, and then the ones before it', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')], b: [copy('b1')] } });
        start();
        queue.want(film('a'));
        await turns();
        queue.want(film('b'));
        await turns();
        expect(studies[0].signal.aborted).toBe(true);
        expect(item('a').status).toBe('waiting');
        expect(item('b').status).toBe('reading');
        await studies[1].finish();
        expect(item('b').status).toBe('ready');
        expect(item('a').status).toBe('reading');
        await studies[2].finish();
        expect(item('a').status).toBe('ready');
    });

    it('does not start again when the same title is opened again', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')] } });
        start();
        queue.want(film('a'));
        await turns();
        queue.want(film('a'));
        await turns();
        expect(studies).toHaveLength(1);
        expect(studies[0].signal.aborted).toBe(false);
        await studies[0].finish();
        queue.want(film('a'));
        await turns();
        expect(studies).toHaveLength(1);
        expect(item('a').status).toBe('ready');
    });

    it('starts anew when it is turned off and on while a copy is read', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')] } });
        start();
        queue.want(film('a'));
        await turns();
        queue.remove('a');
        queue.want(film('a'));
        expect(item('a').status).toBe('waiting');
        await turns();
        expect(studies).toHaveLength(2);
        await studies[1].finish();
        expect(item('a').status).toBe('ready');
    });

    it('looks for new copies when the answer is old, and reads only those', async () => {
        let time = 1000;
        const copies = { a: [copy('a1')] };
        const { queue, studies, item, start } = setUp({ copies, now: () => time });
        start();
        queue.want(film('a'));
        await turns();
        await studies[0].finish();
        time += 7 * 60 * 60 * 1000;
        copies.a.unshift(copy('better'));
        queue.want(film('a'));
        await turns();
        expect(studies).toHaveLength(2);
        expect(studies[1].key).toContain('better');
        await studies[1].finish();
        expect(item('a').status).toBe('ready');
        expect(readyIn(item('a'))).toBe(2);
    });

    it('starts what was asked for before the add-ons were known', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')] } });
        queue.want(film('a'));
        await turns();
        expect(item('a').status).toBe('waiting');
        start();
        await turns();
        expect(studies).toHaveLength(1);
    });

    it('skips notices and dead links, and says when nothing could be read', async () => {
        const lengths = { 'a1.mkv': 12, 'a2.mkv': null };
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1'), copy('a2'), copy('a3')], b: [copy('a1')] }, seconds: (stream) => (stream.behaviorHints.filename in lengths ? lengths[stream.behaviorHints.filename] : 6000) });
        start();
        queue.want(film('a'));
        await turns(60);
        expect(studies).toHaveLength(1);
        expect(studies[0].key).toContain('a3');
        await studies[0].finish();
        // What can't be read may not play either: Play starts the one that can.
        expect(item('a').list.map(({ detail }) => detail)).toEqual(['a3.mkv · 2 GB']);
        queue.want(film('b'));
        await turns(60);
        expect(item('b')).toMatchObject({ status: 'waiting', reason: 'unreadable', tries: 1 });
        expect(statusText(item('b'), false)).toMatch(/Trying again/);
    });

    it('tries a few times, then leaves it to the player, until asked again', async () => {
        let time = 1000;
        const { queue, item, start } = setUp({ now: () => time, find: async () => ({ streams: [], reason: 'no-answer' }) });
        start();
        queue.want(film('a'));
        for (let i = 0; i < 3; i++) {
            await turns();
            time += 6 * 60 * 1000;
            queue.run();
        }
        await turns();
        expect(item('a').status).toBe('failed');
        queue.retry(item('a').id);
        expect(item('a').status).not.toBe('failed');
    });
});

describe('while something plays', () => {
    it('stops at once, and carries on afterwards', async () => {
        jest.useFakeTimers();
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')] } });
        start();
        queue.want(film('a'));
        await turns();
        const letGo = queue.hold();
        await turns();
        expect(studies[0].signal.aborted).toBe(true);
        expect(item('a').status).toBe('waiting');
        expect(statusText(item('a'), queue.get().held)).toBe('Waiting until you stop watching');
        queue.want(film('a'));
        queue.run();
        await turns();
        expect(studies).toHaveLength(1);
        letGo();
        letGo(); // twice counts once
        jest.advanceTimersByTime(1000);
        await turns();
        expect(studies).toHaveLength(1); // the next episode may be starting
        jest.advanceTimersByTime(5000);
        await turns();
        expect(studies).toHaveLength(2);
        jest.useRealTimers();
    });

    it('takes the copy that was played first, unless it is known already', async () => {
        jest.useFakeTimers();
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1'), copy('a2'), copy('a3')] } });
        start();
        const letGo = queue.hold();
        queue.play(film('a'), copy('picked by hand'));
        letGo();
        jest.advanceTimersByTime(5000);
        await turns();
        expect(studies[0].key).toContain('picked by hand');
        expect(item('a').list).toHaveLength(3);
        await studies[0].finish();
        await studies[1].finish();
        await studies[2].finish();
        expect(item('a').status).toBe('ready');
        queue.play(film('a'), copy('picked by hand'));
        expect(item('a').status).toBe('ready');
        jest.useRealTimers();
    });

    it('does not start a torrent that was played', async () => {
        jest.useFakeTimers();
        const { queue, studies, item, start } = setUp();
        start();
        const letGo = queue.hold();
        queue.play(film('a'), { infoHash: 'a'.repeat(40), fileIdx: 0 });
        letGo();
        jest.advanceTimersByTime(5000);
        await turns();
        expect(studies).toHaveLength(0);
        expect(item('a').status).toBe('later');
        const torrent = { infoHash: 'a'.repeat(40), fileIdx: 0, name: 'Torrentio' };
        saveStudy(studyKeyOf('a', torrent), { grade: {}, look: {} });
        queue.play(film('a'), torrent);
        expect(item('a')).toMatchObject({ status: 'ready', list: [{ name: 'Torrentio', ready: true }] });
        jest.useRealTimers();
    });
});

describe('a copy picked by hand', () => {
    const three = { a: [copy('a1'), copy('a2'), copy('a3')] };

    it('is the only one looked at, whatever its label, and stops another being read', async () => {
        const { queue, studies, item, start } = setUp({ copies: three });
        start();
        queue.want(film('a'));
        await turns();
        const other = copy('Film.2026.1080p.WEB-DL');
        queue.choose(film('a'), other);
        await turns();
        expect(studies[0].signal.aborted).toBe(true);
        expect(studies).toHaveLength(2);
        expect(studies[1].key).toBe(studyKeyOf('a', other));
        expect(item('a')).toMatchObject({ chosen: true, status: 'reading' });
        expect(isReady(item('a'))).toBe(false);
        await studies[1].finish();
        expect(studies).toHaveLength(2);
        expect(item('a').status).toBe('ready');
        expect(currentCopy(item('a'))).toMatchObject({ name: '[RD+] Torrentio 1080p', detail: 'Film.2026.1080p.WEB-DL.mkv · 2 GB', ready: true });
    });

    it('is still the pick after a restart, and nothing private is kept', async () => {
        const first = setUp({ copies: three });
        first.start();
        first.queue.choose(film('a'), copy('a3'));
        await turns();
        expect(JSON.stringify(Array.from(mockStorage))).not.toMatch(/SECRET|https?:/);
        const next = setUp({ copies: three });
        next.start();
        next.queue.run();
        await turns();
        expect(next.studies.map(({ key }) => key)).toEqual([studyKeyOf('a', copy('a3'))]);
        expect(next.item('a').chosen).toBe(true);
    });

    it('stays the pick when another one is played once', async () => {
        const { queue, studies, item, start } = setUp({ copies: three });
        start();
        queue.choose(film('a'), copy('a3'));
        await turns();
        await studies[0].finish();
        queue.play(film('a'), copy('a1'));
        expect(item('a').status).toBe('ready');
        expect(currentCopy(item('a')).key).toBe(studyKeyOf('a', copy('a3')));
    });

    it('can be a torrent, which is looked at while it plays', async () => {
        const { queue, studies, item, start } = setUp({ copies: three });
        start();
        const torrent = { infoHash: 'a'.repeat(40), fileIdx: 0, name: 'Torrentio\n1080p', behaviorHints: { filename: 'cam.mkv' } };
        queue.choose(film('a'), torrent);
        await turns();
        expect(studies).toHaveLength(0);
        expect(item('a')).toMatchObject({ status: 'later', reason: 'not-ahead' });
        expect(currentCopy(item('a')).key).toBe(studyKeyOf('a', torrent));
        expect(statusText(item('a'), false)).toMatch(/adjusts while it plays/);
        // Watched once, it is known, now and when it is looked for again.
        saveStudy(studyKeyOf('a', torrent), { grade: {}, look: {} });
        queue.play(film('a'), torrent);
        expect(item('a').status).toBe('ready');
        expect(isReady(item('a'))).toBe(true);
        queue.retry(item('a').id);
        await turns();
        expect(item('a').status).toBe('ready');
        expect(studies).toHaveLength(0);
    });

    it('says so when it is not offered any more, instead of taking another', async () => {
        const first = setUp({ copies: three });
        first.start();
        first.queue.choose(film('a'), copy('was here'));
        await turns();
        await first.studies[0].finish();
        expect(isReady(first.item('a'))).toBe(true);
        const next = setUp({ copies: three });
        next.start();
        next.queue.retry(next.item('a').id);
        await turns();
        expect(next.studies).toHaveLength(0);
        expect(statusText(next.item('a'), false)).toMatch(/Choose another one/);
        expect(isReady(next.item('a'))).toBe(false);
    });

    it('is given up for the usual order, but not with the title turned off', async () => {
        const { queue, studies, item, start } = setUp({ copies: three });
        start();
        queue.choose(film('a'), copy('a3'));
        await turns();
        queue.unchoose(film('a'));
        await turns();
        expect(studies[1].key).toBe(studyKeyOf('a', copy('a1')));
        expect(item('a')).toMatchObject({ chosen: false });
        queue.choose(film('a'), copy('a2'));
        const { id } = item('a');
        await turns();
        await studies[studies.length - 1].finish();
        // Off and on again in the player, to compare: still that copy, and ready.
        queue.remove('a');
        expect(item('a')).toBeUndefined();
        expect(loadChoice(id)).toMatchObject({ key: studyKeyOf('a', copy('a2')) });
        queue.want(film('a')); // the title page under the player
        queue.play(film('a'), copy('a2'));
        expect(item('a')).toMatchObject({ status: 'ready', chosen: true });
        expect(isReady(item('a'))).toBe(true);
        // The same without a pick.
        queue.unchoose(film('a'));
        queue.remove('a');
        const letGo = queue.hold();
        queue.want(film('a'));
        expect(item('a').status).toBe('waiting');
        queue.play(film('a'), copy('a2'));
        expect(item('a')).toMatchObject({ status: 'ready', list: [{ key: studyKeyOf('a', copy('a2')), ready: true }] });
        letGo();
    });

    it('is looked for again when its link has run out', async () => {
        let time = 1000;
        const asked = [];
        const { queue, studies, item, start } = setUp({
            now: () => time, seconds: (stream) => (stream.url.includes('OLD') ? null : 6000),
            find: async (title) => { asked.push(title.id); return { streams: [copy('a3')], reason: null }; },
        });
        start();
        queue.choose(film('a'), copy('a3', { url: 'https://files.example/OLD/a3.mkv' }));
        await turns();
        expect(asked).toHaveLength(0);
        expect(item('a')).toMatchObject({ status: 'waiting', reason: 'unreadable' });
        time += 6 * 60 * 1000;
        queue.run();
        await turns();
        expect(asked).toHaveLength(1);
        expect(studies).toHaveLength(1);
    });

    it('is offered on what can be enhanced', () => {
        expect(canEnhance(copy('a'))).toBe(true);
        expect(canEnhance({ infoHash: 'a'.repeat(40) })).toBe(true);
        expect(canEnhance(copy('a', { name: 'Torrentio\n4k HDR' }))).toBe(false);
        expect(canEnhance({ externalUrl: 'https://shop.example' })).toBe(false);
        expect(canEnhance({ ytId: 'x' })).toBe(false);
        expect(describeCopy({ url: 'https://x/y', description: 'A film\n👤 5' })).toEqual({ name: 'Copy', detail: 'A film' });
    });
});

describe('the list', () => {
    it('is there again after a restart, without any address in it', async () => {
        const { queue, start } = setUp({ copies: { a: [copy('a1')], b: [copy('b1')] } });
        start();
        queue.want(film('b'));
        queue.want(film('a'));
        await turns();
        expect(JSON.stringify(Array.from(mockStorage))).not.toMatch(/SECRET|https?:/);
        const next = setUp({ copies: { a: [copy('a1')], b: [copy('b1')] } });
        expect(next.queue.get().items.map(({ metaId, status }) => [metaId, status])).toEqual([['a', 'waiting'], ['b', 'waiting']]);
        next.start();
        next.queue.run();
        await turns();
        expect(next.studies[0].key).toContain('a1');
    });

    it('loses a title that is turned off, at once', async () => {
        const { queue, studies, item, start } = setUp({ copies: { a: [copy('a1')], b: [copy('b1')] } });
        start();
        queue.want(film('b'));
        queue.want(film('a'));
        await turns();
        queue.remove('a');
        await turns(60);
        expect(item('a')).toBeUndefined();
        expect(studies[0].signal.aborted || studies[1].signal.aborted).toBe(true);
        expect(item('b').status).toBe('reading');
    });

    it('keeps the name when the player does not know it yet', async () => {
        const { queue, item } = setUp();
        queue.want({ ...film('a'), poster: 'p' });
        queue.play({ type: 'movie', metaId: 'a', videoId: 'a', name: undefined, poster: null }, copy('x'));
        expect(item('a')).toMatchObject({ name: 'Film a', poster: 'p' });
    });
});

describe('which copies', () => {
    const addon = { transportUrl: 'https://addon.example/KEY/manifest.json', manifest: { id: 'x', name: 'Torrentio', types: ['movie'], resources: ['stream'], idPrefixes: ['tt'] } };
    const title = { type: 'movie', metaId: 'tt1', videoId: 'tt1' };
    const answer = (streams) => { global.fetch = async () => (streams === null ? { ok: false } : { ok: true, json: async () => ({ streams }) }); };
    const names = ({ streams }) => streams.map(({ behaviorHints }) => behaviorHints.filename);

    it('are the ready ones, in Auto-Pick\'s order, the downloaded one first', async () => {
        answer([
            copy('small', { name: '[RD+] Torrentio\n720p' }),
            copy('not cached', { name: '[RD download] Torrentio\n1080p' }),
            copy('best'),
            { infoHash: 'b'.repeat(40), name: 'Torrentio\n1080p', behaviorHints: { filename: 'torrent.mkv' } },
        ]);
        expect(names(await findCopies(title, { addons: [addon] }))).toEqual(['best.mkv', 'small.mkv']);
        const downloadOf = () => ({ play: { url: 'http://127.0.0.1:12472/file/x', name: 'Downloaded', behaviorHints: { bingeGroup: 'neo-downloads', filename: 'mine.mkv' } } });
        expect(names(await findCopies(title, { addons: [addon], downloadOf }))[0]).toBe('mine.mkv');
    });

    it('are never HDR, but HDRip is not HDR', async () => {
        expect(isHdr({ name: 'x', description: 'Film.2020.2160p.HDR10+.DV.mkv' })).toBe(true);
        expect(isHdr({ name: 'x', description: 'Film.2020.HDRip.XviD.avi' })).toBe(false);
        answer([copy('Film.2160p.HDR', { name: '[RD+] Torrentio\n4k HDR' })]);
        expect(await findCopies(title, { addons: [addon] })).toMatchObject({ streams: [], reason: 'hdr' });
    });

    it('say why there are none', async () => {
        answer(null);
        expect((await findCopies(title, { addons: [addon] })).reason).toBe('no-answer');
        answer([]);
        expect((await findCopies(title, { addons: [addon] })).reason).toBe('none');
        answer([{ infoHash: 'b'.repeat(40), name: 'Torrentio\n1080p' }]);
        expect((await findCopies(title, { addons: [addon] })).reason).toBe('not-ahead');
    });
});

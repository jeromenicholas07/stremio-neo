// The page's side of downloads: finding streams, planning seasons, automatic
// downloads, and keeping the engine supplied.
const { createClient } = require('../src/services/downloads/client');
const { fetchStreams, rankStreams, isDownloadable, isTorrent, torrentOf, forEngine, streamKey, serves } = require('../src/services/downloads/streams');
const { findSeason, planSeason } = require('../src/services/downloads/season');
const { fetchSubtitles, languageCode } = require('../src/services/downloads/details');
const { listWanted, allowedStreams, dismiss, readHistory } = require('../src/services/downloads/auto');
const { doubtsAbout, MAX_DOUBTS } = require('../src/services/downloads/rightFile');
const { createKeeper, chooseReplacement } = require('../src/services/downloads/keeper');
const { playerLink, isDownloadedCopy, neighboursUrl } = require('../src/services/downloads/play');
const { formatBytes, statusText } = require('../src/services/downloads/format');
const { getDefaultAutoPickSettings, setGlobalAutoPickSettings, setAutoPickOverride, pickBestStream } = require('../src/common/autoPick');
const { DEFAULT_SETTINGS } = require('../downloads/policy');
const { readStream } = require('../downloads/engine');

const GB = 1024 ** 3;
const hash = (letter) => letter.repeat(40);
const addon = (name, resources, extra) => ({
    transportUrl: `https://${name.toLowerCase()}.example/KEY123/manifest.json`,
    manifest: { id: `org.${name}`, name, types: ['movie', 'series'], resources, ...extra },
});
const torrentio = addon('Torrentio', ['stream']);
const cinemeta = addon('Cinemeta', ['catalog', 'meta'], { idPrefixes: ['tt'] });
const subs = addon('Subs', [{ name: 'subtitles', types: ['series', 'movie'], idPrefixes: ['tt'] }]);

const p2p = (letter, { quality = '1080p', size = 2, seeders = 50, group = `g|${quality}|${letter}`, fileIdx = 0, tags = '' } = {}) => ({
    name: `Torrentio\n${quality}`,
    title: `Show.S01.${quality}.${letter}${tags}\n👤 ${seeders} 💾 ${size} GB`,
    infoHash: hash(letter),
    fileIdx,
    behaviorHints: { bingeGroup: group, filename: `Show.${letter}.${fileIdx}.${quality}.mkv` },
});
const rd = (name, { quality = '1080p', size = 2, group = `rd|${quality}` } = {}) => ({
    name: `[RD+] Torrentio\n${quality}`,
    title: `${name}\n💾 ${size} GB`,
    url: `https://torrentio.example/resolve/realdebrid/KEY123/${name}`,
    behaviorHints: { bingeGroup: group, filename: name, videoSize: size * GB },
});

const stored = new Map();
global.window = global;
global.localStorage = { getItem: (key) => (stored.has(key) ? stored.get(key) : null), setItem: (key, value) => { stored.set(key, value); }, removeItem: (key) => { stored.delete(key); }, clear: () => stored.clear() };

let answers;
let asked;
beforeEach(() => {
    asked = [];
    answers = {};
    global.fetch = async (url) => {
        asked.push(String(url));
        const key = Object.keys(answers).find((part) => decodeURIComponent(String(url)).includes(part));
        if (!key || answers[key] === null) return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => answers[key] };
    };
});

const autoPick = getDefaultAutoPickSettings();
const videos = (count) => Array.from({ length: count }, (_, index) => ({ id: `tt1:1:${index + 1}`, season: 1, episode: index + 1, title: `Part ${index + 1}` }));

describe('streams', () => {
    test('asks only add-ons that serve the title, and tells no answer from no streams', async () => {
        const broken = addon('Broken', ['stream']);
        answers['torrentio.example/KEY123/stream/series/tt1:1:1'] = { streams: [p2p('a'), { name: 'Trailer', ytId: 'x' }, { name: 'Live', url: 'https://x.example/live.m3u8' }] };
        const found = await fetchStreams([torrentio, cinemeta, broken, addon('Other', ['stream'], { idPrefixes: ['kitsu:'] })], 'series', 'tt1:1:1');
        expect(found.failed).toBe(1);
        expect(found.streams).toHaveLength(1);
        expect(found.streams[0]).toMatchObject({ addonName: 'Torrentio', addon: { id: 'org.Torrentio', name: 'Torrentio' } });
        expect(asked.filter((url) => /other|cinemeta/.test(url))).toEqual([]);
        expect(serves(cinemeta, 'meta', 'series', 'kitsu:1')).toBe(false);
    });

    test('never hands the engine an add-on address', () => {
        const sent = forEngine({ ...p2p('a'), addon: { id: 'org.Torrentio', name: 'Torrentio' }, deepLinks: { player: `#/player/x/${torrentio.transportUrl}` } });
        expect(JSON.stringify(sent)).not.toContain('KEY123');
        expect(readStream(sent.stream).saved.infoHash).toBe(hash('a'));
    });

    test('only files that can be copied', () => {
        expect(isDownloadable({ url: 'https://a.example/x.mkv' })).toBe(true);
        expect(isDownloadable({ url: 'magnet:?xt=urn:btih:abc' })).toBe(true);
        expect(isDownloadable({ url: 'http://127.0.0.1:7000/x.mkv' })).toBe(false);
        expect(isDownloadable({ url: 'https://a.example/x.m3u8' })).toBe(false);
        expect(isDownloadable({ externalUrl: 'https://netflix.com' })).toBe(false);
    });

    test('ranks like Auto-Pick, within a quality, without the ones already tried', async () => {
        answers.stream = { streams: [p2p('a', { quality: '4k', size: 20 }), p2p('b'), rd('Show.mkv'), p2p('c', { quality: '720p', size: 1 })] };
        const { streams } = await fetchStreams([torrentio], 'series', 'tt1:1:1');
        expect(rankStreams(streams, autoPick)[0].name).toContain('[RD+]');
        const upTo1080 = rankStreams(streams.filter(isTorrent), autoPick, { quality: '1080p' });
        expect(upTo1080.map((stream) => stream.infoHash[0])).toEqual(['b', 'c']);
        expect(rankStreams(streams.filter(isTorrent), autoPick, { quality: '1080p', tried: [streamKey(streams[1])] })[0].infoHash[0]).toBe('c');
        expect(rankStreams(streams.filter(isTorrent), autoPick, { quality: '1080p', maxBytes: 1.5 * GB })[0].infoHash[0]).toBe('c');
    });

    test('the engine and the page name a stream the same way', async () => {
        answers.stream = { streams: [rd('Show.S01E01.mkv'), p2p('a'), { name: 'Plain\nname', title: 'No  file name 💾 1 GB', url: 'https://a.example/x' }] };
        const { streams } = await fetchStreams([torrentio], 'series', 'tt1:1:1');
        streams.forEach((stream) => expect(streamKey(readStream(forEngine(stream).stream).saved)).toBe(streamKey(stream)));
    });
});

describe('a whole season', () => {
    test('uses one release throughout when it is as good, and a pack before separate files', async () => {
        const list = videos(3);
        list.forEach(({ id, episode }) => {
            answers[`stream/series/${id}`] = { streams: [
                p2p(String.fromCharCode(96 + episode), { seeders: 300, group: `solo${episode}` }),
                p2p('f', { fileIdx: episode, seeders: 40, group: 'pack', size: 1.5 }),
            ] };
        });
        const found = await findSeason({ addons: [torrentio], type: 'series', videos: list });
        const plan = planSeason(found, autoPick);
        expect(plan.episodes.map(({ stream }) => `${stream.infoHash[0]}${stream.fileIdx}`)).toEqual(['f1', 'f2', 'f3']);
        expect(formatBytes(plan.bytes)).toBe('4.5 GB');
    });

    test('doesn’t take a worse picture for the sake of one release', async () => {
        const list = videos(2);
        answers['stream/series/tt1:1:1'] = { streams: [p2p('a'), p2p('f', { quality: '480p', fileIdx: 1, group: 'pack' })] };
        answers['stream/series/tt1:1:2'] = { streams: [p2p('b'), p2p('f', { quality: '480p', fileIdx: 2, group: 'pack' })] };
        const plan = planSeason(await findSeason({ addons: [torrentio], type: 'series', videos: list }), autoPick);
        expect(plan.episodes.map(({ stream }) => stream.infoHash[0])).toEqual(['a', 'b']);
    });

    test('lists episodes with no stream, and an add-on Auto-Pick leaves out is used as a last resort', async () => {
        const list = videos(3);
        const comet = addon('Comet', ['stream']);
        answers['comet.example/KEY123/stream/series/tt1:1:1'] = { streams: [{ ...p2p('a'), name: 'Comet 1080p' }] };
        answers['comet.example/KEY123/stream/series/tt1:1:2'] = { streams: [] };
        const plan = planSeason(await findSeason({ addons: [comet], type: 'series', videos: list }), autoPick);
        expect(plan.episodes).toHaveLength(1);
        expect(plan.missing.map(({ video, failed }) => [video.episode, failed])).toEqual([[2, false], [3, true]]);
    });
});

describe('subtitles', () => {
    const item = { type: 'series', videoId: 'tt1:1:1', size: 5 * GB, videoHash: 'ab'.repeat(8), stream: { filename: 'Show S01 E01.mkv' } };

    test('matches in each wanted language, best first, from the address itself', async () => {
        answers.subtitles = { subtitles: [
            { lang: 'eng', url: `http://127.0.0.1:11470/subtitles.vtt?from=${encodeURIComponent('https://s.example/en0.zip')}` },
            { lang: 'fre', url: 'https://s.example/fr' },
            { lang: 'en', url: `http://127.0.0.1:11470/subtitles.vtt?from=${encodeURIComponent('https://s.example/en1')}` },
            { lang: 'eng', url: 'https://s.example/en2' },
            { lang: 'eng', url: 'http://127.0.0.1:9999/secret' },
        ] };
        expect(await fetchSubtitles([subs, torrentio], item, ['eng', 'fra', 'deu'])).toEqual([
            { lang: 'eng', url: 'https://s.example/en1', others: ['https://s.example/en2'] }, { lang: 'fra', url: 'https://s.example/fr', others: [] },
        ]);
        expect(asked[0]).toContain('videoHash=abababababababab&videoSize=5368709120&filename=Show%20S01%20E01.mkv.json');
    });

    test('no answer is not the same as none', async () => {
        expect(await fetchSubtitles([subs], item, ['eng'])).toBeNull();
        expect(await fetchSubtitles([torrentio], item, ['eng'])).toEqual([]);
    });

    test('language names', () => {
        expect(['en', 'eng', 'English', 'pt-br', 'ger', 'xx', ''].map(languageCode)).toEqual(['eng', 'eng', 'eng', 'por', 'deu', null, null]);
    });
});

// A Continue Watching item, as Stremio's core gives it.
const watching = (id, videoId, progress = 20) => ({
    _id: id, type: 'series', name: `Show ${id}`, progress, deepLinks: { metaDetailsStreams: `#/detail/series/${id}/${encodeURIComponent(videoId)}` },
});
const film = (id, progress = 40) => ({ _id: id, type: 'movie', name: `Film ${id}`, progress, deepLinks: { metaDetailsStreams: `#/detail/movie/${id}/${id}` } });
const uncached = (name, options) => ({ ...rd(name, options), name: `[RD download] Torrentio\n${(options && options.quality) || '1080p'}` });

describe('what automatic downloads should have', () => {
    const settings = { ...DEFAULT_SETTINGS, autoEpisodes: 2 };
    const show = (id, count) => ({ name: `Show ${id}`, videos: Array.from({ length: count }, (_, index) => ({ id: `${id}:1:${index + 1}`, season: 1, episode: index + 1, title: `Part ${index + 1}` })) });
    const metas = { tt1: show('tt1', 5), tt2: { name: 'Film tt2', releaseInfo: '2010' }, tt3: show('tt3', 5) };
    const fetchMeta = async (type, id) => metas[id] || null;
    const ids = (list) => list.map(({ videoId }) => videoId);

    test('everything in Continue Watching from the top: what you are on, then the next episodes', async () => {
        const { wanted } = await listWanted({ items: [watching('tt1', 'tt1:1:2'), film('tt2'), watching('tt3', 'tt3:1:1', 95)], settings, fetchMeta });
        // tt3's first episode is finished, so it is up to the second.
        expect(ids(wanted)).toEqual(['tt1:1:2', 'tt1:1:3', 'tt1:1:4', 'tt2', 'tt3:1:2', 'tt3:1:3']);
        expect(wanted[0]).toMatchObject({ type: 'series', metaId: 'tt1', name: 'Show tt1', title: 'Part 2', season: 1, episode: 2 });
        expect(wanted[3]).toMatchObject({ type: 'movie', metaId: 'tt2', name: 'Film tt2', year: '2010' });
    });

    test('more than ten titles, whatever the old number of shows says', async () => {
        const items = Array.from({ length: 40 }, (_, index) => film(`tt9${index}`));
        const { wanted } = await listWanted({ items, settings: { ...settings, autoShows: 3 }, fetchMeta });
        expect(wanted).toHaveLength(40);
    });

    test('leaves out what isn’t out yet, what was finished, and other kinds of titles', async () => {
        metas.tt4 = { name: 'Show tt4', videos: [
            { id: 'tt4:0:1', season: 0, episode: 1 }, { id: 'tt4:1:1', season: 1, episode: 1 }, { id: 'tt4:1:2', season: 1, episode: 2, released: '2099-01-01T00:00:00.000Z' },
        ] };
        const { wanted } = await listWanted({ items: [watching('tt4', 'tt4:1:1'), film('tt2', 97), { _id: 'yt1', type: 'channel', deepLinks: {} }, null], settings, fetchMeta });
        expect(ids(wanted)).toEqual(['tt4:1:1']);
    });

    test('says which shows it couldn’t look up, instead of taking them for finished', async () => {
        const { wanted, unknown } = await listWanted({ items: [watching('tt404', 'tt404:1:1'), film('tt2')], settings, fetchMeta });
        expect(ids(wanted)).toEqual(['tt2']);
        expect(Array.from(unknown)).toEqual(['tt404']);
    });
});

describe('what the person is really watching', () => {
    const now = Date.parse('2026-12-26T12:00:00Z');
    const settings = { ...DEFAULT_SETTINGS, autoEpisodes: 2 };
    const fetchMeta = async (type, id) => ({ name: id, videos: Array.from({ length: 5 }, (_, index) => ({ id: `${id}:1:${index + 1}`, season: 1, episode: index + 1 })) });
    // Watched `days` ago, `minutes` in all, as Stremio's core saves it.
    const saved = (days, minutes, state) => ({ state: {
        lastWatched: new Date(now - days * 24 * 60 * 60 * 1000).toISOString(), overallTimeWatched: minutes * 60000, duration: 24 * 60000, timesWatched: 0, ...state,
    } });
    const list = async (items, library) => {
        localStorage.setItem('library_recent', JSON.stringify({ uid: null, items: library }));
        const { wanted, leftOut } = await listWanted({ items, settings, fetchMeta, history: readHistory(), now });
        return { ids: wanted.map(({ videoId }) => videoId), leftOut };
    };
    beforeEach(() => localStorage.clear());

    test('not what was only opened, or not watched for a month', async () => {
        const found = await list([watching('tt1', 'tt1:1:3'), film('tt2'), watching('tt3', 'tt3:1:4'), film('tt5')], {
            tt1: saved(3, 177), tt2: saved(4, 2), tt3: saved(134, 1453), tt5: saved(2, 50),
        });
        expect(found).toEqual({ ids: ['tt1:1:3', 'tt1:1:4', 'tt1:1:5', 'tt5'], leftOut: 2 });
    });

    test('only the episode they are on while trying a show, more once they finished one', async () => {
        expect((await list([watching('tt1', 'tt1:1:1')], { tt1: saved(5, 8) })).ids).toEqual(['tt1:1:1']);
        expect((await list([watching('tt1', 'tt1:1:2')], { tt1: saved(5, 25) })).ids).toEqual(['tt1:1:2', 'tt1:1:3', 'tt1:1:4']);
        expect((await list([watching('tt1', 'tt1:1:2')], { tt1: saved(5, 8, { timesWatched: 1 }) })).ids).toHaveLength(3);
    });

    test('a new episode of a show they were up to date with counts, however long ago that was', async () => {
        const upToDate = { ...watching('tt1', 'tt1:1:5', 0), notifications: 1 };
        const behind = { ...watching('tt3', 'tt3:1:2', 40), notifications: 1 };
        expect((await list([upToDate, behind], { tt1: saved(200, 900), tt3: saved(200, 900) })).ids).toEqual(['tt1:1:5']);
    });

    test('a title nothing is saved about counts, and so does everything when the library can’t be read', async () => {
        expect((await list([film('tt2')], {})).ids).toEqual(['tt2']);
        localStorage.setItem('library_recent', '{damaged');
        expect(readHistory().size).toBe(0);
    });

    test('the rest of the library is read too', () => {
        localStorage.setItem('library', JSON.stringify({ items: { tt7: saved(1, 60) } }));
        localStorage.setItem('library_recent', JSON.stringify({ items: { tt8: saved(1, 60) } }));
        expect(Array.from(readHistory().keys())).toEqual(['tt7', 'tt8']);
    });
});

describe('whether a file is the right one', () => {
    const ghosts = { type: 'series', name: 'Ghosts', year: '2021', season: 1, episode: 1, runtime: 21 };
    const men = { type: 'series', name: 'Two and a Half Men', year: '2003', season: 10, episode: 16, runtime: 25 };
    const watchmen = { type: 'movie', name: 'Watchmen', year: '2009', runtime: 163 };
    const named = (filename, title, size) => ({ name: '[RD+] Torrentio\n1080p', description: title || filename, behaviorHints: { filename, videoSize: size } });
    const doubts = (want, ...file) => doubtsAbout(named(...file), want);

    test('names from Torrentio for the right episode', () => {
        expect(doubts(men, 'Two.and.a.Half.Men.S10E16.1080p.WEBRip.x265-RARBG.mp4')).toBe(0);
        expect(doubts(men, 'Two and a Half Men - 10x16 - Advantage.mkv')).toBe(0);
        expect(doubts(men, 'Dos.Hombres.S010E16.mkv', 'Two and a Half Men')).toBe(0);
        expect(doubts({ ...men, season: 4, episode: 22 }, 'Two and a Half Men. Season 04. Episode 22. Full HD.mkv')).toBe(0);
        expect(doubts(ghosts, 'S01E01 Pilot.mkv', 'Ghosts (2021) Season 1')).toBe(0);
        expect(doubts({ ...men, name: 'Hannibal', season: 1, episode: 5 }, '', 'Hannibal season 1 ep 1 to 11')).toBeLessThanOrEqual(MAX_DOUBTS);
    });

    test('never one that says it is another episode, show or film', () => {
        expect(doubts(ghosts, 'Ghosts.S02E01.WEB.avi')).toBeNull();
        expect(doubts(ghosts, 'Power.Book.Ii.Ghost.S02E01.720p.WEB-DL.DUAL.mkv')).toBeNull();
        expect(doubts(ghosts, 'Ghosts.UK.2019.S01E01.1080p.mkv')).toBeGreaterThan(MAX_DOUBTS);
        expect(doubts({ ...watchmen, name: 'Before Sunset', year: '2004' }, 'After.the.Sunset.2004.1080p.mkv')).toBeGreaterThan(MAX_DOUBTS);
        expect(doubts(men, 'Two.and.a.Half.Men.S10E15.mkv')).toBeNull();
        expect(doubts(watchmen, 'Watchmen.S01E01.1080p.mkv')).toBeNull();
        expect(doubts(watchmen, 'Watchmen.2019.1080p.mkv')).toBeNull();
        expect(doubts(watchmen, 'Watchmen.Ultimate.Cut.2009.1080p.BrRip.x264.YIFY.mp4')).toBe(0);
        expect(doubts(watchmen, 'Watchmen.2009.TC.Hybrid.1080p.mkv')).toBe(1);
    });

    test('a year in a title isn’t the year of the film, and a show’s episodes come out later than it started', () => {
        expect(doubts({ type: 'movie', name: 'Blade Runner 2049', year: '2017' }, 'Blade.Runner.2049.1080p.mkv')).toBe(0);
        expect(doubts({ type: 'movie', name: '1917', year: '2019' }, '1917.2019.1080p.mkv')).toBe(0);
        expect(doubts({ ...men }, 'Two.and.a.Half.Men.2013.S10E16.mkv')).toBe(0);
    });

    test('never a cinema recording or a 3D version, unless that is the title', () => {
        ['Film.2026.HDCAM.x264.mkv', 'Film.2026.HDTS.1080p.mkv', 'Film 2026 TELESYNC.mkv', 'Film.2026.3D.HSBS.mkv'].forEach((name) => {
            expect(doubts({ type: 'movie', name: 'Film', year: '2026' }, name)).toBeNull();
        });
        expect(doubts({ type: 'movie', name: 'Cam', year: '2018' }, 'Cam.2018.1080p.mkv')).toBe(0);
        expect(doubts({ type: 'movie', name: 'Film', year: '2026' }, 'Film.2026.DTS.1080p.ts')).toBe(0);
    });

    test('has doubts about other languages, no episode number, another name, double episodes and huge files', () => {
        const right = 'Two.and.a.Half.Men.S10E16.1080p';
        [
            [`${right}.Rus.Eng.mkv`], [`${right}.mkv`, `${right}\n👤 5\n🇬🇧 / 🇷🇺`], ['1016 - Advantage.mkv', 'Two and a Half Men Season 10'], ['Dos.Hombres.S10E16.mkv'],
            ['Two.and.a.Half.Men.S10E15-E16.mkv'], [`${right}.mkv`, undefined, 4 * GB], ['Two.and.a.Half.Men.S10E16.sample.mkv'],
        ].forEach((file) => expect(doubts(men, ...file)).toBeGreaterThan(0));
        expect(doubts(men, `${right}.mkv`, undefined, 1.2 * GB)).toBe(0);
    });
});

describe('which stream an automatic download uses', () => {
    const choose = async (streams, { settings, tried } = {}) => {
        answers.stream = { streams };
        const found = await fetchStreams([torrentio], 'series', 'tt1:1:1');
        return allowedStreams(found.streams, { type: 'series', metaId: 'tt1' }, { ...DEFAULT_SETTINGS, ...settings }, tried).map((stream) => stream.behaviorHints.filename);
    };

    beforeEach(() => localStorage.clear());
    const only = (list, all) => all.map((key) => ({ key, enabled: list.includes(key) })).sort((a, b) => list.indexOf(a.key) - list.indexOf(b.key));
    const qualities = (...list) => only(list, ['4k', '4k_hdr', '1080p', '720p', '480p', 'other']);
    const sources = (...list) => only(list, ['rd_plus', 'rd_download', 'debridlink', 'alldebrid', 'premiumize', 'torrentio', 'other']);

    test('a debrid one, as Auto-Pick ranks them, inside the size allowed', async () => {
        expect(await choose([rd('Huge.4K.mkv', { quality: '4k', size: 14 }), rd('Fine.4K.mkv', { quality: '4k', size: 4 }), rd('Big.mkv', { size: 9 }), rd('Good.mkv'), rd('Small.mkv', { quality: '720p', size: 1 })]))
            .toEqual(['Fine.4K.mkv', 'Good.mkv', 'Small.mkv']);
    });

    test('in the order of the person’s own qualities, and none they switched off', async () => {
        setGlobalAutoPickSettings({ qualities: qualities('720p', '1080p') });
        const streams = [rd('A.4K.mkv', { quality: '4k' }), rd('A.1080.mkv'), rd('A.480.mkv', { quality: '480p' }), rd('A.720.mkv', { quality: '720p' })];
        expect(await choose(streams)).toEqual(['A.720.mkv', 'A.1080.mkv']);
    });

    test('from the sources they chose, in their order', async () => {
        const streams = [rd('Ready.720.mkv', { quality: '720p' }), uncached('Fetch.1080.mkv')];
        setGlobalAutoPickSettings({ sources: sources('rd_plus', 'torrentio'), qualities: qualities('1080p', '720p') });
        expect(await choose(streams)).toEqual(['Ready.720.mkv']);
        // With the debrid service itself off, it is P2P they want.
        setGlobalAutoPickSettings({ sources: sources('torrentio') });
        expect(await choose(streams.concat(p2p('a')))).toEqual(['Show.a.0.1080p.mkv']);
        // Nothing ready there and the rest switched off: no way around it.
        setGlobalAutoPickSettings({ sources: sources('rd_plus', 'torrentio') });
        expect(await choose([uncached('Fetch.1080.mkv'), p2p('a')])).toEqual([]);
        setGlobalAutoPickSettings({ sources: sources('rd_download', 'rd_plus') });
        expect(await choose(streams)).toEqual(['Fetch.1080.mkv', 'Ready.720.mkv']);
    });

    test('with the choices for one show, and with their own while Auto-Pick is off', async () => {
        const streams = [rd('A.1080.mkv'), rd('A.720.mkv', { quality: '720p' })];
        setAutoPickOverride('series', 'tt1', { ...getDefaultAutoPickSettings(), qualities: qualities('720p') });
        expect(await choose(streams)).toEqual(['A.720.mkv']);
        setAutoPickOverride('series', 'tt1', null);
        setGlobalAutoPickSettings({ enabled: false, qualities: qualities('720p', '1080p') });
        expect(await choose(streams)).toEqual(['A.720.mkv', 'A.1080.mkv']);
    });

    test('other languages only when they allow them', async () => {
        const streams = [rd('Show.ITA.mkv')];
        expect(await choose(streams)).toEqual([]);
        setGlobalAutoPickSettings({ englishOnly: false });
        expect(await choose(streams)).toEqual(['Show.ITA.mkv']);
    });

    test('the very stream Auto-Pick would play, when nothing speaks against it', async () => {
        const list = [rd('Show.S01E01.WEB.mkv', { size: 1 }), rd('Show.S01E01.720.mkv', { quality: '720p', size: 1 }), rd('Show.S01E01.4K.mkv', { quality: '4k', size: 3 })];
        for (const order of [['4k', '1080p', '720p'], ['1080p', '4k', '720p'], ['720p', '4k']]) {
            setGlobalAutoPickSettings({ qualities: qualities(...order) });
            answers.stream = { streams: list };
            const { streams } = await fetchStreams([torrentio], 'series', 'tt1:1:1');
            const [mine] = allowedStreams(streams, { type: 'series', metaId: 'tt1', name: 'Show', season: 1, episode: 1, runtime: 24 }, DEFAULT_SETTINGS);
            expect(mine.behaviorHints.filename).toBe(pickBestStream(streams, setGlobalAutoPickSettings({})).behaviorHints.filename);
        }
    });

    test('never P2P for a title that has a debrid stream, even when none of those is allowed', async () => {
        expect(await choose([p2p('a'), rd('Good.mkv')])).toEqual(['Good.mkv']);
        expect(await choose([p2p('a'), rd('Big.mkv', { size: 30 })])).toEqual([]);
    });

    test('P2P for people who stream over P2P, with enough seeders', async () => {
        expect(await choose([p2p('a', { quality: '4k', size: 14 }), p2p('b', { seeders: 2 }), p2p('c', { size: 9 }), p2p('d', { size: 3 })])).toEqual(['Show.d.0.1080p.mkv']);
    });

    test('a torrent with few seeders gives way to a healthy one, but only one step of quality down', async () => {
        const names = async (streams) => (await choose(streams)).map((name) => name.split('.')[1]);
        const [weak4k, good4k] = [p2p('a', { quality: '4k', seeders: 11 }), p2p('b', { quality: '4k', seeders: 60 })];
        const [weak1080, good1080] = [p2p('c', { seeders: 8 }), p2p('d', { seeders: 700 })];
        const [good720, good480] = [p2p('e', { quality: '720p', seeders: 90 }), p2p('f', { quality: '480p', seeders: 900 })];
        expect(await names([weak4k, good1080, good720])).toEqual(['d', 'a', 'e']);
        expect(await names([weak4k, good4k, good1080])).toEqual(['b', 'd', 'a']);
        expect(await names([weak1080, good480])).toEqual(['f', 'c']);
        expect(await names([weak4k, weak1080])).toEqual(['a', 'c']);
        // HDR isn’t a step down.
        expect(await names([weak4k, p2p('e', { quality: '4k', tags: '.HDR', seeders: 50 }), good1080])).toEqual(['d', 'a', 'e']);
    });

    test('never a “4K” that a computer made up from less', async () => {
        const made = ['.2160p.AI.AV1', '.4K.Upscale', '.TheUpscaler'].map((tags, index) => p2p('abc'[index], { quality: '4k', tags, seeders: 300 }));
        expect(await choose([...made, p2p('d')])).toEqual(['Show.d.0.1080p.mkv']);
        expect(doubtsAbout({ name: 'x 1080p', description: 'Show S01E01 The AI 1080p' }, { type: 'series', name: 'Show', season: 1, episode: 1 })).toBe(0);
    });

    test('few seeders don’t matter for a file the debrid service has', async () => {
        const quiet = { ...rd('Good.mkv'), title: 'Good.mkv\n👤 0 💾 2 GB' };
        expect(await choose([quiet])).toEqual(['Good.mkv']);
    });

    test('the surest file of the best picture, but not a worse picture for it', async () => {
        const show = { type: 'series', metaId: 'tt1', name: 'Show', season: 1, episode: 1, runtime: 24 };
        const pick = async (names) => {
            answers.stream = { streams: names.map(([name, options]) => rd(name, options)) };
            return allowedStreams((await fetchStreams([torrentio], 'series', 'tt1:1:1')).streams, show, DEFAULT_SETTINGS).map((stream) => stream.behaviorHints.filename);
        };
        expect(await pick([
            ['Show.S01E02.mkv'], ['Show.S01E01.Rus.Eng.mkv', { size: 1 }], ['Show.S01E01.REMUX.mkv', { size: 4.5 }], ['Show.S01E01.WEB.mkv', { size: 1 }], ['Show.S01E01.720p.mkv', { quality: '720p', size: 0.5 }],
        ])).toEqual(['Show.S01E01.WEB.mkv', 'Show.S01E01.REMUX.mkv', 'Show.S01E01.Rus.Eng.mkv', 'Show.S01E01.720p.mkv']);
        expect(await pick([['Another.Thing.Dual.S01E01.mkv']])).toEqual([]);
        expect(await pick([['Show - 01.mkv', { size: 1 }], ['Show.S01E01.480p.mkv', { quality: '480p', size: 0.3 }]])).toEqual(['Show - 01.mkv', 'Show.S01E01.480p.mkv']);
    });

    test('films have a limit of their own', () => {
        const stream = { ...rd('Film.mkv', { size: 12 }), description: '💾 12 GB', addonName: 'Torrentio' };
        expect(allowedStreams([stream], { type: 'movie', metaId: 'tt2' }, DEFAULT_SETTINGS)).toHaveLength(1);
        expect(allowedStreams([stream], { type: 'series', metaId: 'tt1' }, DEFAULT_SETTINGS)).toHaveLength(0);
    });
});

describe('the keeper', () => {
    const base = {
        id: 'i1', type: 'series', metaId: 'tt1', videoId: 'tt1:1:1', status: 'needs-stream', reason: 'expired', received: 0, tried: [], auto: false, batch: null,
        hasDetails: true, subtitles: [], subtitlesChecked: true, kind: 'direct', stream: { filename: 'Show.mkv', videoSize: 2 * GB, bingeGroup: 'rd|1080p' },
    };
    function setup(item, settings) {
        const calls = [];
        const snapshot = { phase: 'ready', state: { settings: { ...DEFAULT_SETTINGS, ...settings }, items: [{ ...base, ...item }] } };
        const client = {
            get: () => snapshot,
            act: async (id, action, body) => { calls.push([action, body]); },
            add: async (items) => { calls.push(['add', items]); },
            saveMeta: async (body) => { calls.push(['meta', body.meta.name]); },
        };
        let time = 1000;
        const keeper = createKeeper({ client, now: () => time });
        keeper.setContext({ addons: [torrentio, cinemeta, subs], subtitleLanguages: ['eng'] });
        return { calls, keeper, snapshot, later: (ms) => { time += ms; } };
    }

    test('hands over a fresh link to the same file', async () => {
        answers.stream = { streams: [rd('Better.mkv'), rd('Show.mkv')] };
        const { calls, keeper } = setup();
        await keeper.run();
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe('source');
        expect(calls[0][1].stream.behaviorHints.filename).toBe('Show.mkv');
    });

    test('stops asking when fresh links don’t help, and says so for one picked by hand', async () => {
        answers.stream = { streams: [rd('Show.mkv'), rd('Better.mkv')] };
        const { calls, keeper } = setup();
        for (let i = 0; i < 5; i++) await keeper.run();
        expect(calls.map(([action]) => action)).toEqual(['source', 'source', 'source', 'give-up', 'give-up']);
    });

    test('an episode of a season moves on to the next best stream of the same release', async () => {
        answers.stream = { streams: [rd('Other.mkv', { group: 'x' }), rd('Show.mkv'), rd('Same.mkv')] };
        const { calls, keeper } = setup({ reason: 'removed', batch: 'season:1080p:tt1:1' });
        await keeper.run();
        expect(calls[0][1].stream.behaviorHints.filename).toBe('Same.mkv');
        const streams = (await fetchStreams([torrentio], 'series', 'tt1:1:1')).streams;
        expect(chooseReplacement({ ...base, reason: 'removed', batch: 'x', tried: streams.map(streamKey) }, streams, { settings: DEFAULT_SETTINGS })).toBeNull();
    });

    test('no streams at all is no answer either, before giving up', async () => {
        answers.stream = { streams: [] };
        const { calls, keeper, later } = setup({ auto: true });
        await keeper.run();
        later(130000);
        await keeper.run();
        expect(calls).toEqual([]);
        answers.stream = { streams: [rd('Show.mkv')] };
        later(130000);
        await keeper.run();
        expect(calls.map(([action]) => action)).toEqual(['source']);
    });

    test('waits when an add-on didn’t answer, before giving up', async () => {
        const { calls, keeper, later } = setup({ batch: 'season:auto:tt1:1' });
        keeper.setContext({ addons: [torrentio, addon('Comet', ['stream'])] });
        answers['comet.example'] = { streams: [] };
        await keeper.run();
        await keeper.run();
        expect(asked).toHaveLength(2);
        later(130000);
        await keeper.run();
        expect(calls).toEqual([]);
        later(130000);
        await keeper.run();
        expect(calls).toEqual([['give-up', { reason: 'expired' }]]);
    });

    test('waits longer when nothing answers: that is the connection', async () => {
        const { calls, keeper, later } = setup();
        for (let i = 0; i < 10; i++) {
            await keeper.run();
            later(130000);
        }
        expect(asked).toHaveLength(10);
        expect(calls).toEqual([]);
        answers.stream = { streams: [rd('Show.mkv')] };
        await keeper.run();
        expect(calls.map(([action]) => action)).toEqual(['source']);
    });

    test('saves details and subtitles once each', async () => {
        answers['meta/series/tt1'] = { meta: { name: 'Show', videos: [] } };
        answers.subtitles = { subtitles: [{ lang: 'eng', url: 'https://s.example/en' }] };
        const { calls, keeper } = setup({ status: 'done', reason: null, hasDetails: false, subtitlesChecked: false });
        await keeper.run();
        await keeper.run();
        expect(calls).toEqual([['meta', 'Show'], ['subtitles', { subtitles: [{ lang: 'eng', url: 'https://s.example/en', others: [] }] }]]);
    });
});

describe('the keeper and automatic downloads', () => {
    // An engine that only keeps its list; tests move the downloads on.
    function setup({ settings, items = [], list } = {}) {
        const calls = [];
        let made = 0;
        const state = { settings: { ...DEFAULT_SETTINGS, autoEnabled: true, limitBytes: 200 * GB, ...settings }, items };
        const client = {
            get: () => ({ phase: 'ready', state }),
            refresh: async () => { /* already current */ },
            add: async (added) => {
                added.forEach((input) => {
                    calls.push(['add', input.videoId]);
                    state.items = state.items.concat({ ...have(input.videoId, 'queued'), ...input, id: `new${++made}`, tried: [], stream: input.stream });
                });
            },
            remove: async (id) => {
                calls.push(['remove', state.items.find((item) => item.id === id).videoId]);
                state.items = state.items.filter((item) => item.id !== id);
            },
            act: async (id, action) => {
                calls.push([action, state.items.find((item) => item.id === id).videoId]);
                if (action === 'source') state.items = state.items.map((item) => (item.id === id ? { ...item, status: 'queued' } : item));
            },
            saveMeta: async () => { /* not looked at here */ },
        };
        let time = Date.parse('2026-12-26T12:00:00Z');
        const keeper = createKeeper({ client, now: () => time });
        keeper.setContext({ addons: [torrentio, cinemeta], subtitleLanguages: ['eng'], continueWatching: list || [] });
        const set = (videoId, patch) => { state.items = state.items.map((item) => (item.videoId === videoId ? { ...item, ...patch } : item)); };
        return { calls, client, keeper, state, set, later: (ms) => { time += ms; }, added: () => calls.filter(([action]) => action === 'add').map(([, id]) => id) };
    }
    const have = (videoId, status, patch) => ({
        id: `id-${videoId}`, type: 'series', metaId: videoId.split(':')[0], videoId, status, reason: null, auto: true, batch: null, received: 0, tried: [], hasDetails: true,
        subtitles: [], subtitlesChecked: true, kind: 'direct', stream: { filename: `${videoId}.mkv` }, ...patch,
    });
    const finish = (test) => (id) => test.set(id, { status: 'done', received: 2 * GB });
    beforeEach(() => {
        localStorage.clear();
        ['tt1', 'tt2', 'tt3'].forEach((id) => {
            answers[`meta/series/${id}`] = { meta: { name: 'Show', videos: Array.from({ length: 6 }, (_, index) => ({ id: `${id}:1:${index + 1}`, season: 1, episode: index + 1 })) } };
        });
        answers['meta/movie/tt5'] = { meta: { name: 'Show', releaseInfo: '2010' } };
        answers.stream = { streams: [p2p('a'), rd('Show.mkv')] };
    });
    const list = [watching('tt1', 'tt1:1:1'), film('tt5'), watching('tt2', 'tt2:1:3')];
    const order = ['tt1:1:1', 'tt1:1:2', 'tt1:1:3', 'tt5', 'tt2:1:3', 'tt2:1:4', 'tt2:1:5'];

    test('nothing while the switch is off', async () => {
        const off = setup({ settings: { autoEnabled: false }, list });
        await off.keeper.run();
        expect(off.calls).toEqual([]);
        expect(asked).toEqual([]);
    });

    test('hands over the whole list in order, a few at a time, as the ones before finish', async () => {
        const test = setup({ list });
        await test.keeper.run();
        expect(test.added()).toEqual(order.slice(0, 4));
        await test.keeper.run();
        expect(test.added()).toHaveLength(4);
        for (const id of order) {
            finish(test)(id);
            await test.keeper.run();
        }
        expect(test.added()).toEqual(order);
        expect(test.state.items.every((item) => item.stream.url && !item.stream.infoHash)).toBe(true);
        expect(test.keeper.autoStatus()).toMatchObject({ wanted: 7, noStream: 0 });
    });

    test('has more ready to finish when downloads carry on after closing', async () => {
        const test = setup({ list, settings: { keepRunning: true } });
        await test.keeper.run();
        expect(test.added()).toEqual(order);
    });

    test('a show that moves to the top goes before what hasn’t started', async () => {
        const test = setup({ list });
        await test.keeper.run();
        test.set('tt1:1:1', { status: 'downloading', received: GB });
        test.calls.length = 0;
        test.keeper.setContext({ continueWatching: [watching('tt3', 'tt3:1:1'), ...list] });
        await test.keeper.run();
        // The one already on its way isn't thrown away.
        expect(test.state.items.map((item) => item.videoId)).toEqual(['tt1:1:1', 'tt3:1:1', 'tt3:1:2', 'tt3:1:3']);
    });

    test('what left the list isn’t started any more; what is on the disk stays', async () => {
        const test = setup({ list: [film('tt5')], items: [
            have('tt9:1:1', 'queued'), have('tt9:1:2', 'done', { received: GB }), have('tt9:1:3', 'paused', { received: GB }), have('tt9:1:4', 'queued', { auto: false }),
        ] });
        await test.keeper.run();
        expect(test.calls).toEqual([['remove', 'tt9:1:1'], ['add', 'tt5']]);
    });

    test('an empty list, as when Neo has just opened, changes nothing', async () => {
        const test = setup({ list: [], items: [have('tt9:1:1', 'queued')] });
        await test.keeper.run();
        expect(test.calls).toEqual([]);
    });

    test('a show whose details don’t load keeps its place in the queue', async () => {
        answers['meta/series/tt1'] = null;
        const test = setup({ list, items: [have('tt1:1:1', 'queued')] });
        await test.keeper.run();
        expect(test.calls.filter(([action]) => action === 'remove')).toEqual([]);
        // Asked again soon, not only at the next full look.
        answers['meta/series/tt1'] = { meta: { name: 'Show', videos: videos(3) } };
        finish(test)('tt1:1:1');
        test.later(6 * 60 * 1000);
        await test.keeper.run();
        expect(test.added()).toContain('tt1:1:2');
    });

    test('once space runs out, nothing lower in the list goes first', async () => {
        const test = setup({ list, items: [have('tt1:1:1', 'done'), have('tt1:1:2', 'waiting', { reason: 'limit', size: 3 * GB })] });
        await test.keeper.run();
        expect(test.added()).toEqual([]);
        // Ones that were already in the queue don't take its place either.
        test.state.items = test.state.items.concat(have('tt5', 'queued'), have('tt2:1:3', 'waiting', { reason: 'limit' }), have('tt2:1:4', 'paused'));
        await test.keeper.run();
        expect(test.calls).toEqual([['remove', 'tt5'], ['remove', 'tt2:1:3']]);
        test.state.items = test.state.items.filter((item) => item.videoId !== 'tt2:1:4');
        // One bigger than the whole limit would hold up everything for good.
        test.set('tt1:1:2', { size: 300 * GB });
        await test.keeper.run();
        expect(test.added()).toEqual(['tt1:1:3', 'tt5', 'tt2:1:3', 'tt2:1:4']);
    });

    test('passes over an episode without a stream, and looks again later', async () => {
        // The first that matches counts.
        answers = { 'stream/series/tt1:1:1': { streams: [] }, ...answers };
        const test = setup({ list: [watching('tt1', 'tt1:1:1')] });
        await test.keeper.run();
        await test.keeper.run();
        expect(test.added()).toEqual(['tt1:1:2', 'tt1:1:3']);
        expect(asked.filter((url) => decodeURIComponent(url).includes('stream/series/tt1:1:1'))).toHaveLength(1);
        expect(test.keeper.autoStatus()).toMatchObject({ wanted: 3, noStream: 1 });
        delete answers['stream/series/tt1:1:1'];
        test.later(4 * 60 * 60 * 1000);
        await test.keeper.run();
        expect(test.added()).toContain('tt1:1:1');
        expect(test.keeper.autoStatus().noStream).toBe(0);
    });

    test('one that failed is tried with another stream after a while', async () => {
        const failed = have('tt1:1:1', 'error', { reason: 'no-stream', tried: [streamKey(rd('Show.mkv'))], stream: { filename: 'Show.mkv' } });
        const test = setup({ list: [watching('tt1', 'tt1:1:1')], items: [failed] });
        await test.keeper.run();
        expect(test.calls.filter(([action]) => action === 'source')).toEqual([]);
        answers.stream = { streams: [rd('Show.mkv'), rd('Show.Another.mkv')] };
        test.later(7 * 60 * 60 * 1000);
        await test.keeper.run();
        expect(test.calls).toContainEqual(['source', 'tt1:1:1']);
    });

    test('one that was watched and then removed for its space isn’t fetched again', async () => {
        const test = setup({ list: [watching('tt1', 'tt1:1:1')], items: [have('tt1:1:1', 'done', { watchedAt: 1 })] });
        await test.keeper.run();
        test.state.items = test.state.items.filter((item) => item.videoId !== 'tt1:1:1');
        await test.keeper.run();
        expect(test.added()).toEqual(['tt1:1:2', 'tt1:1:3']);
    });

    test('a source that turns out to send another episode is swapped for the next', async () => {
        answers.stream = { streams: [rd('Show.S01E01.WEB.mkv'), rd('Show.S01E01.BluRay.mkv')] };
        const wrong = have('tt1:1:1', 'downloading', { name: 'Show', season: 1, episode: 1, received: 5, sourceName: 'Show.S01E07.mkv', stream: { filename: 'Show.S01E01.WEB.mkv', videoSize: 2 * GB } });
        const test = setup({ list: [watching('tt1', 'tt1:1:1')], items: [wrong], settings: { autoEpisodes: 1 } });
        const given = [];
        const { act } = test.client;
        test.client.act = async (id, action, body) => { given.push(body.stream.behaviorHints.filename); await act(id, action); };
        await test.keeper.run();
        expect(given).toEqual(['Show.S01E01.BluRay.mkv']);
        test.set('tt1:1:1', { sourceName: 'Show.S01E01.BluRay.mkv' });
        await test.keeper.run();
        expect(given).toHaveLength(1);
    });

    test('says how many titles it leaves out', async () => {
        localStorage.setItem('library_recent', JSON.stringify({ items: { tt5: { state: { lastWatched: '2026-08-01T00:00:00Z', overallTimeWatched: 1e7, duration: 1e6 } } } }));
        const test = setup({ list });
        await test.keeper.run();
        expect(test.added()).not.toContain('tt5');
        expect(test.keeper.autoStatus()).toMatchObject({ wanted: 6, leftOut: 1 });
    });

    test('one that only lost its link goes on with the file it had', async () => {
        const failed = have('tt1:1:1', 'error', { reason: 'expired', received: GB, name: 'Show', season: 1, episode: 1, stream: { filename: 'Show.S01E01.B.mkv', videoSize: 2 * GB } });
        answers.stream = { streams: [rd('Show.S01E01.A.mkv'), rd('Show.S01E01.B.mkv')] };
        const test = setup({ list: [watching('tt1', 'tt1:1:1')], items: [failed], settings: { autoEpisodes: 1 } });
        const given = [];
        const { act } = test.client;
        test.client.act = async (id, action, body) => { given.push(body.stream.behaviorHints.filename); await act(id, action); };
        await test.keeper.run();
        expect(given).toEqual(['Show.S01E01.B.mkv']);
    });

    describe('turning the switch off', () => {
        const busy = () => [
            have('tt1:1:1', 'done', { received: GB }), have('tt1:1:2', 'downloading', { received: GB }), have('tt1:1:3', 'queued'), have('tt5', 'needs-stream', { type: 'movie', received: 5 }),
            have('tt7:1:1', 'downloading', { auto: false, received: 5 }), have('tt7:1:2', 'queued', { auto: false }),
        ];
        const start = async () => {
            const test = setup({ list, items: busy() });
            const { act } = test.client;
            // As the engine does it.
            test.client.act = async (id, action, body) => {
                await act(id, action, body);
                if (action === 'pause' || action === 'resume') test.state.items = test.state.items.map((item) => (item.id === id ? { ...item, status: action === 'pause' ? 'paused' : 'queued' } : item));
            };
            await test.keeper.run();
            test.calls.length = 0;
            return test;
        };
        const turn = async (test, on) => {
            test.state.settings = { ...test.state.settings, autoEnabled: on };
            await test.keeper.run();
        };

        test('stops the automatic ones at once, keeps what they have, and leaves the person’s own alone', async () => {
            const test = await start();
            await turn(test, false);
            const statuses = Object.fromEntries(test.state.items.map((item) => [item.videoId, item.status]));
            expect(statuses).toEqual({ 'tt1:1:1': 'done', 'tt1:1:2': 'paused', tt5: 'paused', 'tt7:1:1': 'downloading', 'tt7:1:2': 'queued' });
            // One the person then starts again themselves isn't stopped again.
            test.set('tt1:1:2', { status: 'queued' });
            await test.keeper.run();
            expect(test.state.items.find(({ videoId }) => videoId === 'tt1:1:2').status).toBe('queued');
        });

        test('turned on again, also after a restart, they carry on; one paused by hand stays paused', async () => {
            const test = await start();
            test.set('tt1:1:2', { status: 'paused' });
            await turn(test, false);
            const later = setup({ list, items: test.state.items, settings: { autoEnabled: false } });
            await later.keeper.run();
            expect(later.calls).toEqual([]);
            later.calls.length = 0;
            await turn(later, true);
            expect(later.calls.filter(([action]) => action === 'resume')).toEqual([['resume', 'tt5']]);
            await later.keeper.run();
            expect(later.calls.filter(([action]) => action === 'resume')).toHaveLength(1);
        });
    });

    describe('a torrent that hardly moves', () => {
        const MINUTE = 60 * 1000;
        const torrent = (patch) => have('tt1:1:1', 'downloading', {
            kind: 'torrent', name: 'Show', season: 1, episode: 1, size: 2 * GB, received: 100, stream: { infoHash: hash('a'), fileIdx: 0 }, ...patch,
        });
        const start = (patch) => {
            answers.stream = { streams: [p2p('a'), p2p('b'), p2p('c')] };
            const test = setup({ list: [watching('tt1', 'tt1:1:1')], items: [torrent(patch)], settings: { autoEpisodes: 1 } });
            const given = [];
            const { act } = test.client;
            test.client.act = async (id, action, body) => { given.push(body.stream.infoHash[0]); await act(id, action); };
            // `rate`: bytes a second for the next minutes
            const run = async (minutes, rate) => {
                for (let i = 0; i < minutes; i++) {
                    test.later(MINUTE);
                    const item = test.state.items.find(({ videoId }) => videoId === 'tt1:1:1');
                    if (item) test.set('tt1:1:1', { received: item.received + rate * 60 });
                    await test.keeper.run();
                }
            };
            return { ...test, given, run };
        };

        test('gets another one after ten minutes', async () => {
            const { given, run, keeper } = start();
            await keeper.run();
            await run(9, 5000);
            expect(given).toEqual([]);
            await run(2, 5000);
            expect(given).toEqual(['b']);
        });

        test('stays when it is merely slow, or while downloads wait for a stream', async () => {
            const slow = start();
            await slow.keeper.run();
            await slow.run(40, 150 * 1024);
            expect(slow.given).toEqual([]);
            const held = start({ status: 'queued', reason: 'streaming' });
            await held.keeper.run();
            await held.run(40, 0);
            expect(held.given).toEqual([]);
        });

        test('makes way for the others when there is no better one', async () => {
            const { given, run, keeper, state } = start({ tried: [`${hash('b')}:0`, `${hash('c')}:0`] });
            await keeper.run();
            await run(11, 1000);
            expect(given).toEqual([]);
            expect(state.items.map(({ videoId }) => videoId)).not.toContain('tt1:1:1');
            expect(state.items.map(({ videoId }) => videoId)).toContain('tt1:1:2');
        });

        test('one the person asked for is left alone, and so is a direct link', async () => {
            for (const patch of [{ auto: false }, { kind: 'direct' }]) {
                const { given, run, keeper, state } = start(patch);
                await keeper.run();
                await run(30, 1000);
                expect(given).toEqual([]);
                expect(state.items.map(({ videoId }) => videoId)).toContain('tt1:1:1');
            }
        });
    });

    test('what hasn’t started is chosen again when the Auto-Pick settings change', async () => {
        answers.stream = { streams: [rd('Show.1080.mkv'), rd('Show.720.mkv', { quality: '720p' })] };
        const test = setup({ list: [watching('tt1', 'tt1:1:1')] });
        await test.keeper.run();
        test.set('tt1:1:1', { status: 'downloading', received: GB });
        const files = () => test.state.items.map((item) => (item.stream.behaviorHints || item.stream).filename);
        expect(files()).toEqual(['Show.1080.mkv', 'Show.1080.mkv', 'Show.1080.mkv']);
        setGlobalAutoPickSettings({ qualities: [{ key: '720p', enabled: true }, { key: '1080p', enabled: true }] });
        await test.keeper.run();
        expect(files()).toEqual(['Show.1080.mkv', 'Show.720.mkv', 'Show.720.mkv']);
    });

    test('one the person deleted stays away', async () => {
        dismiss('tt1:1:1');
        const test = setup({ list: [watching('tt1', 'tt1:1:1')] });
        await test.keeper.run();
        expect(test.added()).toEqual(['tt1:1:2', 'tt1:1:3']);
    });
});

describe('the connection to the engine', () => {
    const item = (id, patch) => ({ id, type: 'series', videoId: id, status: 'done', ...patch });
    const reply = (status, body) => { global.fetch = async () => ({ ok: status < 400, status, json: async () => body }); };

    test('hidden without a launcher, with an old one, and off Windows', async () => {
        const elsewhere = createClient({ supported: () => false });
        elsewhere.subscribe(() => { /* nothing to redraw */ });
        expect(elsewhere.get().phase).toBe('off');

        reply(404, { error: 'unknown' });
        const old = createClient({ supported: () => true });
        reply(404, null);
        await old.refresh();
        expect(old.get().phase).toBe('off');

        global.fetch = async () => { throw new TypeError('Failed to fetch'); };
        const browser = createClient({ supported: () => true });
        await browser.refresh();
        expect(browser.get().phase).toBe('unknown');
        await browser.refresh();
        await browser.refresh();
        expect(browser.get().phase).toBe('off');
    });

    test('keeps the last state through a hiccup, and unchanged items keep their object', async () => {
        const client = createClient({ supported: () => true });
        let redraws = 0;
        reply(200, { items: [item('a'), item('b', { received: 1 })] });
        await client.refresh();
        client.subscribe(() => { redraws++; });
        const [first] = client.get().state.items;
        reply(503, { error: 'starting' });
        await client.refresh();
        expect(client.get().phase).toBe('ready');
        reply(200, { items: [item('a'), item('b', { received: 2 })] });
        await client.refresh();
        expect(client.get().state.items[0]).toBe(first);
        const before = redraws;
        await client.refresh();
        expect(redraws).toBe(before);
        reply(400, { error: 'bad-stream' });
        await expect(client.add([])).rejects.toMatchObject({ code: 'bad-stream' });
    });
});

describe('playing', () => {
    test('the link carries the show and episode, and says it is a downloaded copy', async () => {
        const url = `http://127.0.0.1:12472/file/${'a'.repeat(48)}/Show.mkv`;
        const item = { id: 'i1', type: 'series', metaId: 'tt1', videoId: 'tt1:1:1', season: 1, addon: { id: 'org.Torrentio' }, play: { url, name: 'Downloaded' } };
        const link = await playerLink(item, 'http://127.0.0.1:12472/offline/x/manifest.json');
        const parts = link.replace('#/player/', '').split('/').map(decodeURIComponent);
        expect(parts.slice(1)).toEqual(['http://127.0.0.1:12472/offline/x/manifest.json', 'http://127.0.0.1:12472/offline/x/manifest.json', 'series', 'tt1', 'tt1:1:1']);
        expect(isDownloadedCopy({ streamTransportUrl: parts[1] })).toBe(true);
        expect(isDownloadedCopy({ streamTransportUrl: torrentio.transportUrl })).toBe(false);
        expect(isDownloadedCopy({})).toBe(false);

        // Skip Intro compares with the season's other downloads, or asks the add-on.
        const state = { offlineUrl: parts[1], items: [item] };
        expect(neighboursUrl(item, state, [cinemeta, torrentio])).toBe(torrentio.transportUrl);
        expect(neighboursUrl(item, state, [])).toBe(parts[1]);
        expect(neighboursUrl(item, { ...state, items: [item, { ...item, id: 'i2', videoId: 'tt1:1:2' }] }, [torrentio])).toBe(parts[1]);
    });

    test('says what is going on', () => {
        expect(statusText({ status: 'waiting', reason: 'limit', missingBytes: 1.25 * GB })).toBe('Waiting for space: 1.3 GB over your limit');
        expect(statusText({ status: 'downloading', speed: 10 * 1024 ** 2, size: GB, received: 0, kind: 'direct' })).toBe('10 MB/s · 2 min left');
        expect(statusText({ status: 'done', offline: true })).toBe('Ready offline');
        expect(statusText({ status: 'queued', reason: 'streaming' })).toBe('Waiting while you stream');
    });

    test('knows which torrent a stream is, that it is none, or that it can\'t tell', () => {
        const hash = 'ab'.repeat(20);
        expect(torrentOf({ infoHash: hash, fileIdx: 1 })).toBe(hash);
        expect(torrentOf({ url: `magnet:?xt=urn:btih:${hash}&dn=x` })).toBe(hash);
        expect(torrentOf({ url: 'https://debrid.example/x' })).toBeNull();
        expect(torrentOf(null)).toBeUndefined();
        expect(torrentOf(undefined)).toBeUndefined();
    });
});

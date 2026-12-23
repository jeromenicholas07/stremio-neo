// The page's side of downloads: finding streams, planning seasons, automatic
// downloads, and keeping the engine supplied.
const { createClient } = require('../src/services/downloads/client');
const { fetchStreams, rankStreams, isDownloadable, torrentOf, forEngine, streamKey, serves } = require('../src/services/downloads/streams');
const { findSeason, planSeason } = require('../src/services/downloads/season');
const { fetchSubtitles, languageCode } = require('../src/services/downloads/details');
const { findAutoDownloads } = require('../src/services/downloads/auto');
const { createKeeper, chooseReplacement } = require('../src/services/downloads/keeper');
const { playerLink, isDownloadedCopy, neighboursUrl } = require('../src/services/downloads/play');
const { formatBytes, statusText } = require('../src/services/downloads/format');
const { getDefaultAutoPickSettings } = require('../src/common/autoPick');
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
        const upTo1080 = rankStreams(streams, autoPick, { quality: '1080p', torrentsOnly: true });
        expect(upTo1080.map((stream) => stream.infoHash[0])).toEqual(['b', 'c']);
        expect(rankStreams(streams, autoPick, { quality: '1080p', torrentsOnly: true, tried: [streamKey(streams[1])] })[0].infoHash[0]).toBe('c');
        expect(rankStreams(streams, autoPick, { torrentsOnly: true, quality: '1080p', maxBytes: 1.5 * GB })[0].infoHash[0]).toBe('c');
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

describe('automatic downloads', () => {
    const watching = (id, videoId, progress = 20) => ({ _id: id, type: 'series', progress, deepLinks: { metaDetailsStreams: `#/detail/series/${id}/${encodeURIComponent(videoId)}` } });
    const state = (settings, items = []) => ({ settings: { ...DEFAULT_SETTINGS, autoEnabled: true, ...settings }, items });
    beforeEach(() => {
        answers['meta/series/tt1'] = { meta: { name: 'Show', videos: [
            ...videos(3), { id: 'tt1:1:4', season: 1, episode: 4, released: '2099-01-01T00:00:00.000Z' }, { id: 'tt1:0:1', season: 0, episode: 1 },
        ] } };
    });

    test('the next two episodes, over P2P', async () => {
        answers.stream = { streams: [p2p('a', { quality: '4k', size: 4 }), p2p('b', { seeders: 2 }), p2p('c', { size: 9 }), p2p('d', { size: 3 })] };
        const found = await findAutoDownloads({ items: [watching('tt1', 'tt1:1:1', 95)], addons: [cinemeta, torrentio], state: state() });
        expect(found.map(({ videoId, stream, auto }) => [videoId, stream.infoHash[0], auto])).toEqual([['tt1:1:2', 'd', true], ['tt1:1:3', 'd', true]]);
        expect(found[0]).toMatchObject({ name: 'Show', title: 'Part 2', season: 1, episode: 2, metaId: 'tt1' });
    });

    test('nothing when the best stream is a debrid one, already there, or not out yet', async () => {
        answers.stream = { streams: [p2p('a'), rd('Show.mkv')] };
        const input = { items: [watching('tt1', 'tt1:1:1')], addons: [cinemeta, torrentio] };
        expect(await findAutoDownloads({ ...input, state: state() })).toEqual([]);
        answers.stream = { streams: [p2p('a')] };
        expect(await findAutoDownloads({ ...input, state: state({}, [{ videoId: 'tt1:1:1' }, { videoId: 'tt1:1:2' }]) })).toEqual([]);
        const last = await findAutoDownloads({ ...input, items: [watching('tt1', 'tt1:1:3', 95)], state: state() });
        expect(last).toEqual([]);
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

    test('looks for automatic downloads only when the switch is on, and once per list', async () => {
        answers['meta/series/tt1'] = { meta: { name: 'Show', videos: videos(3) } };
        answers.stream = { streams: [p2p('a')] };
        const watching = [{ _id: 'tt1', type: 'series', progress: 0, deepLinks: { metaDetailsStreams: '#/detail/series/tt1/tt1%3A1%3A2' } }];
        const off = setup({ status: 'done' });
        off.keeper.setContext({ continueWatching: watching });
        await off.keeper.run();
        expect(asked).toEqual([]);
        const on = setup({ status: 'done' }, { autoEnabled: true });
        on.keeper.setContext({ continueWatching: watching });
        await on.keeper.run();
        await on.keeper.run();
        expect(on.calls.map(([action, items]) => [action, items.map(({ videoId }) => videoId)])).toEqual([['add', ['tt1:1:2', 'tt1:1:3']]]);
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

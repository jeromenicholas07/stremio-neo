const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Engine } = require('../downloads/engine');
const { createServer, parseRange } = require('../downloads/server');
const net = require('../downloads/net');
const { GB, MB } = require('../downloads/policy');

jest.setTimeout(30000);

const HASH = 'a'.repeat(40);
const KEY = 'SECRETDEBRIDKEY123';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what = 'condition') {
    for (let i = 0; i < 1000; i++) {
        if (await check()) return;
        await sleep(10);
    }
    throw new Error(`never happened: ${what}`);
}

// A web server whose behaviour each test sets. `files` maps a path to
// { body, ... }; every request is recorded.
function fakeServer() {
    const state = { files: {}, requests: [], infoHash: {} };
    const server = http.createServer((request, response) => {
        const url = request.url.split('?')[0];
        state.requests.push({ url, range: request.headers.range || null, headers: request.headers, method: request.method });
        const create = /^\/([a-f0-9]{40})\/create$/.exec(url);
        if (create) {
            const asked = state.requests[state.requests.length - 1];
            asked.body = '';
            request.on('data', (chunk) => { asked.body += chunk; });
            response.setHeader('content-type', 'application/json');
            return response.end(JSON.stringify(state.create ? state.create(create[1]) : { infoHash: create[1], files: state.infoHash[create[1]] || [], guessedFileIdx: 0 }));
        }
        const file = state.files[url];
        if (!file) {
            response.statusCode = 404;
            return response.end('nope');
        }
        if (file.status) response.statusCode = file.status;
        Object.entries(file.headers || {}).forEach(([name, value]) => response.setHeader(name, value));
        if (file.redirect) {
            response.writeHead(302, { location: file.redirect });
            return response.end();
        }
        const { body } = file;
        const range = !file.ignoreRange && /^bytes=(\d+)-$/.exec(request.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        if (range) {
            response.statusCode = 206;
            response.setHeader('content-range', `bytes ${start}-${body.length - 1}/${body.length}`);
        }
        if (!file.chunked) response.setHeader('content-length', body.length - start);
        // cutAt: the connection drops once, there. holdAt: it stops sending there.
        const cut = file.cutAt && start < file.cutAt ? file.cutAt : null;
        const hold = file.holdAt && start < file.holdAt ? file.holdAt : null;
        const end = cut || hold || body.length;
        response.write(body.subarray(start, end), () => {
            if (cut) {
                file.cutAt = null;
                return response.destroy();
            }
            if (!hold) response.end();
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({
            ...state,
            state,
            port: server.address().port,
            close: () => new Promise((done) => {
                server.closeAllConnections();
                server.close(done);
            }),
        }));
    });
}

let web;
let dir;
let engines;
let skew;
let logs;
let free;

const videos = () => path.join(dir, 'videos');
const data = () => path.join(dir, 'data');
const url = (name) => `http://files.example:${web.port}/${name}`;

// Every name leads to the fake server, so links look public while the real
// address checks still run on everything else.
const lookup = (host, options, callback) => (options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4));

async function makeEngine(options) {
    const engine = new Engine({
        dataDir: data(),
        defaultFolder: videos(),
        serverUrl: `http://127.0.0.1:${web.port}`,
        freeSpace: async () => free,
        now: () => Date.now() + skew,
        log: (line) => logs.push(line),
        net: {
            openPublic: (address, rest) => net.openPublic(address, { ...rest, lookup }),
            readPublic: (address, rest) => net.readPublic(address, { ...rest, lookup }),
        },
        ...options,
    });
    engines.push(engine);
    await engine.start({ timer: false });
    return engine;
}

const bytes = (size) => crypto.randomBytes(size);
const episode = (number, patch) => ({
    type: 'series', metaId: 'tt1', videoId: `tt1:1:${number}`, name: 'The Show', title: `Part ${number}`, season: 1, episode: number,
    addon: { id: 'org.addon', name: 'Addon' }, ...patch,
});
const direct = (name, hints) => ({ name: 'RD+ 1080p', title: 'The.Show.1080p', url: url(name), behaviorHints: { filename: 'The.Show.S01E01.mkv', ...hints } });
const torrent = { name: 'Torrentio', title: 'x', infoHash: HASH, fileIdx: 0, sources: ['tracker:udp://tracker.example:1337/announce', 'tracker:https://private.example/PASSKEY99/announce'] };

function allText(folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).map((entry) => {
        const full = path.join(folder, entry.name);
        return entry.isDirectory() ? allText(full) : `${entry.name}\n${fs.readFileSync(full, 'latin1')}`;
    }).join('\n');
}

beforeEach(async () => {
    web = await fakeServer();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-downloads-'));
    engines = [];
    skew = 0;
    logs = [];
    free = 1000 * GB;
});

afterEach(async () => {
    await Promise.all(engines.map((engine) => engine.stop()));
    await web.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('copying', () => {
    test('trackers are passed on, and left to Stremio when the add-on names none', async () => {
        web.state.infoHash[HASH] = [{ name: 'x.mkv', length: 10 }];
        web.state.files[`/${HASH}/0`] = { body: bytes(10) };
        const engine = await makeEngine();
        const asked = () => web.state.requests.filter(({ url }) => url.endsWith('/create')).map(({ body }) => JSON.parse(body));
        const first = await engine.add(episode(1, { stream: torrent }));
        await until(() => engine.find(first.id).status === 'done');
        expect(asked()[0].peerSearch.sources).toEqual([`dht:${HASH}`, ...torrent.sources]);
        const second = await engine.add(episode(2, { stream: { ...torrent, sources: undefined } }));
        await until(() => engine.find(second.id).status === 'done');
        expect(asked()[1]).toEqual({ torrent: { infoHash: HASH }, guessFileIdx: false });
    });

    test('a torrent, under a readable name, with the bytes intact', async () => {
        const body = bytes(3 * MB);
        web.state.infoHash[HASH] = [{ name: 'show.s01e01.mp4', length: body.length }];
        web.state.files[`/${HASH}/0`] = { body };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: torrent }));
        await until(() => engine.find(id).status === 'done', 'done');
        const file = path.join(videos(), 'The Show', 'The Show - S01E01 - Part 1.mp4');
        expect(fs.readFileSync(file).equals(body)).toBe(true);
        expect(fs.existsSync(`${file}.part`)).toBe(false);
    });

    test('carries on after a restart from what is on the disk', async () => {
        const body = bytes(12 * MB);
        web.state.infoHash[HASH] = [{ name: 'a.mkv', length: body.length }];
        web.state.files[`/${HASH}/0`] = { body, holdAt: 9 * MB };
        const first = await makeEngine();
        const { id } = await first.add(episode(1, { stream: torrent }));
        await until(() => first.find(id).received === 9 * MB, 'held');
        await first.stop();

        web.state.files[`/${HASH}/0`] = { body };
        web.state.requests.length = 0;
        const second = await makeEngine();
        second.tick();
        await until(() => second.find(id).status === 'done', 'done');
        const { range } = web.state.requests.find((request) => request.url === `/${HASH}/0`);
        // Four megabytes are copied again in case the last writes were lost.
        expect(range).toBe(`bytes=${5 * MB}-`);
        expect(fs.readFileSync(second.filePath(second.find(id))).equals(body)).toBe(true);
    });

    test('carries on after the connection drops', async () => {
        const body = bytes(6 * MB);
        web.state.files['/v'] = { body, cutAt: 4 * MB };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'queued' && engine.find(id).retryAt, 'waiting to retry');
        skew += 6000;
        engine.tick();
        await until(() => engine.find(id).status === 'done', 'done');
        expect(web.state.requests.map(({ range }) => range)).toEqual([null, expect.stringMatching(/^bytes=\d+-$/)]);
        expect(fs.readFileSync(engine.filePath(engine.find(id))).equals(body)).toBe(true);
    });

    test('starts over when the server ignores where it was asked to start', async () => {
        const body = bytes(6 * MB);
        web.state.files['/v'] = { body, cutAt: 5 * MB, ignoreRange: true };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).retryAt, 'waiting to retry');
        web.state.files['/v'] = { body, ignoreRange: true };
        skew += 6000;
        engine.tick();
        await until(() => engine.find(id).status === 'done', 'done');
        expect(fs.readFileSync(engine.filePath(engine.find(id))).equals(body)).toBe(true);
    });

    test('starts over when another file turns up behind the same link', async () => {
        web.state.files['/v'] = { body: bytes(6 * MB), cutAt: 5 * MB };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).retryAt, 'waiting to retry');
        const body = bytes(7 * MB);
        web.state.files['/v'] = { body };
        skew += 6000;
        engine.tick();
        await until(() => engine.find(id).status === 'done', 'done');
        expect(fs.readFileSync(engine.filePath(engine.find(id))).equals(body)).toBe(true);
    });

    test('pause stops it, resume carries on', async () => {
        const body = bytes(6 * MB);
        web.state.files['/v'] = { body, holdAt: 5 * MB };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).received === 5 * MB, 'held');
        await engine.pause(id);
        engine.tick();
        expect(engine.find(id).status).toBe('paused');
        web.state.files['/v'] = { body };
        await engine.resume(id);
        await until(() => engine.find(id).status === 'done', 'done');
        expect(web.state.requests[1].range).toBe(`bytes=${5 * MB}-`);
    });

    test('never replaces a file that was already there', async () => {
        const mine = path.join(videos(), 'The Show', 'The Show - S01E01 - Part 1.mkv');
        fs.mkdirSync(path.dirname(mine), { recursive: true });
        fs.writeFileSync(mine, 'mine');
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'done', 'done');
        expect(fs.readFileSync(mine, 'utf8')).toBe('mine');
        expect(engine.find(id).file).toContain('(2)');
    });

    test('the same episode is only queued once, even when asked twice at once', async () => {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const engine = await makeEngine();
        const results = await Promise.all([engine.add(episode(1, { stream: direct('v'), auto: true })), engine.add(episode(1, { stream: direct('v') }))]);
        expect(results[1]).toEqual({ id: results[0].id, existing: true });
        expect(engine.items).toHaveLength(1);
        // Asked for by hand as well, so it is never cleaned up.
        expect(engine.items[0].auto).toBe(false);
    });

    test('replacing the stream of a running download does not get stuck', async () => {
        web.state.files['/v'] = { body: bytes(6 * MB), holdAt: 5 * MB };
        const body = bytes(5 * MB);
        web.state.files['/w'] = { body };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).received > 0, 'started');
        await engine.setSource(id, { stream: direct('w', { filename: 'other.mp4' }) });
        await until(() => engine.find(id).status === 'done', 'done');
        expect(engine.find(id).file).toMatch(/\.mp4$/);
        expect(engine.find(id).tried).toEqual(['The.Show.S01E01.mkv|']);
        expect(fs.readFileSync(engine.filePath(engine.find(id))).equals(body)).toBe(true);
        expect(fs.readdirSync(path.join(videos(), 'The Show'))).toHaveLength(1);
    });
});

describe('links and keys', () => {
    test('no link, key or private tracker reaches the disk or the log', async () => {
        const body = bytes(6 * MB);
        web.state.files[`/${KEY}/v`] = { redirect: `/${KEY}/real` };
        web.state.files[`/${KEY}/real`] = { body, holdAt: 5 * MB };
        web.state.infoHash[HASH] = [{ name: 'a.mkv', length: 5 * MB }];
        const engine = await makeEngine();
        const stream = { ...direct(`${KEY}/v`), description: `Get it at ${url(KEY)}`, behaviorHints: { proxyHeaders: { request: { Authorization: `Bearer ${KEY}` } } } };
        await engine.add(episode(1, { stream }));
        await engine.add(episode(2, { stream: torrent }));
        await until(() => engine.items[0].received > 0, 'started');
        await engine.save();
        await engine.stop();
        const everything = `${allText(data())}\n${logs.join('\n')}`;
        expect(everything).toContain('The Show');
        expect(everything).toContain('udp://tracker.example:1337/announce');
        expect(everything).not.toContain(KEY);
        expect(everything).not.toContain('files.example');
        expect(everything).not.toContain('PASSKEY99');
        expect(JSON.stringify(engine.state())).not.toContain(KEY);
        // The private tracker is still used while it is known.
        expect(web.state.requests.some(({ headers }) => headers.authorization === `Bearer ${KEY}`)).toBe(true);
    });

    test('after a restart it asks for a fresh link, then carries on', async () => {
        const body = bytes(12 * MB);
        web.state.files['/v'] = { body, holdAt: 9 * MB };
        const first = await makeEngine();
        const { id } = await first.add(episode(1, { stream: direct('v') }));
        await until(() => first.find(id).received === 9 * MB, 'held');
        await first.stop();
        const second = await makeEngine();
        second.tick();
        expect(second.find(id)).toMatchObject({ status: 'needs-stream', reason: 'expired', tried: [] });
        web.state.files['/fresh'] = { body };
        await second.setSource(id, { stream: direct('fresh') });
        await until(() => second.find(id).status === 'done', 'done');
        expect(web.state.requests[web.state.requests.length - 1]).toMatchObject({ url: '/fresh', range: `bytes=${5 * MB}-` });
        expect(fs.readFileSync(second.filePath(second.find(id))).equals(body)).toBe(true);
    });

    test('an expired link is looked up again; a removed file is reported', async () => {
        web.state.files['/gone'] = { status: 403, body: bytes(10) };
        web.state.files['/removed'] = { redirect: '/failed_infringement_v2.mp4' };
        web.state.files['/failed_infringement_v2.mp4'] = { body: bytes(2 * MB), headers: { 'content-type': 'video/mp4' } };
        web.state.files['/page'] = { body: Buffer.from('<!DOCTYPE html>'.padEnd(5 * MB)) };
        web.state.files['/list'] = { body: bytes(5 * MB), headers: { 'content-type': 'application/vnd.apple.mpegurl' } };
        const engine = await makeEngine();
        const add = async (number, name, patch) => (await engine.add(episode(number, { stream: direct(name), ...patch }))).id;
        const ids = [
            await add(1, 'gone'), await add(2, 'removed'), await add(3, 'removed', { auto: true }),
            await add(4, 'removed', { batch: 'season' }), await add(5, 'page'), await add(6, 'list'),
        ];
        await until(() => engine.items.every((item) => ['needs-stream', 'error'].includes(item.status)), 'all settled');
        expect(ids.map((id) => [engine.find(id).status, engine.find(id).reason])).toEqual([
            ['needs-stream', 'expired'], ['error', 'removed'], ['needs-stream', 'removed'],
            ['needs-stream', 'removed'], ['error', 'not-video'], ['error', 'not-video'],
        ]);
        expect(fs.existsSync(videos()) ? allText(videos()) : '').not.toContain('DOCTYPE');
    });

    test('a file still being prepared is waited for', async () => {
        web.state.files['/v'] = { redirect: '/downloading_v2.mp4' };
        web.state.files['/downloading_v2.mp4'] = { body: bytes(2 * MB) };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).reason === 'preparing', 'preparing');
        web.state.files['/v'] = { body: bytes(5 * MB) };
        skew += 61000;
        engine.tick();
        await until(() => engine.find(id).status === 'done', 'done');
    });

    test('half an hour without data asks for another stream, unless there is no internet', async () => {
        web.state.create = () => ({ infoHash: HASH });
        let online = false;
        const engine = await makeEngine({ isOnline: async () => online });
        const { id } = await engine.add(episode(1, { stream: torrent, auto: true }));
        const again = async () => {
            await until(() => engine.find(id).status !== 'downloading', 'attempt over');
            skew += 31 * 60 * 1000;
            engine.tick();
            await until(() => engine.find(id).status !== 'downloading', 'attempt over');
        };
        await again();
        expect(engine.find(id)).toMatchObject({ status: 'queued', reason: 'offline' });
        online = true;
        await again();
        expect(engine.find(id)).toMatchObject({ status: 'needs-stream', reason: 'stalled' });
    });

    test('links to this PC or its network are refused, also after a redirect', async () => {
        const engine = await makeEngine();
        for (const address of ['http://127.0.0.1:11470/x', 'http://192.168.1.1/x', 'http://[::1]/x', 'http://[::ffff:10.0.0.1]/x', 'http://2130706433/x', 'file:///c:/x', 'http://169.254.169.254/x']) {
            await expect(engine.add(episode(1, { stream: { url: address } }))).rejects.toMatchObject({ code: 'bad-stream' });
        }
        web.state.files['/v'] = { redirect: `http://127.0.0.1:${web.port}/secret` };
        web.state.files['/secret'] = { body: bytes(5 * MB) };
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'error', 'refused');
        expect(engine.find(id).reason).toBe('not-public');
        expect(web.state.requests.map((request) => request.url)).toEqual(['/v']);
    });

    test('a name that leads to this PC is refused', async () => {
        await expect(net.openPublic('http://localhost:1/x')).rejects.toMatchObject({ code: 'not-public' });
    });

    test('playlists are refused', async () => {
        const engine = await makeEngine();
        await expect(engine.add(episode(1, { stream: { url: url('live.m3u8') } }))).rejects.toMatchObject({ code: 'playlist' });
    });
});

describe('space', () => {
    test('one that is over the limit waits, writes nothing, and starts once the limit is raised', async () => {
        const engine = await makeEngine();
        engine.settings.limitBytes = 4 * MB;
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'waiting', 'waiting');
        expect(engine.find(id)).toMatchObject({ reason: 'limit', missingBytes: MB });
        expect(fs.existsSync(videos())).toBe(false);
        // Looking again later does not bother the source.
        skew += 61000;
        engine.tick();
        await until(() => engine.find(id).status === 'waiting', 'waiting');
        expect(web.state.requests).toHaveLength(1);
        await engine.setSettings({ limitBytes: GB });
        await until(() => engine.find(id).status === 'done', 'done');
    });

    test('watched automatic downloads make room; nothing else does', async () => {
        const engine = await makeEngine();
        const names = { 1: { auto: true }, 2: { auto: true }, 3: {} };
        for (const number of [1, 2, 3]) {
            web.state.files[`/${number}`] = { body: bytes(5 * MB) };
            await engine.add(episode(number, { stream: direct(String(number)), ...names[number] }));
        }
        await until(() => engine.items.every((item) => item.status === 'done'), 'all done');
        await engine.setWatched(engine.items[1].id, true);
        await engine.setWatched(engine.items[2].id, true);
        const files = engine.items.map((item) => engine.filePath(item));
        engine.settings.limitBytes = 16 * MB;
        web.state.files['/4'] = { body: bytes(5 * MB) };
        const { id } = await engine.add(episode(4, { stream: direct('4') }));
        await until(() => engine.find(id).status === 'done', 'done');
        expect(files.map((file) => fs.existsSync(file))).toEqual([true, false, true]);
        web.state.files['/5'] = { body: bytes(5 * MB) };
        const fifth = await engine.add(episode(5, { stream: direct('5') }));
        await until(() => engine.find(fifth.id).status === 'waiting', 'waiting');
        expect(fs.existsSync(files[0]) && fs.existsSync(files[2])).toBe(true);
    });

    test('stops before the drive is nearly full', async () => {
        free = 20 * GB;
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'waiting', 'waiting');
        expect(engine.find(id).reason).toBe('floor');
    });

    test('an automatic episode bigger than allowed is swapped for another', async () => {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const engine = await makeEngine();
        engine.settings.autoMaxEpisodeBytes = 4 * MB;
        const { id } = await engine.add(episode(1, { stream: direct('v'), auto: true }));
        await until(() => engine.find(id).status === 'needs-stream', 'needs-stream');
        expect(engine.find(id).reason).toBe('too-big');
    });

});

describe('while something streams', () => {
    const removed = () => web.state.requests.filter(({ url }) => url.endsWith('/remove')).map(({ url }) => url.split('/')[1]);
    const held = (engine) => until(() => engine.jobs.size === 0 && engine.items.every(({ status }) => status === 'queued'), 'held');

    // A torrent download that is under way, and won't finish by itself.
    async function torrentRunning(count = 1) {
        const length = 6 * MB;
        const body = bytes(length);
        web.state.infoHash[HASH] = [0, 1].map((index) => ({ name: `show.e${index}.mp4`, length }));
        [0, 1].forEach((index) => { web.state.files[`/${HASH}/${index}`] = { body, holdAt: 5 * MB }; });
        const engine = await makeEngine();
        for (let index = 0; index < count; index++) await engine.add(episode(index + 1, { stream: { ...torrent, fileIdx: index } }));
        await until(() => engine.items[0].received > 0, 'started');
        return engine;
    }

    test.each([[true], [false]])('downloads wait, and carry on from there after (automatic: %s)', async (auto) => {
        const body = bytes(6 * MB);
        web.state.files['/v'] = { body, holdAt: 5 * MB };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v'), auto }));
        await engine.add(episode(2, { stream: direct('v'), auto }));
        await until(() => engine.items.every(({ received }) => received === 5 * MB), 'both under way');
        engine.setPlaying({ streaming: true, infoHash: null });
        await held(engine);
        expect(engine.find(id).reason).toBe('streaming');
        engine.tick();
        expect(engine.jobs.size).toBe(0);
        // The wait is not the source's fault.
        skew += 45 * 60 * 1000;
        engine.setPlaying({ streaming: true, infoHash: null });
        web.state.files['/v'] = { body, status: 500, ignoreRange: true };
        engine.setPlaying({ streaming: false });
        // The next episode may follow at once.
        engine.tick();
        expect(engine.jobs.size).toBe(0);
        skew += 10001;
        engine.tick();
        await until(() => engine.find(id).attempt === 1, 'failed once');
        expect(engine.find(id).status).toBe('queued');
        web.state.files['/v'] = { body };
        skew += 10000;
        engine.tick();
        await until(() => engine.items.every(({ status }) => status === 'done'), 'done');
        expect(web.state.requests[web.state.requests.length - 1].range).toBe(`bytes=${5 * MB}-`);
        expect(fs.readFileSync(engine.filePath(engine.find(id))).equals(body)).toBe(true);
    });

    test('they carry on when the player goes away without saying so, and beside a downloaded file', async () => {
        const body = bytes(6 * MB);
        web.state.files['/v'] = { body, holdAt: 5 * MB };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).received > 0, 'started');
        engine.setPlaying({ streaming: false, infoHash: null });
        expect(engine.jobs.size).toBe(1);
        engine.setPlaying({ streaming: true, infoHash: null });
        await held(engine);
        web.state.files['/v'] = { body };
        skew += 91000;
        engine.tick();
        await until(() => engine.find(id).status === 'done', 'done');
    });

    test('a torrent is dropped, once it is known not to be the one playing', async () => {
        const engine = await torrentRunning();
        engine.setPlaying({ streaming: true });
        await held(engine);
        await sleep(30);
        expect(removed()).toEqual([]);
        engine.setPlaying({ streaming: true, infoHash: 'b'.repeat(40) });
        await until(() => removed().length > 0, 'dropped');
        engine.setPlaying({ streaming: true, infoHash: 'b'.repeat(40) });
        await sleep(30);
        expect(removed()).toEqual([HASH]);
    });

    test('the torrent being watched is never dropped', async () => {
        const engine = await torrentRunning();
        engine.setPlaying({ streaming: true, infoHash: HASH.toUpperCase() });
        await held(engine);
        // Between two episodes, then the next one.
        engine.setPlaying({ streaming: false });
        engine.setPlaying({ streaming: true, infoHash: HASH });
        // Paused for long: downloads go on, and one is then paused by hand.
        engine.setPlaying({ streaming: false, infoHash: HASH });
        skew += 10001;
        engine.tick();
        await until(() => engine.jobs.size === 1, 'carried on');
        await engine.pause(engine.items[0].id);
        await sleep(30);
        expect(removed()).toEqual([]);
        // The player is closed.
        engine.setPlaying({ streaming: false });
        await until(() => removed().length > 0, 'dropped');
    });

    test('pausing one drops its torrent, unless another download reads it', async () => {
        const engine = await torrentRunning(2);
        await engine.pause(engine.items[0].id);
        await until(() => engine.items[1].received > 0, 'the next one');
        await sleep(30);
        expect(removed()).toEqual([]);
        await engine.pause(engine.items[1].id);
        await until(() => removed().length > 0, 'dropped');
        expect(removed()).toEqual([HASH]);
    });
});

describe('removing', () => {
    async function finished(patch) {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        web.state.files['/s'] = { body: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n') };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v'), ...patch }));
        await until(() => engine.find(id).status === 'done', 'done');
        await engine.saveSubtitles(id, [{ lang: 'eng', url: url('s') }]);
        return { engine, id, item: engine.find(id) };
    }

    test('takes the video and its subtitles, and nothing else in the folder', async () => {
        const { engine, id, item } = await finished();
        const folder = path.dirname(engine.filePath(item));
        expect(fs.readdirSync(folder)).toHaveLength(2);
        fs.writeFileSync(path.join(folder, 'my notes.txt'), 'x');
        await engine.remove(id);
        expect(fs.readdirSync(folder)).toEqual(['my notes.txt']);
        expect(engine.items).toHaveLength(0);
    });

    test('subtitles that can\'t be used are passed over for the next', async () => {
        const { engine, id, item } = await finished();
        web.state.files['/archive'] = { body: Buffer.from('PK\u0003\u0004') };
        await engine.saveSubtitles(id, [{ lang: 'fra', url: url('gone'), others: [url('archive'), url('s')] }]);
        expect(item.subtitles.map(({ lang }) => lang)).toEqual(['eng', 'fra']);
        expect(item.subtitlesChecked).toBe(true);
        await engine.saveSubtitles(id, [{ lang: 'deu', url: url('gone'), others: [url('archive')] }]);
        expect(item.subtitlesChecked).toBe(false);
    });

    test('an empty folder goes too, the downloads folder stays', async () => {
        const { engine, id, item } = await finished();
        await engine.remove(id);
        expect(fs.existsSync(path.dirname(engine.filePath(item)))).toBe(false);
        expect(fs.existsSync(videos())).toBe(true);
    });

    test('refuses the one that is playing', async () => {
        const { engine, id, item } = await finished();
        engine.setPlaying({ id });
        await expect(engine.remove(id)).rejects.toMatchObject({ code: 'playing' });
        expect(fs.existsSync(engine.filePath(item))).toBe(true);
    });

    test('refuses a path outside the downloads folder, or reached through a link out of it', async () => {
        const { engine, id, item } = await finished();
        const outside = path.join(dir, 'outside');
        fs.mkdirSync(outside);
        const precious = path.join(outside, 'precious.mkv');
        fs.writeFileSync(precious, 'x');
        await expect(engine.deleteFile(item, precious)).rejects.toMatchObject({ code: 'unsafe-delete' });
        item.file = path.join('..', 'outside', 'precious.mkv');
        await expect(engine.remove(id)).rejects.toMatchObject({ code: 'unsafe-delete' });
        fs.symlinkSync(outside, path.join(videos(), 'link'), 'junction');
        item.file = path.join('link', 'precious.mkv');
        await expect(engine.remove(id)).rejects.toMatchObject({ code: 'unsafe-delete' });
        expect(fs.existsSync(precious)).toBe(true);
    });

    test('"remove after watching" takes automatic ones only, once they stop playing', async () => {
        const { engine, id, item } = await finished({ auto: true });
        await engine.setSettings({ removeAfterWatching: true });
        engine.setPlaying({ id });
        await engine.setWatched(id, true);
        await engine.cleaning;
        expect(fs.existsSync(engine.filePath(item))).toBe(true);
        engine.setPlaying({});
        await until(() => engine.items.length === 0, 'removed');
        expect(fs.existsSync(engine.filePath(item))).toBe(false);
    });

    test('a file deleted by hand is noticed and can be downloaded again', async () => {
        const { engine, id, item } = await finished();
        fs.unlinkSync(engine.filePath(item));
        await engine.checkFiles();
        expect(engine.state().items[0]).toMatchObject({ status: 'done', missing: 'file', offline: false });
        await engine.resume(id);
        expect(item).toMatchObject({ status: 'needs-stream', reason: 'expired' });
        await engine.setSource(id, { stream: direct('v') });
        await until(() => engine.find(id).status === 'done', 'done');
        expect(engine.state().items[0].missing).toBeNull();
    });
});

describe('the index', () => {
    async function withOne() {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const engine = await makeEngine();
        const { id } = await engine.add(episode(1, { stream: direct('v') }));
        await until(() => engine.find(id).status === 'done' && engine.jobs.size === 0, 'done');
        await engine.stop();
        return { id, file: engine.filePath(engine.find(id)) };
    }

    test('a damaged one is replaced by its backup', async () => {
        const { id, file } = await withOne();
        fs.writeFileSync(path.join(data(), 'index.json'), '{"items":[{"id"');
        const engine = await makeEngine();
        expect(engine.recovered).toBe('backup');
        expect(engine.find(id).status).toBe('done');
        expect(fs.existsSync(file)).toBe(true);
    });

    test('with the backup damaged too, it starts empty and leaves the videos', async () => {
        const { file } = await withOne();
        fs.writeFileSync(path.join(data(), 'index.json'), '\0\0\0');
        fs.writeFileSync(path.join(data(), 'index.json.bak'), 'nope');
        const engine = await makeEngine();
        expect(engine.recovered).toBe('empty');
        expect(engine.items).toEqual([]);
        expect(fs.existsSync(file)).toBe(true);
        expect(fs.readdirSync(data()).some((name) => name.startsWith('index.json.damaged-'))).toBe(true);
    });

    test('entries that lead out of the folder are dropped', async () => {
        const { id } = await withOne();
        const index = JSON.parse(fs.readFileSync(path.join(data(), 'index.json'), 'utf8'));
        const [good] = index.items;
        const next = (patch, number) => ({ ...good, id: String(number).repeat(16), ...patch });
        index.items.push(next({ file: '..\\..\\x.mkv' }, 1), next({ root: 'C:\\Windows' }, 2), next({ file: 'x.exe' }, 3), next({ status: 'odd' }, 4), null, good);
        fs.writeFileSync(path.join(data(), 'index.json'), JSON.stringify(index));
        const engine = await makeEngine();
        expect(engine.items.map((item) => item.id)).toEqual([id]);
    });

    test('a new default folder is used after a restart, and old downloads stay', async () => {
        const { id, file } = await withOne();
        const engine = await makeEngine({ defaultFolder: path.join(dir, 'elsewhere') });
        expect(engine.folder).toBe(path.join(dir, 'elsewhere'));
        expect(engine.find(id).status).toBe('done');
        expect(engine.filePath(engine.find(id))).toBe(file);
    });

    test('a folder the person picked is kept, whatever the default', async () => {
        const engine = await makeEngine();
        await engine.setSettings({ folder: path.join(dir, 'mine') });
        await engine.stop();
        expect((await makeEngine({ defaultFolder: path.join(dir, 'elsewhere') })).folder).toBe(path.join(dir, 'mine'));
    });

    test('the default limit is set once and kept', async () => {
        free = 100 * GB;
        const engine = await makeEngine();
        expect(engine.settings.limitBytes).toBe(25 * GB);
        await engine.stop();
        free = 1000 * GB;
        expect((await makeEngine()).settings.limitBytes).toBe(25 * GB);
    });
});

describe('the local server', () => {
    const SECRET = 'top-secret';
    let api;
    let port;
    let engine;

    const call = (target, { method = 'GET', headers, body } = {}) => new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, path: target, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => {
                const buffer = Buffer.concat(chunks);
                let json = null;
                try { json = JSON.parse(buffer.toString()); } catch { /* not JSON */ }
                resolve({ status: response.statusCode, headers: response.headers, buffer, json });
            });
        });
        request.on('error', reject);
        request.end(body && JSON.stringify(body));
    });
    const asLauncher = (target, options = {}) => call(target, { ...options, headers: { 'x-neo-secret': SECRET } });
    const local = (address) => new URL(address).pathname;

    beforeEach(async () => {
        engine = await makeEngine();
        api = createServer({ engine, secret: SECRET, port: 0, openFolder: () => { /* no window in tests */ } });
        port = await api.listen();
    });
    afterEach(() => api.close());

    test('control needs the secret, whoever asks', async () => {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const body = { items: [episode(1, { stream: direct('v') })] };
        const attempts = [
            { method: 'POST', body },
            { method: 'POST', body, headers: { origin: 'https://jeromenicholas07.github.io' } },
            { method: 'POST', body, headers: { 'x-neo-secret': '' } },
            { method: 'POST', body, headers: { 'x-neo-secret': `${SECRET}x` } },
            { method: 'OPTIONS' },
        ];
        for (const attempt of attempts) expect((await call('/api/items', attempt)).status).toBe(403);
        expect((await call('/api/state')).status).toBe(403);
        expect((await call('/api/items/x', { method: 'DELETE' })).status).toBe(403);
        expect(engine.items).toHaveLength(0);
        const { json } = await asLauncher('/api/items', { method: 'POST', body });
        expect(json.results).toEqual([{ id: engine.items[0].id }]);
    });

    test('a site that points its own name here is refused', async () => {
        const headers = { host: `evil.example:${port}`, 'x-neo-secret': SECRET };
        expect((await call('/api/state', { headers })).status).toBe(403);
    });

    test('plays a finished file by its token, with ranges, and only to Neo pages', async () => {
        const body = bytes(5 * MB);
        web.state.files['/v'] = { body };
        web.state.files['/s'] = { body: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n') };
        await asLauncher('/api/items', { method: 'POST', body: { items: [episode(1, { stream: direct('v') })] } });
        await until(() => engine.items[0].status === 'done', 'done');
        const { json } = await asLauncher(`/api/items/${engine.items[0].id}/subtitles`, { method: 'POST', body: { subtitles: [{ lang: 'eng', url: url('s') }] } });
        const { play } = json.items[0];
        expect(play.behaviorHints.filename).toBe('The.Show.S01E01.mkv');
        const target = local(play.url);
        expect((await call(target)).buffer.equals(body)).toBe(true);
        const part = await call(target, { headers: { range: 'bytes=100-199' } });
        expect([part.status, part.headers['content-range']]).toEqual([206, `bytes 100-199/${body.length}`]);
        expect(part.buffer.equals(body.subarray(100, 200))).toBe(true);
        expect((await call(target, { headers: { range: `bytes=${body.length}-` } })).status).toBe(416);
        expect((await call(target, { method: 'HEAD' })).headers['content-length']).toBe(String(body.length));
        expect((await call(target, { headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBeUndefined();
        expect((await call(target, { headers: { origin: 'https://jeromenicholas07.github.io' } })).headers['access-control-allow-origin']).toBe('https://jeromenicholas07.github.io');
        expect((await call(local(play.subtitles[0].url))).buffer.toString()).toContain('Hi');
        expect((await call(`/file/${'0'.repeat(48)}/x.mkv`)).status).toBe(404);
        expect((await call('/file/..%2f..%2findex.json/x')).status).toBe(404);
    });

    test('details come back from the disk, with local pictures', async () => {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        web.state.files['/p.jpg'] = { body: Buffer.from('picture'), headers: { 'content-type': 'image/jpeg' } };
        web.state.files['/evil'] = { body: Buffer.from('<script>'), headers: { 'content-type': 'text/html' } };
        await asLauncher('/api/items', { method: 'POST', body: { items: [episode(1, { stream: direct('v') })] } });
        await until(() => engine.items[0].status === 'done', 'done');
        expect((await asLauncher('/api/state')).json.items[0].offline).toBe(false);
        const meta = {
            id: 'tt1', type: 'series', name: 'The Show', poster: url('p.jpg'), background: url('evil'),
            videos: [{ id: 'tt1:1:1', title: 'Part 1', season: 1, episode: 1, thumbnail: url('p.jpg'), streams: [{ url: `https://x/${KEY}` }] }, { id: 'tt1:1:2', season: 1, episode: 2 }],
        };
        expect((await asLauncher('/api/meta', { method: 'POST', body: { type: 'series', id: 'tt1', meta } })).status).toBe(200);
        await engine.imageWork;
        const { json: state } = await asLauncher('/api/state');
        expect(state.items[0].offline).toBe(true);
        const base = local(state.offlineUrl).replace('/manifest.json', '');
        expect((await call(`${base}/manifest.json`)).json.resources).toEqual(['meta', 'stream']);
        const saved = (await call(`${base}/meta/series/tt1.json`)).json.meta;
        expect(saved.videos.map((video) => video.id)).toEqual(['tt1:1:1', 'tt1:1:2']);
        expect(JSON.stringify(saved)).not.toContain(KEY);
        // Stremio copies the poster into the synced library: never a local one.
        expect(saved.poster).toBe(url('p.jpg'));
        expect((await call(local(saved.videos[0].thumbnail))).buffer.toString()).toBe('picture');
        expect((await call(local(state.items[0].poster))).buffer.toString()).toBe('picture');
        expect(state.items[0].videoHash).toMatch(/^[a-f0-9]{16}$/);
        // Not a picture, so it was not saved.
        expect(saved.background).toBe(url('evil'));
        expect((await call(`${base}/stream/series/${encodeURIComponent('tt1:1:1')}.json`)).json.streams).toHaveLength(1);
        expect((await call(`${base}/stream/series/${encodeURIComponent('tt1:1:2')}.json`)).json.streams).toEqual([]);
        expect((await call(`/offline/${'0'.repeat(48)}/meta/series/tt1.json`)).status).toBe(404);

        await asLauncher(`/api/items/${state.items[0].id}`, { method: 'DELETE' });
        expect(fs.readdirSync(path.join(data(), 'meta'))).toEqual([]);
        expect(fs.readdirSync(path.join(data(), 'images'))).toEqual([]);
    });

    test('one bad entry in a season does not stop the rest', async () => {
        web.state.files['/v'] = { body: bytes(5 * MB) };
        const { json } = await asLauncher('/api/items', { method: 'POST', body: { items: [episode(1, { stream: {} }), episode(2, { stream: direct('v') })] } });
        expect(json.results).toEqual([{ error: 'bad-stream' }, { id: expect.any(String) }]);
    });

    test('ranges', () => {
        expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 });
        expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
        expect(parseRange('bytes=5-100', 10)).toEqual({ start: 5, end: 9 });
        expect(parseRange('bytes=10-', 10)).toBeNull();
        expect(parseRange('bytes=6-5', 10)).toBeNull();
        expect(parseRange(undefined, 10)).toBeUndefined();
    });
});

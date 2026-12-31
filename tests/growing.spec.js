// A film that is watched while the AI still works on it: the file the player gets.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { GrowingFilm, element, number, elementsIn, blocksOf, readLayout, PART_BYTES, HEAD_MS, ID } = require('../downloads/growing');
const { createServer } = require('../downloads/server');
const { Engine } = require('../downloads/engine');
const { RemasterError } = require('../downloads/remaster');
const { GB } = require('../downloads/policy');
const { levelIn, madeOf, within, beginAt, noteAt, standsAt, soundOf } = require('../src/services/remaster/making');
const text = require('../src/services/remaster/text');

jest.setTimeout(10000);

// A film of five minutes, one frame a second: 10 frames to a part, 20 to a piece.
const ABOUT = { rate: 1, fps: '1', frames: 300, late: 0, seconds: 300, part: 10, width: 1920, height: 800, study: null };
const PIECE = 20;
const TRACK = { picture: 1, clean: 1, own: 2, lines: 3 };

const header = element(ID.header, element(0x4282, Buffer.from('matroska')));
const track = (id, type) => element(ID.track, element(ID.number, number(id)), element(ID.uid, number(1000 + id)), element(0x83, number(type)));
const block = (id, time, key, data) => element(ID.block, Buffer.concat([Buffer.from([0x80 | id, time >> 8, time & 0xff, key ? 0x80 : 0]), Buffer.from(data)]));
const cluster = (time, ...blocks) => element(ID.cluster, element(0xbf, Buffer.alloc(4)), element(ID.time, number(time)), ...blocks);
const file = (tracks, clusters) => Buffer.concat([header, element(ID.segment, element(ID.tracks, ...tracks), ...clusters)]);

// Every frame and every bit of sound says which one it is.
const piece = (index, frames = PIECE, first = index * PIECE) => file([track(TRACK.picture, 1)], [cluster(0, ...Array.from({ length: frames }, (_, i) => block(1, i * 1000, i % 10 === 0, `frame ${first + i}`)))]);
const beside = (seconds) => file([track(1, 2), track(2, 2), track(3, 17)], Array.from({ length: Math.ceil(seconds / 5) }, (_, i) => cluster(i * 5000,
    ...Array.from({ length: Math.min(5, seconds - i * 5) }, (__, j) => [block(TRACK.clean, j * 1000, true, `clean ${i * 5 + j}`), block(TRACK.own, j * 1000, true, `own ${i * 5 + j}`)]).flat(),
    ...(i === 3 ? [element(ID.group, element(ID.blockInGroup, Buffer.concat([Buffer.from([0x83, 0, 100, 0]), Buffer.from('a line')])), element(0x9b, number(2000)))] : []))));

let dir;
let clock;
const open = [];
const put = (work, frames, whole = false) => fs.writeFileSync(path.join(work, 'pieces.json'), JSON.stringify({ frames, whole }));
const pieces = (count) => Array(count).fill(PIECE);
function layOut(work, count, whole) {
    fs.mkdirSync(work, { recursive: true });
    for (let i = 0; i < 15; i++) fs.writeFileSync(path.join(work, `${String(i).padStart(5, '0')}.mkv`), piece(i));
    fs.writeFileSync(path.join(work, 'beside.mkv'), beside(300));
    put(work, pieces(count), whole);
}
async function makeFilm(count, whole = false, options = {}) {
    const work = path.join(dir, 'work');
    layOut(work, count, whole);
    const film = new GrowingFilm(work, { ...ABOUT, ...options }, { beside: true, beatMs: 15, now: () => clock });
    await film.look();
    return film;
}
// What a player reads from `from` on, until `enough` says so: it jumps over what is empty.
async function read(film, from, enough) {
    const server = http.createServer((request, response) => {
        const start = Number(/bytes=(\d+)-/.exec(request.headers.range)[1]);
        response.writeHead(206, { 'content-length': film.size - start });
        response.flushHeaders();
        film.send(response, start, film.size - 1).catch(() => { /* seen by the reader */ });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    open.push(server);
    const found = [];
    let at = from;
    while (at < film.size) {
        const next = await new Promise((resolve, reject) => {
            const request = http.get({ port: server.address().port, host: '127.0.0.1', headers: { range: `bytes=${at}-` }, agent: false }, (response) => {
                let bytes = Buffer.alloc(0);
                let done = 0;
                response.on('data', (chunk) => {
                    bytes = Buffer.concat([bytes.subarray(done), chunk]);
                    at += done;
                    done = 0;
                    for (const { id, from: begin, to } of elementsIn(bytes, 0, Infinity)) {
                        if (id === ID.empty && to > bytes.length) {
                            request.destroy();
                            return resolve(at + to);
                        }
                        if (to > bytes.length) return undefined;
                        if (id === ID.cluster) for (const { at: time, clock, end } of blocksOf(bytes, begin, to)) found.push({ time, track: bytes[clock - 1] & 0x7f, said: bytes.subarray(clock + 3, end).toString('latin1') });
                        done = to;
                        if (enough && enough(found)) {
                            request.destroy();
                            return resolve(Infinity);
                        }
                    }
                    return undefined;
                });
                response.on('end', () => resolve(at + done));
                response.on('error', () => resolve(Infinity));
            });
            request.on('error', reject);
        });
        at = next;
    }
    return found;
}
const PICTURE = 126;
async function soon(check) {
    for (let i = 0; i < 400; i++) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('never happened');
}
const said = (found, id) => found.filter(({ track: own }) => own === id).map((entry) => entry.said);
const count = (from, to, what) => Array.from({ length: to - from }, (_, i) => `${what} ${from + i}`);
const isBeat = ({ track: own, said: data }) => data === (own === PICTURE ? '\0\0\0\x03F\x01P' : '\xe0');
// Where the index says a part begins.
function placeOf(film, part) {
    const { head } = film.layout;
    const segment = [...elementsIn(head, 0, Infinity)].find(({ id }) => id === ID.segment);
    const cues = [...elementsIn(head, segment.from, head.length)].find(({ id }) => id === ID.cues);
    const cue = [...elementsIn(head, cues.from, cues.to)][part];
    const [time, place] = [...elementsIn(head, cue.from, cue.to)];
    const position = [...elementsIn(head, place.from, place.to)].find(({ id }) => id === ID.cuePosition);
    return { time: Number(head.readBigUInt64BE(time.from)), at: segment.from + Number(head.readBigUInt64BE(position.from)) };
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-growing-'));
    clock = 1000000;
});
afterEach(async () => {
    await Promise.all(open.splice(0).map((server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })));
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a film in the making', () => {
    test('is one file with everything in it, each at its own time', async () => {
        const film = await makeFilm(15, true);
        const found = await read(film, film.layout.head.length);
        expect(said(found, PICTURE)).toEqual(count(0, 300, 'frame'));
        expect(said(found, TRACK.clean)).toEqual(count(0, 300, 'clean'));
        expect(said(found, TRACK.own)).toEqual(count(0, 300, 'own'));
        const lines = found.filter(({ track: own }) => own === TRACK.lines);
        expect(lines).toEqual([{ time: 15100, track: 3, said: expect.stringMatching(/^a line/) }]);
        for (const { time, said: words } of found) if (!words.startsWith('a line')) expect(time).toBe(Number(words.split(' ')[1]) * 1000);
        expect(found.map(({ time }) => time)).toEqual(found.map(({ time }) => time).sort((a, b) => a - b));
    });

    test('its beginning says how long it is and where every part will be, before any of them is made', async () => {
        const film = await makeFilm(1);
        fs.writeFileSync(path.join(dir, 'head.mkv'), film.layout.head);
        const { tracks } = await readLayout(path.join(dir, 'head.mkv'));
        expect(tracks).toHaveLength(4);
        expect(film.size).toBe(film.layout.head.length + 30 * PART_BYTES);
        for (const part of [0, 1, 17, 29]) expect(placeOf(film, part)).toEqual({ time: part * 10000, at: film.layout.head.length + part * PART_BYTES });
        const { at } = placeOf(film, 1);
        expect((await read(film, at, (found) => said(found, PICTURE).length === 10)).slice(0, 2).map(({ said: words }) => words)).toEqual(['frame 10', 'clean 10']);
    });

    test('can be started once its first three minutes are there', async () => {
        const film = await makeFilm(8);
        expect(film.until).toBe(160000);
        expect(film.canStart).toBe(false);
        put(film.work, pieces(9));
        await film.look();
        expect(film.until).toBe(HEAD_MS);
        expect(film.canStart).toBe(true);
    });

    test('pieces of any length do: one is short where the AI was stopped', async () => {
        const film = await makeFilm(2);
        fs.writeFileSync(path.join(film.work, '00002.mkv'), piece(2, 7, 40));
        fs.writeFileSync(path.join(film.work, '00003.mkv'), piece(3, 253, 47));
        put(film.work, [20, 20, 7]);
        await film.look();
        expect(film.until).toBe(40000);
        put(film.work, [20, 20, 7, 253], true);
        await film.look();
        expect(said(await read(film, film.layout.head.length), PICTURE)).toEqual(count(0, 300, 'frame'));
    });

    test('a picture that begins later than the sound does so here, too', async () => {
        const film = await makeFilm(15, true, { late: 0.4 });
        const found = await read(film, film.layout.head.length);
        expect(found.find(({ said: words }) => words === 'frame 25').time).toBe(25400);
        expect(found.find(({ said: words }) => words === 'clean 25').time).toBe(25000);
        expect(said(found, TRACK.clean)).toEqual(count(0, 300, 'clean'));
    });

    test('shorter or longer than was thought, it still plays to its end', async () => {
        const shorter = await makeFilm(13, true);
        expect(said(await read(shorter, shorter.layout.head.length), PICTURE)).toEqual(count(0, 260, 'frame'));
        const longer = await makeFilm(15, true, { frames: 280, seconds: 280 });
        expect(said(await read(longer, longer.layout.head.length), PICTURE)).toEqual(count(0, 300, 'frame'));
    });

    test('its end is known at once: some look at it before they play a film', async () => {
        const film = await makeFilm(1);
        expect(await read(film, film.size - 2)).toEqual([]);
        expect(film.wait).toBe(null);
    });

    test('while the player has enough in hand it gets every part as soon as it is made', async () => {
        const film = await makeFilm(3);
        const reading = read(film, film.layout.head.length, (found) => found.some(({ said: words }) => words === 'frame 99'));
        await soon(() => film.wait !== null);
        clock += 30000;
        expect(film.wait).toEqual({ at: 60000, for: 70000 });
        put(film.work, pieces(4));
        await film.look();
        await soon(() => film.wait !== null && film.wait.at === 80000);
        put(film.work, pieces(5));
        await film.look();
        expect(said((await reading).filter((entry) => !isBeat(entry)), PICTURE)).toEqual(count(0, 100, 'frame'));
    });

    test('run dry it waits, with signs of life, and goes on once there is a minute more', async () => {
        const film = await makeFilm(3);
        let ended = false;
        const reading = read(film, film.layout.head.length, (found) => found.some(({ said: words }) => words === 'frame 119')).then((found) => { ended = true; return found; });
        await soon(() => film.wait !== null);
        clock += 53000;
        await soon(() => film.wait.for === 120000);
        expect(film.wait).toEqual({ at: 60000, for: 120000 });
        put(film.work, pieces(5));
        await film.look();
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(ended).toBe(false);
        put(film.work, pieces(6));
        await film.look();
        const found = await reading;
        expect(film.position).toEqual({ from: 60000, since: clock });
        expect(found.filter(isBeat).length).toBeGreaterThan(3);
        expect(new Set(found.filter(isBeat).map(({ time }) => time))).toEqual(new Set([60000]));
        // Another version may be on screen, and only one of the sounds taken from this one.
        expect(new Set(found.filter(isBeat).map(({ track: own }) => own))).toEqual(new Set([PICTURE, TRACK.clean, TRACK.own]));
        // Not one frame is lost or comes twice, whatever came in between.
        const rest = found.filter((entry) => !isBeat(entry));
        expect(said(rest, PICTURE)).toEqual(count(0, 120, 'frame'));
        expect(said(rest, TRACK.clean)).toEqual(count(0, 120, 'clean'));
    });

    test('jumped to, the signs of life lie after the place: the player leaves out what is before it', async () => {
        const film = await makeFilm(3);
        const found = await read(film, placeOf(film, 20).at, (all) => all.length > 2);
        expect(found.every((entry) => isBeat(entry) && entry.time === 220000)).toBe(true);
    });

    test('taken away while someone reads, it ends instead of waiting for ever', async () => {
        const film = await makeFilm(3);
        const reading = read(film, placeOf(film, 10).at).catch(() => 'broken off');
        await soon(() => film.wait !== null);
        film.closed = true;
        await reading;
        expect(film.readers).toBe(0);
    });
});

describe('watching it through the engine', () => {
    const id = '0123456789abcdef';
    const secret = 's'.repeat(40);
    let engine;
    let base;
    let ai;

    const fromNowhere = (args) => args.some((arg, i) => /^-map(_metadata|_chapters)?$/.test(args[i - 1]) && parseInt(arg, 10) >= args.filter((other) => other === '-i').length);

    // The AI hands over a piece whenever the test says so.
    async function start({ sound = false, breaks = false } = {}) {
        ai = null;
        const films = path.join(dir, 'films');
        const data = path.join(dir, 'data');
        const tools = path.join(dir, 'ai');
        [films, data, path.join(tools, 'python'), path.join(tools, 'models')].forEach((folder) => fs.mkdirSync(folder, { recursive: true }));
        fs.writeFileSync(path.join(films, 'Film.mkv'), 'the original');
        fs.writeFileSync(path.join(tools, 'python', 'python.exe'), '');
        fs.writeFileSync(path.join(tools, 'installed.json'), '{"version":"t"}');
        fs.writeFileSync(path.join(tools, 'models', 'wan.safetensors'), 'abc');
        fs.writeFileSync(path.join(tools, 'speeds.json'), JSON.stringify({ card: 'NVIDIA GeForce RTX 5070 Ti', made: 2, levels: { standard: 2 * 800 / 1080 } }));
        const item = {
            id, token: 'a'.repeat(48), kind: 'torrent', type: 'movie', metaId: 'tt1', videoId: 'tt1', name: 'Film', season: null, episode: null, year: '2012', auto: false, order: 1, status: 'done', size: 12, received: 12,
            addedAt: 1, doneAt: 2, root: films, file: 'Film.mkv', sourceName: 'Film.mkv', addon: { id: 'x', name: 'x' }, tried: [], subtitles: [], stream: { name: 'x', filename: 'Film.mkv', infoHash: 'b'.repeat(40), fileIdx: 0, sources: [] },
        };
        if (!fs.existsSync(path.join(data, 'index.json'))) fs.writeFileSync(path.join(data, 'index.json'), JSON.stringify({ version: 1, settings: {}, roots: [films], libraryToken: 'c'.repeat(48), nextOrder: 9, items: [item] }));
        engine = new Engine({
            dataDir: data, defaultFolder: films, serverUrl: 'http://127.0.0.1:1', freeSpace: async () => 1000 * GB,
            remaster: {
                dir: tools, tools: 'x', manifest: { version: 't', files: [{ kind: 'model', for: 'relay', name: 'wan.safetensors', size: 3 }] }, card: async () => ({ name: 'NVIDIA GeForce RTX 5070 Ti', memory: 16, driver: '621.47' }),
                study: async () => { const { part, ...film } = ABOUT; return film; }, probe: async () => ({ width: 1920 }), // eslint-disable-line no-unused-vars
                // Like ffmpeg, it fails when something is to come from an input that isn't there.
                runToEnd: async (program, args) => { const target = args[args.length - 1]; if (breaks && target.endsWith('beside.mkv')) throw new RemasterError('join'); if (fromNowhere(args)) throw new RemasterError('join'); fs.writeFileSync(target, target.endsWith('beside.mkv') ? beside(300) : 'the finished film'); },
            },
        });
        engine.remaster.streamsOf = async () => [{ codec_type: 'audio', codec_name: 'aac' }];
        engine.remaster.guard = (jobFile, { controller }, onLine) => new Promise((resolve, reject) => {
            const { work, task } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
            ai = { work, task, say: onLine, finish: () => resolve({ fps: null }) };
            ai.make = (n, whole) => {
                for (let i = 0; i < n; i++) fs.writeFileSync(path.join(work, `${String(i).padStart(5, '0')}.mkv`), piece(i));
                put(work, pieces(n), whole);
                onLine({ at: n * PIECE, kept: n * PIECE, of: 300, fps: 2 });
            };
            controller.signal.addEventListener('abort', () => reject(new RemasterError('stopped')));
        });
        const server = createServer({ engine, secret, port: 0 });
        base = `http://127.0.0.1:${await server.listen()}`;
        open.push(server.server);
        await engine.start({ timer: false });
        if (!engine.find(id).remasters.length) await engine.remaster.request(engine.find(id), 'standard', sound);
    }
    const api = async (method, name, body) => {
        const response = await fetch(`${base}/api/${name}`, { method, headers: { 'x-neo-secret': secret }, body: body && JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const level = async () => (await api('GET', 'state')).body.items[0].remasters[0];
    const until = async (check) => { for (let i = 0; i < 600; i++) { const found = await check(); if (found) return found; await new Promise((resolve) => setTimeout(resolve, 5)); } throw new Error('never happened'); };
    // Opens it as the player does, and stays there.
    const watch = async (url) => {
        const controller = new AbortController();
        const response = await fetch(url, { signal: controller.signal, headers: { range: 'bytes=0-' } });
        return { response, close: () => controller.abort() };
    };
    afterEach(async () => { await engine.stop(); });

    test('says how long until it can be played, and gives the address once it can', async () => {
        await start();
        await until(() => ai && ai.task === undefined);
        ai.say({ started: true });
        // 180 of its 300 frames, and what a piece is longer, at 2 a second.
        expect((await level()).early).toMatchObject({ open: false, wait: 240, until: 0 });
        ai.make(4);
        const early = await until(async () => { const { early: now } = await level(); return now.until === 80000 && now; });
        expect(early).toMatchObject({ open: false, wait: 200 });
        expect((await level()).play).toBe(null);
        ai.make(9);
        const { play } = await until(async () => { const now = await level(); return now.early.open && now; });
        expect(play.url).toBe(`${base}/file/${'a'.repeat(48)}/making/standard/Film%20%5BEnhanced%20Standard%5D.mkv`);
        // What Play means by itself stays the film that is all there.
        const [item] = (await api('GET', 'state')).body.items;
        expect(item.play.name).toBe('Downloaded');
        const { response, close } = await watch(play.url);
        expect(response.status).toBe(206);
        expect(Number(response.headers.get('content-length'))).toBeGreaterThan(30 * PART_BYTES);
        close();
    });

    test('counts the cleaning of the sound, which comes first', async () => {
        await start({ sound: true });
        await until(() => ai && ai.task === 'sound');
        // Also before it has begun.
        expect((await level()).early.wait).toBe(240 + 40 + 25 + 40);
        ai.say({ sound: 1 });
        const { wait } = (await level()).early;
        expect(wait).toBeGreaterThanOrEqual(300);
        expect(wait).toBeLessThanOrEqual(305);
    });

    test('its sound can be read alone, all of it, whatever is made of the picture', async () => {
        await start();
        await until(() => ai && ai.task === undefined);
        ai.make(2);
        const response = await until(async () => { const answer = await fetch(`${base}/file/${'a'.repeat(48)}/making/standard/listen.mkv`); return answer.ok && answer; });
        expect(Buffer.from(await response.arrayBuffer()).equals(beside(300))).toBe(true);
    });

    test('while it is watched it isn’t deleted, and its address leads to the whole film afterwards', async () => {
        await start();
        await until(() => ai && ai.task === undefined);
        ai.make(10);
        const { play } = await until(async () => { const now = await level(); return now.early.open && now; });
        const { close } = await watch(play.url);
        await until(() => engine.remaster.filmOf(engine.find(id).remasters[0]).readers > 0);
        expect(await api('POST', `items/${id}/remaster-remove`, { level: 'standard' })).toMatchObject({ status: 409, body: { error: 'playing' } });
        expect(await api('POST', `items/${id}/remaster`, { level: 'standard', sound: true })).toMatchObject({ status: 409 });
        expect(await api('POST', 'remaster/setup-remove', {})).toMatchObject({ status: 409 });
        ai.make(15, true);
        ai.finish();
        const done = await until(async () => { const now = await level(); return now.status === 'done' && now; });
        expect(done.early).toBe(null);
        expect(done.play.url).toContain('/remastered/');
        // Still read from the pieces: the player goes on where it is.
        expect(fs.existsSync(path.join(ai.work, '00003.mkv'))).toBe(true);
        close();
        await until(() => engine.remaster.filmOf(engine.find(id).remasters[0]).readers === 0);
        engine.remaster.tick();
        expect(fs.existsSync(path.join(ai.work, '00003.mkv'))).toBe(true);
        engine.remaster.filmOf(engine.find(id).remasters[0]).usedAt -= 60000;
        engine.remaster.tick();
        await until(() => !fs.existsSync(ai.work));
        expect(await (await fetch(play.url)).text()).toBe('the finished film');
    });

    test('after a restart of Neo what was made before can be played at once', async () => {
        await start();
        await until(() => ai && ai.task === undefined);
        ai.make(10);
        await until(async () => (await level()).early.open);
        await engine.remaster.pause(engine.find(id), 'standard');
        await engine.stop();
        await start();
        expect(await level()).toMatchObject({ status: 'paused', early: { open: true, until: 200000 } });
    });

    test('when its sound can’t be laid out for it, it is only made, and nothing is promised', async () => {
        await start({ breaks: true });
        await until(() => ai && ai.task === undefined);
        await until(async () => (await level()).early === null);
        ai.make(15, true);
        ai.finish();
        expect((await until(async () => { const now = await level(); return now.status === 'done' && now; })).play.url).toContain('/remastered/');
    });

    test('one that an older Neo began can only be watched once it is finished', async () => {
        await start();
        await until(() => ai && ai.task === undefined);
        await engine.remaster.pause(engine.find(id), 'standard');
        await engine.stop();
        const job = path.join(ai.work, 'job.json');
        const { part, ...older } = JSON.parse(fs.readFileSync(job)); // eslint-disable-line no-unused-vars
        fs.writeFileSync(job, JSON.stringify(older));
        await start();
        expect((await level()).early).toBe(null);
    });
});

describe('in the player', () => {
    const url = 'http://127.0.0.1:12472/file/abc/making/standard/Film%20%5BEnhanced%20Standard%5D.mkv';
    const making = (patch) => ({ until: 200000, waitsAt: null, note: null, ...patch });
    const itemWith = (patch) => ({ status: 'done', remasters: [{ level: 'standard', status: 'working', reason: null, percent: 40, early: { open: true, wait: 0, until: 200000, waitsAt: null, next: null }, ...patch }] });

    test('it is known by its address', () => {
        expect(levelIn({ url })).toBe('standard');
        for (const other of [null, {}, { url: 'https://example.com/making/standard/x.mkv' }, { url: url.replace('making', 'remastered') }]) expect(levelIn(other)).toBe(null);
        expect(soundOf({ url, name: 'x' })).toEqual({ url: 'http://127.0.0.1:12472/file/abc/making/standard/listen.mkv', name: 'x' });
    });

    test('a jump goes no further than the film is made', () => {
        expect(within(making(), 100000, 50000)).toBe(100000);
        expect(within(making(), 900000, 50000)).toBe(195000);
        // At the very end it doesn't go back either.
        expect(within(making(), 210000, 199500)).toBe(199500);
        expect(within(making({ until: null }), 900000, 50000)).toBe(900000);
    });

    test('one watched further than that begins at the beginning', () => {
        expect(beginAt(making(), 150000)).toBe(150000);
        expect(beginAt(making(), 4200000)).toBe(0);
        expect(beginAt(making({ until: null }), 4200000)).toBe(4200000);
    });

    test('it says why it stands still, but only there', () => {
        const engine = { setup: {} };
        const waits = madeOf(itemWith({ early: { open: true, wait: 0, until: 210000, waitsAt: 200000, next: 130 } }), engine, 'standard');
        expect(noteAt(waits, 199800)).toBe('The next part is still being enhanced. It goes on in about 2 min.');
        expect(noteAt(waits, 90000)).toBe(null);
        expect([199950, 200000].map((time) => standsAt(waits, time))).toEqual([true, true]);
        // Elsewhere it plays: also past it, before the engine's next word.
        expect([90000, 199800, 200200, null].map((time) => standsAt(waits, time))).toEqual([false, false, false, false]);
        expect(standsAt(making({}), 200000)).toBe(false);
        expect(noteAt(madeOf(itemWith({}), engine, 'standard'), 199800)).toBe(null);
        const held = (patch) => noteAt(madeOf(itemWith({ ...patch, early: { open: true, wait: 0, until: 200000, waitsAt: 200000, next: null } }), engine, 'standard'), 199800);
        expect(held({ status: 'paused' })).toContain('Resume it');
        expect(held({ status: 'waiting', reason: 'busy' })).toBe('Paused while something runs full screen (40%). The film goes on after that.');
        expect(held({ status: 'error', reason: 'x' })).toBe('It stopped with an error. Try again, or choose another level.');
        expect(madeOf(itemWith({ status: 'done', early: null }), engine, 'standard')).toEqual({ until: null, waitsAt: null, note: null });
    });

    test('its line says when it can be played, then how much is ready', () => {
        const at = (early, patch) => ({ level: 'standard', status: 'working', secondsLeft: 7200, early, ...patch });
        expect(text.asideText(at({ open: false, wait: 250, until: 0 }))).toBe('Play in about 4 min');
        expect(text.playText(at({ open: false, wait: 250, until: 0 }))).toBe('Can be played in about 4 min');
        expect(text.playText(at({ open: false, wait: null, until: 0 }))).toBe('Can be played once its first minutes are ready');
        expect(text.asideText(at({ open: true, wait: 0, until: 1500000 }))).toBe('2 h 0 min left');
        expect(text.playText(at({ open: true, wait: 0, until: 1500000 }))).toContain('first 25 minutes');
        // From an engine that doesn't know this yet.
        expect(text.asideText(at(undefined))).toBe('2 h 0 min left');
        expect(text.playText(at(undefined))).toBe('Play it enhanced, Standard');
    });
});

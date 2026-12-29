const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { Engine } = require('../downloads/engine');
const { createServer } = require('../downloads/server');
const { readRemaster, readCard, unfitReason } = require('../downloads/remaster');
const { AiSetup } = require('../downloads/aiSetup');
const { rateOf, sizeFor, cropOf } = require('../downloads/study');
const { usedBytes, GB } = require('../downloads/policy');
const text = require('../src/services/remaster/text');

jest.setTimeout(30000);

const CARD = { name: 'NVIDIA GeForce RTX 5070 Ti', memory: 16, driver: '621.47' };
const MANIFEST = { version: 'test', files: [{ kind: 'model', for: 'relay', name: 'wan.safetensors', size: 3 }, { kind: 'model', for: 'detail', name: 'detail.safetensors', size: 3 }] };
const ABOUT = { seconds: 100, rate: 24, fps: '24', frames: 2400, late: 0, width: 1920, height: 800, study: null };
const ID = '0123456789abcdef';

async function until(check, what) {
    for (let i = 0; i < 800; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`never happened: ${what}`);
}

let dir;
let engines;
let skew;
const films = () => path.join(dir, 'films');
const film = () => path.join(films(), 'Film (2012)', 'Film (2012).mp4');
const made = () => path.join(films(), 'Film (2012)', 'Film (2012) [Remastered].mkv');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function item(patch) {
    return {
        id: ID, token: 'a'.repeat(48), kind: 'torrent', type: 'movie', metaId: 'tt1', videoId: 'tt1', name: 'Film', season: null, episode: null, year: '2012',
        auto: true, order: 1, status: 'done', size: 1000, received: 1000, addedAt: 1, doneAt: 2, root: films(), file: path.join('Film (2012)', 'Film (2012).mp4'),
        sourceName: 'Film.2012.CAM.mp4', addon: { id: 'x', name: 'x' }, tried: [], subtitles: [],
        stream: { name: 'x', filename: 'Film.2012.CAM.mp4', infoHash: 'b'.repeat(40), fileIdx: 0, sources: [] }, ...patch,
    };
}

// The engine with one film on the disk. `guard` stands in for the AI: it gets
// the job, a function for what the worker says, and how to be told to stop.
async function makeEngine({ items = [item()], guard, installed = ['relay', 'detail'], joined = [], read = [], remaster = {}, card = CARD } = {}) {
    fs.mkdirSync(path.dirname(film()), { recursive: true });
    if (!fs.existsSync(film())) fs.writeFileSync(film(), Buffer.alloc(1000, 1));
    const data = path.join(dir, 'data');
    fs.mkdirSync(data, { recursive: true });
    if (items) fs.writeFileSync(path.join(data, 'index.json'), JSON.stringify({ version: 1, settings: {}, roots: [films()], libraryToken: 'c'.repeat(48), nextOrder: 9, items }));
    const ai = path.join(dir, 'ai');
    if (installed) {
        fs.mkdirSync(path.join(ai, 'python'), { recursive: true });
        fs.writeFileSync(path.join(ai, 'python', 'python.exe'), '');
        fs.writeFileSync(path.join(ai, 'installed.json'), JSON.stringify({ version: 'test' }));
        fs.mkdirSync(path.join(ai, 'models'), { recursive: true });
        MANIFEST.files.filter((file) => installed.includes(file.for)).forEach(({ name }) => fs.writeFileSync(path.join(ai, 'models', name), 'abc'));
    }
    const engine = new Engine({
        dataDir: data, defaultFolder: films(), serverUrl: 'http://127.0.0.1:1', freeSpace: async () => 1000 * GB, now: () => Date.now() + skew,
        remaster: {
            dir: ai, tools: 'tools', manifest: MANIFEST, card: async () => card, study: async () => ABOUT, probe: async () => ({ width: 1920, seconds: 100 }),
            runToEnd: async (program, args) => {
                const target = args[args.length - 1];
                if (target.endsWith('.part')) joined.push(args);
                else read.push(args);
                fs.writeFileSync(target, Buffer.alloc(500, 2));
            },
            ...remaster,
        },
    });
    engine.remaster.streamsOf = async () => [{ codec_type: 'subtitle', codec_name: 'mov_text' }];
    if (guard) engine.remaster.guard = guard;
    engines.push(engine);
    await engine.start({ timer: false });
    return engine;
}

// An AI that does what it is asked, in pieces of 1200 frames.
const finishes = async (jobFile, job, onLine) => {
    const { work, frames, task } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    onLine({ started: true });
    if (task === 'sound') {
        onLine({ sound: 40 });
        fs.writeFileSync(path.join(work, 'sound.mka'), 'x');
        return { fps: null };
    }
    onLine({ at: 1200, of: frames, fps: 20 });
    fs.writeFileSync(path.join(work, 'pieces.json'), JSON.stringify({ frames: [1200, 1200], whole: true }));
    return { fps: 20 };
};
const fails = (code, extra) => async () => { throw Object.assign(new (require('../downloads/remaster').RemasterError)(code), extra); };
const untilStopped = (seen) => (jobFile, { controller }, onLine) => new Promise((resolve, reject) => {
    seen.push(jobFile);
    onLine({ started: true });
    onLine({ at: 600, of: 2400, fps: 15 });
    const stop = () => reject(new (require('../downloads/remaster').RemasterError)('stopped'));
    controller.signal.addEventListener('abort', stop);
    if (controller.signal.aborted) stop();
});
const now = (engine) => engine.state().items[0].remaster;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-remaster-'));
    engines = [];
    skew = 0;
});
afterEach(async () => {
    await Promise.all(engines.map((engine) => engine.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a remaster', () => {
    test('is made next to the film, with its own sound and subtitles, and is what plays from then on', async () => {
        const joined = [];
        const read = [];
        const engine = await makeEngine({ guard: finishes, joined, read });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).status === 'done', 'done');
        expect(fs.existsSync(made())).toBe(true);
        expect(fs.existsSync(film())).toBe(true);
        const [args] = joined;
        expect(args.join(' ')).toContain('-i subtitles.mks -map 0:v:0 -map 1:a? -map 2:s:0 -map 1:t?');
        // Subtitles as an MP4 keeps them don't go into an MKV as they are.
        expect(read[0].join(' ')).toContain('-map 0:s -c copy -c:s srt');
        expect(usedBytes(engine.items)).toBe(1500);
        // Its working folder is gone.
        await until(() => fs.readdirSync(path.join(dir, 'ai', 'work')).length === 0, 'tidied up');

        const server = createServer({ engine, secret: 's', port: 0 });
        const port = await server.listen();
        const answer = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-neo-secret': 's' } }).then((response) => response.json());
        const { play, playOriginal } = answer.items[0];
        expect(play.behaviorHints.bingeGroup).toBe('neo-remastered');
        expect(text.isRemasteredStream(play)).toBe(true);
        expect(text.isRemasteredStream(playOriginal)).toBe(false);
        // Skip Intro and subtitles know both by the file it came from.
        expect(play.behaviorHints.filename).toBe('Film.2012.CAM.mp4');
        expect((await fetch(play.url).then((response) => response.arrayBuffer())).byteLength).toBe(500);
        expect((await fetch(playOriginal.url).then((response) => response.arrayBuffer())).byteLength).toBe(1000);
        await server.close();
    });

    test('each piece is joined at its exact length, so picture and sound stay together', async () => {
        let list = '';
        const engine = await makeEngine({
            guard: finishes,
            remaster: {
                study: async () => ({ ...ABOUT, rate: 24000 / 1001, late: 0.08 }),
                runToEnd: async (program, args, { cwd }) => {
                    list = `${args.slice(0, 7).join(' ')}\n${fs.readFileSync(path.join(cwd, 'list.txt'), 'utf8')}`;
                    fs.writeFileSync(args[args.length - 1], 'x');
                },
            },
        });
        await engine.remaster.request(engine.find(ID), 'quick');
        await until(() => now(engine).status === 'done', 'done');
        expect(list).toContain('-itsoffset 0.080000');
        expect(list).toContain('file \'00000.mkv\'\nduration 50.050000\nfile \'00001.mkv\'\nduration 50.050000');
    });

    // Read together with the film, a track with long gaps made ffmpeg read
    // ahead, and all of the film's own sound ended up at the file's beginning.
    test('each track of subtitles is read by itself, so that sound and picture lie side by side', async () => {
        const joined = [];
        const read = [];
        const engine = await makeEngine({ guard: finishes, joined, read });
        const track = { codec_type: 'subtitle', codec_name: 'subrip' };
        engine.remaster.streamsOf = async () => [{ codec_type: 'audio', codec_name: 'aac' }, track, track, track];
        await engine.remaster.request(engine.find(ID), 'best', true);
        await until(() => now(engine).status === 'done', 'done');
        expect(read).toHaveLength(1);
        expect(read[0].join(' ')).not.toContain('srt');
        const line = joined[0].join(' ');
        expect(line).toContain('-i sound.mka -i subtitles.mks -i subtitles.mks -i subtitles.mks -map 0:v:0 -map 2:a:0 -map 1:a? -map 3:s:0 -map 4:s:1 -map 5:s:2 -map 1:t?');
        expect(line).not.toContain('-map 1:s');
    });

    describe('a finished one, while only its sound is changed', () => {
        // Finished, then asked for its sound; the AI is held where the sound is cleaned.
        const changing = async (options = {}) => {
            const joined = [];
            let held = null;
            const engine = await makeEngine({
                joined,
                guard: (jobFile, job, onLine) => {
                    if (JSON.parse(fs.readFileSync(jobFile, 'utf8')).task !== 'sound') return finishes(jobFile, job, onLine);
                    return new Promise((resolve, reject) => {
                        onLine({ sound: 40 });
                        held = () => finishes(jobFile, job, onLine).then(resolve);
                        job.controller.signal.addEventListener('abort', () => reject(new (require('../downloads/remaster').RemasterError)('stopped')));
                    });
                },
                ...options,
            });
            await engine.remaster.request(engine.find(ID), 'best');
            await until(() => now(engine).status === 'done', 'done');
            fs.writeFileSync(made(), 'hours of work');
            await engine.remaster.request(engine.find(ID), 'best', true);
            await until(() => now(engine).soundPercent === 40, 'cleaning');
            return { engine, joined, finish: () => held() };
        };

        test('it can still be played', async () => {
            const { engine, finish } = await changing();
            const server = createServer({ engine, secret: 's', port: 0 });
            const port = await server.listen();
            const ask = () => fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-neo-secret': 's' } }).then((response) => response.json()).then(({ items: [first] }) => first);
            const { play, playOriginal, remaster } = await ask();
            expect(remaster).toMatchObject({ status: 'working', ready: true });
            expect(text.isRemasteredStream(play)).toBe(true);
            expect(text.isRemasteredStream(playOriginal)).toBe(false);
            expect(await fetch(play.url).then((response) => response.text())).toBe('hours of work');
            expect(usedBytes(engine.items)).toBe(1500);
            await server.close();
            await finish();
            await until(() => now(engine).status === 'done', 'done with its sound');
            expect(now(engine)).toMatchObject({ sound: true, ready: true });
        });

        test('cancelling only takes the change back', async () => {
            const { engine, joined } = await changing();
            await engine.remaster.cancel(engine.find(ID));
            expect(now(engine)).toMatchObject({ level: 'best', status: 'done', sound: false, percent: 100, ready: true });
            expect(fs.readFileSync(made(), 'utf8')).toBe('hours of work');
            expect(joined).toHaveLength(1);
            expect(fs.readdirSync(path.join(dir, 'ai', 'work'))).toEqual([]);
        });

        test('so does switching it back, and removing the AI', async () => {
            const { engine } = await changing();
            await engine.remaster.request(engine.find(ID), 'best', false);
            expect(now(engine)).toMatchObject({ status: 'done', sound: false });
            await engine.remaster.request(engine.find(ID), 'best', true);
            await until(() => now(engine).soundPercent === 40, 'cleaning again');
            await engine.remaster.removeAi();
            expect(now(engine)).toMatchObject({ status: 'done', sound: false });
            expect(fs.readFileSync(made(), 'utf8')).toBe('hours of work');
        });

        test('it is not replaced while it plays', async () => {
            const { engine, joined, finish } = await changing();
            // Play is pressed just as it is put together.
            engine.playing = { id: ID, streaming: false, torrent: null, at: engine.now() };
            await finish();
            await until(() => joined.length === 2, 'put together');
            await new Promise((resolve) => setTimeout(resolve, 60));
            expect(fs.readFileSync(made(), 'utf8')).toBe('hours of work');
            engine.playing = null;
            await until(() => now(engine).status === 'done', 'done afterwards');
            expect(fs.readFileSync(made()).length).toBe(500);
        });

        test('leaving the sound out needs no AI, cleaning it only the part for the sound', async () => {
            const { engine, finish } = await changing();
            await finish();
            await until(() => now(engine).status === 'done', 'done with its sound');
            const started = [];
            engine.remaster.setup.have.clear();
            engine.remaster.setup.start = (part) => { started.push(part); return new Promise(() => { /* on its way */ }); };
            await engine.remaster.request(engine.find(ID), 'best', false);
            await until(() => now(engine).status === 'done', 'done without the AI');
            expect(started).toEqual([]);
            await engine.remaster.request(engine.find(ID), 'best', true);
            expect(started).toEqual(['base']);
        });

        test('it is still there after a restart, and deleted by hand it counts as not remastered', async () => {
            const { engine } = await changing();
            await engine.stop();
            const again = await makeEngine({ items: null, guard: untilStopped([]) });
            expect(now(again)).toMatchObject({ status: 'waiting', sound: true, ready: true });
            fs.unlinkSync(made());
            await again.remaster.pause(again.find(ID));
            await again.checkFiles();
            expect(now(again)).toBe(null);
        });
    });

    test('paused at the very moment it is finished, it is finished', async () => {
        const engine = await makeEngine({ guard: finishes });
        await engine.remaster.request(engine.find(ID), 'quick');
        const { job } = engine.remaster;
        job.ended = job.ended.then(() => undefined);
        engine.remaster.stopJob = () => job.ended;
        await engine.remaster.pause(engine.find(ID));
        expect(now(engine).status).toBe('done');
    });

    test('changing the sound again and again leaves the picture where the film has it', async () => {
        const joined = [];
        // Kept as an MKV, an MP4's picture begins 21 ms after the file does.
        const engine = await makeEngine({ joined, guard: finishes, remaster: { probe: async () => ({ width: 1920, seconds: 100, late: 0.021 }) } });
        for (const sound of [false, true, false]) {
            const before = joined.length;
            await engine.remaster.request(engine.find(ID), 'best', sound);
            await until(() => now(engine).status === 'done' && joined.length > before, 'done');
        }
        expect(joined[0].join(' ')).not.toContain('-itsoffset');
        expect(joined[1].join(' ')).toContain(`-itsoffset -0.021000 -i ${made()}`);
        expect(joined[2].join(' ')).toContain(`-itsoffset -0.021000 -i ${made()}`);
    });

    test.each([
        ['that can’t be read', (args) => !args[args.length - 1].endsWith('.part')],
        ['that don’t go into the file', (args) => args.includes('2:s:0')],
    ])('subtitles %s are left out, and the film is made', async (what, isRefused) => {
        const joined = [];
        const engine = await makeEngine({
            guard: finishes,
            remaster: {
                runToEnd: async (program, args) => {
                    if (isRefused(args)) throw new (require('../downloads/remaster').RemasterError)('join');
                    const target = args[args.length - 1];
                    if (target.endsWith('.part')) joined.push(args.join(' '));
                    fs.writeFileSync(target, 'x');
                },
            },
        });
        await engine.remaster.request(engine.find(ID), 'quick');
        await until(() => now(engine).status === 'done', 'done');
        expect(joined).toHaveLength(1);
        expect(joined[0]).toContain('-map 0:v:0 -map 1:a? -map_metadata 1');
    });

    test('the sound is cleaned first, and joined before the film’s own', async () => {
        const joined = [];
        const told = [];
        const engine = await makeEngine({
            joined,
            guard: async (jobFile, job, onLine) => {
                const { task } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
                const result = await finishes(jobFile, job, onLine);
                told.push([task || 'picture', text.statusText(engine.state().items[0], engine.state().remaster)]);
                return result;
            },
        });
        engine.remaster.streamsOf = async () => [{ codec_type: 'audio', codec_name: 'aac', tags: { language: 'eng' } }];
        await engine.remaster.request(engine.find(ID), 'best', true);
        await until(() => now(engine).status === 'done', 'done');
        expect(told.map(([task]) => task)).toEqual(['sound', 'picture']);
        expect(told[0][1]).toBe('Cleaning the sound, 40%');
        const line = joined[0].join(' ');
        expect(line).toContain('-i sound.mka -map 0:v:0 -map 2:a:0 -map 1:a?');
        expect(line).toContain('language=eng');
        expect(line).toContain('-disposition:a 0 -disposition:a:0 default');
    });

    test('the sound can be asked for later, and the picture is not done again', async () => {
        const joined = [];
        const tasks = [];
        const engine = await makeEngine({
            joined,
            guard: (jobFile, ...rest) => {
                tasks.push(JSON.parse(fs.readFileSync(jobFile, 'utf8')).task || 'picture');
                return finishes(jobFile, ...rest);
            },
        });
        await engine.remaster.request(engine.find(ID), 'best');
        await until(() => now(engine).status === 'done', 'done');
        await engine.remaster.request(engine.find(ID), 'best', true);
        await until(() => now(engine).status === 'done' && joined.length === 2, 'done with its sound');
        expect(tasks).toEqual(['picture', 'sound']);
        expect(joined[1].join(' ')).toContain(`-i ${made()} -i ${film()} -i sound.mka -i subtitles.mks -map 0:v:0 -map 2:a:0 -map 1:a? -map 3:s:0`);
        expect(now(engine)).toMatchObject({ level: 'best', sound: true, percent: 100 });
        // And left out again, without any AI.
        await engine.remaster.request(engine.find(ID), 'best', false);
        await until(() => now(engine).status === 'done' && joined.length === 3, 'done without it');
        expect(tasks).toHaveLength(2);
        expect(joined[2]).not.toContain('sound.mka');
        expect(fs.existsSync(made())).toBe(true);
    });

    test('a sound that can’t be cleaned stays as it was, and the picture is done', async () => {
        const joined = [];
        const engine = await makeEngine({
            joined,
            guard: async (jobFile, ...rest) => (JSON.parse(fs.readFileSync(jobFile, 'utf8')).task === 'sound' ? fails('sound')() : finishes(jobFile, ...rest)),
        });
        await engine.remaster.request(engine.find(ID), 'standard', true);
        await until(() => now(engine).status === 'done', 'done');
        expect(joined[0]).not.toContain('sound.mka');
        expect(joined[0].join(' ')).toContain('-map 0:v:0 -map 1:a?');
    });

    test('cleaning the sound waits for memory like the rest', async () => {
        const engine = await makeEngine({ guard: fails('memory', { short: { ram: 1 } }) });
        await engine.remaster.request(engine.find(ID), 'standard', true);
        await until(() => now(engine).reason === 'memory', 'short of memory');
        engine.remaster.guard = finishes;
        skew += 61000;
        engine.tick();
        await until(() => now(engine).status === 'done', 'done');
    });

    test('only the AI a level needs is fetched, also after a restart', async () => {
        const started = [];
        const engine = await makeEngine({ installed: ['relay'], guard: finishes });
        engine.remaster.tryOut = async () => { /* not here */ };
        engine.remaster.setup.start = (part) => {
            started.push(part);
            engine.remaster.setup.have.add(part);
            return Promise.resolve();
        };
        expect(engine.state().remaster.setup.needs).toEqual({ quick: 0, standard: 0, best: 3, ultra: 3 });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).status === 'done', 'done');
        expect(started).toEqual([]);
        await engine.remaster.request(engine.find(ID), 'ultra');
        await until(() => now(engine).status === 'done', 'done again');
        expect(started).toEqual(['detail']);

        // Neo ended while it was being fetched: that goes on by itself.
        await engine.stop();
        const waiting = await makeEngine({ items: [item({ remaster: { level: 'best', sound: false, status: 'waiting', reason: null, done: 0, total: 0, file: null, size: 0 } })], installed: [], guard: finishes });
        expect(waiting.state().remaster.setup.running).toBe(true);
        expect(Array.from(waiting.remaster.setup.wanted)).toEqual(['detail']);
        expect(now(waiting).status).toBe('waiting');
    });

    test('how fast Best is comes from the level done by the same AI', async () => {
        const engine = await makeEngine();
        engine.remaster.speeds = { quick: 30, standard: 20, ultra: 2.6 };
        const { best, standard } = engine.state().remaster.speeds;
        expect(standard).toBe(20);
        expect(best).toBeCloseTo(4.6, 1);
    });

    test('steps aside while something plays and goes on with the same job afterwards', async () => {
        const seen = [];
        const engine = await makeEngine({ guard: untilStopped(seen) });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).percent === 25, 'a quarter');
        expect(now(engine).secondsLeft).toBe(120);
        engine.setPlaying({ streaming: true });
        await until(() => now(engine).reason === 'watching', 'stepped aside');
        // Asked for another one now, that says why it doesn't begin, too.
        await engine.remaster.cancel(engine.find(ID));
        await engine.remaster.request(engine.find(ID), 'quick');
        expect(now(engine)).toMatchObject({ status: 'waiting', reason: 'watching' });
        await engine.remaster.cancel(engine.find(ID));
        seen.length = 0;
        engine.setPlaying({});
        skew += 120000;
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).percent === 25, 'a quarter again');
        engine.setPlaying({ streaming: true });
        await until(() => now(engine).reason === 'watching', 'stepped aside again');
        const job = fs.readFileSync(seen[0], 'utf8');
        engine.tick();
        expect(seen).toHaveLength(1);
        engine.setPlaying({ streaming: false });
        engine.tick();
        expect(seen).toHaveLength(1); // the next episode may be about to start
        skew += 61000;
        engine.tick();
        await until(() => seen.length === 2, 'goes on');
        expect(fs.readFileSync(seen[1], 'utf8')).toBe(job);
    });

    test('a film left paused in the player holds it back no longer, and is still protected', async () => {
        const seen = [];
        const engine = await makeEngine({ guard: untilStopped(seen) });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => seen.length === 1, 'begun');
        engine.setPlaying({ id: ID, streaming: false });
        await until(() => now(engine).reason === 'watching', 'stepped aside');
        skew += 61000;
        engine.setPlaying({ id: ID, streaming: false });
        engine.tick();
        expect(now(engine).reason).toBe('watching');
        expect(seen).toHaveLength(1);
        engine.setPlaying({ id: ID, streaming: false, still: true });
        skew += 61000;
        engine.setPlaying({ id: ID, streaming: false, still: true });
        await until(() => seen.length === 2, 'goes on');
        expect(engine.playingNow().id).toBe(ID);
        // Watched on.
        engine.setPlaying({ id: ID, streaming: false, still: false });
        await until(() => now(engine).reason === 'watching', 'stepped aside again');
    });

    test('with the player closed it says that it goes on soon, and asked to, it does at once', async () => {
        const seen = [];
        const engine = await makeEngine({ guard: untilStopped(seen) });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => seen.length === 1, 'begun');
        engine.setPlaying({ streaming: true });
        await until(() => now(engine).reason === 'watching', 'stepped aside');
        await engine.remaster.pause(engine.find(ID));
        await engine.remaster.resume(engine.find(ID));
        expect(now(engine)).toMatchObject({ status: 'waiting', reason: 'watching' });
        engine.setPlaying({ streaming: false });
        expect(now(engine)).toMatchObject({ status: 'waiting', reason: 'soon' });
        expect(seen).toHaveLength(1);
        await engine.remaster.pause(engine.find(ID));
        await engine.remaster.resume(engine.find(ID));
        await until(() => seen.length === 2, 'goes on at once');
        await engine.remaster.cancel(engine.find(ID));
        // So does another one asked for then.
        engine.setPlaying({ streaming: true });
        engine.setPlaying({ streaming: false });
        await engine.remaster.request(engine.find(ID), 'quick');
        await until(() => seen.length === 3, 'begins at once');
    });

    describe('keeps the PC awake', () => {
        const awake = [];
        beforeEach(() => { awake.length = 0; });
        const keepAwake = (on) => awake.push(on);

        test('from the first step to the last, with no gap in between', async () => {
            const during = [];
            const engine = await makeEngine({
                guard: async (...args) => { during.push(awake[awake.length - 1]); return finishes(...args); },
                remaster: { keepAwake, runToEnd: async (program, args) => { during.push(awake[awake.length - 1]); fs.writeFileSync(args[args.length - 1], 'x'); } },
            });
            await engine.remaster.request(engine.find(ID), 'best', true);
            await until(() => now(engine).status === 'done', 'done');
            expect(during.length).toBeGreaterThanOrEqual(3); // the sound, the picture, putting it together
            expect(new Set(during)).toEqual(new Set([true]));
            expect(awake).toEqual([true]);
            // Another one may follow; then it may sleep.
            engine.tick();
            expect(awake).toEqual([true]);
            skew += 11000;
            engine.tick();
            expect(awake).toEqual([true, false]);
        });

        test('but not while it waits, and not after Neo ended', async () => {
            const engine = await makeEngine({ guard: untilStopped([]), remaster: { keepAwake } });
            engine.tick();
            expect(awake).toEqual([]);
            await engine.remaster.request(engine.find(ID), 'standard');
            await until(() => now(engine).percent === 25, 'a quarter');
            engine.setPlaying({ streaming: true });
            await until(() => now(engine).reason === 'watching', 'stepped aside');
            skew += 11000;
            engine.setPlaying({ streaming: true });
            expect(awake).toEqual([true, false]);
            engine.setPlaying({ streaming: false });
            skew += 61000;
            engine.tick();
            await until(() => awake.length === 3, 'goes on');
            await engine.stop();
            expect(awake).toEqual([true, false, true, false]);
        });

        test('while the AI and the film it is for are fetched, as long as something arrives', async () => {
            const engine = await makeEngine({ guard: untilStopped([]), remaster: { keepAwake } });
            const film = engine.find(ID);
            engine.tick = () => { /* nothing is really fetched */ };
            film.status = 'downloading';
            await engine.remaster.request(film, 'standard');
            let speed = 0;
            engine.speedOf = () => speed;
            engine.remaster.tick();
            expect(awake).toEqual([]);
            speed = 5000000;
            engine.remaster.tick();
            expect(awake).toEqual([true]);
            film.status = 'queued';
            skew += 11000;
            engine.remaster.tick();
            expect(awake).toEqual([true, false]);
            engine.remaster.setup.work = Promise.resolve();
            engine.remaster.tick();
            expect(awake).toEqual([true, false, true]);
            engine.remaster.setup.work = null;
        });
    });

    test('waits for memory, says how much, and tries again by itself', async () => {
        const engine = await makeEngine({ guard: fails('memory', { short: { allowance: 2.6, ram: 0.4 } }) });
        await engine.remaster.request(engine.find(ID), 'best');
        await until(() => now(engine).reason === 'memory', 'short of memory');
        expect(now(engine)).toMatchObject({ status: 'waiting', missing: 2.6 });
        engine.tick();
        expect(now(engine).status).toBe('waiting');
        engine.remaster.guard = finishes;
        skew += 61000;
        engine.tick();
        await until(() => now(engine).status === 'done', 'done');
    });

    test('gives up after crashing three times in a row, not for being interrupted', async () => {
        let runs = 0;
        const engine = await makeEngine({ guard: async (...args) => { runs++; return fails('crashed')(...args); } });
        await engine.remaster.request(engine.find(ID), 'standard');
        for (let i = 1; i <= 3; i++) {
            await until(() => runs === i && engine.remaster.job === null, `run ${i}`);
            skew += 31000;
            engine.tick();
        }
        expect(now(engine)).toMatchObject({ status: 'error', reason: 'crashed' });
        engine.tick();
        expect(runs).toBe(3);
        // Trying again by hand counts from the start.
        engine.remaster.guard = finishes;
        await engine.remaster.resume(engine.find(ID));
        await until(() => now(engine).status === 'done', 'done');
    });

    test('goes on after a restart, and keeps what was asked for', async () => {
        const seen = [];
        const first = await makeEngine({ guard: untilStopped(seen) });
        await first.remaster.request(first.find(ID), 'ultra', true);
        await until(() => seen.length === 1, 'under way');
        await first.stop();
        const second = await makeEngine({ items: null, guard: finishes });
        expect(now(second)).toMatchObject({ level: 'ultra', sound: true, status: 'waiting' });
        second.tick();
        await until(() => now(second).status === 'done', 'done');
    });

    test('another level starts from the beginning, and the old one is gone', async () => {
        const engine = await makeEngine({ guard: finishes });
        await engine.remaster.request(engine.find(ID), 'quick');
        await until(() => now(engine).status === 'done', 'done');
        const jobs = [];
        engine.remaster.guard = (jobFile, ...rest) => {
            jobs.push(JSON.parse(fs.readFileSync(jobFile, 'utf8')).level);
            expect(fs.existsSync(made())).toBe(false);
            return finishes(jobFile, ...rest);
        };
        await engine.remaster.request(engine.find(ID), 'best');
        await until(() => now(engine).status === 'done' && jobs.length === 1, 'done again');
        expect(jobs).toEqual(['best']);
    });

    test('waits until the film is downloaded; asked for by hand, neither is cleaned up by itself', async () => {
        const engine = await makeEngine({ items: [item({ status: 'paused', received: 0, size: 5000 })], guard: finishes });
        await engine.remaster.request(engine.find(ID), 'standard');
        expect(now(engine).status).toBe('waiting');
        expect(engine.remaster.job).toBe(null);
        expect(engine.find(ID).auto).toBe(false);
    });

    test('is paused, resumed, cancelled and deleted with the film', async () => {
        const engine = await makeEngine({ guard: untilStopped([]) });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).percent === 25, 'a quarter');
        await engine.remaster.pause(engine.find(ID));
        expect(now(engine).status).toBe('paused');
        engine.tick();
        expect(engine.remaster.job).toBe(null);
        engine.remaster.guard = finishes;
        await engine.remaster.resume(engine.find(ID));
        await until(() => now(engine).status === 'done', 'done');
        await engine.remove(ID);
        expect(fs.existsSync(made())).toBe(false);
        expect(fs.existsSync(film())).toBe(false);
        expect(engine.items).toEqual([]);
    });

    test('cancelling leaves the film alone', async () => {
        const engine = await makeEngine({ guard: finishes });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).status === 'done', 'done');
        await engine.remaster.forget(engine.find(ID));
        expect(now(engine)).toBe(null);
        expect(fs.existsSync(made())).toBe(false);
        expect(fs.existsSync(film())).toBe(true);
    });

    test('deleted by hand, the film counts as not remastered', async () => {
        const engine = await makeEngine({ guard: finishes });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).status === 'done', 'done');
        fs.unlinkSync(made());
        await engine.checkFiles();
        expect(now(engine)).toBe(null);
    });

    test('deleted at the very moment it is finished, too', async () => {
        const engine = await makeEngine({ guard: finishes });
        await engine.remaster.request(engine.find(ID), 'standard');
        const { job } = engine.remaster;
        await until(() => now(engine).status === 'done', 'done');
        // Its job is still ending.
        engine.remaster.job = job;
        fs.unlinkSync(made());
        await engine.checkFiles();
        engine.remaster.job = null;
        expect(now(engine)).toBe(null);
    });

    test('keeps Neo running by the clock, and says what it is doing', async () => {
        const engine = await makeEngine({ guard: untilStopped([]) });
        expect(engine.summary()).toMatchObject({ active: 0, keepRunning: false });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).percent === 25, 'a quarter');
        expect(engine.summary()).toEqual({ active: 1, percent: 25, keepRunning: true, text: 'Remastering, 25%' });
    });

    test('is not offered where it cannot work', async () => {
        const engine = await makeEngine({ card: null });
        expect(engine.state().remaster.unfit).toBe('no-card');
        await expect(engine.remaster.request(engine.find(ID), 'standard')).rejects.toMatchObject({ code: 'no-card' });
        await expect(engine.remaster.request(engine.find(ID), 'extreme')).rejects.toMatchObject({ code: 'bad-request' });
    });

    test('what is saved is checked before it is believed', () => {
        const good = { level: 'ultra', sound: true, status: 'working', reason: null, done: 5, total: 10, file: null, size: 0 };
        expect(readRemaster(good, films())).toMatchObject({ level: 'ultra', sound: true, status: 'waiting', done: 5 });
        expect(readRemaster({ ...good, level: 'x' }, films())).toBe(null);
        expect(readRemaster({ ...good, status: 'done' }, films())).toBe(null);
        expect(readRemaster({ ...good, status: 'done', file: '../../secret.mkv' }, films())).toBe(null);
        expect(readRemaster(undefined, films())).toBe(null);
    });
});

test('the card and its driver', () => {
    expect(readCard('NVIDIA GeForce RTX 5070 Ti, 16303, 621.47\r\n')).toEqual(CARD);
    expect(readCard('NVIDIA T400, 2048, 551.00\nNVIDIA GeForce RTX 4090, 24564, 551.00')).toMatchObject({ name: 'NVIDIA GeForce RTX 4090', memory: 24 });
    expect(readCard('')).toBe(null);
    expect(unfitReason(CARD)).toBe(null);
    expect(unfitReason({ ...CARD, memory: 8 })).toBe(null);
    expect(unfitReason({ ...CARD, memory: 6 })).toBe('small-card');
    expect(unfitReason({ name: 'NVIDIA GeForce GTX 1080 Ti', memory: 11, driver: '600' })).toBe('small-card');
    expect(unfitReason({ ...CARD, driver: '551.23' })).toBe('old-driver');
});

describe('the setup', () => {
    const files = { python: Buffer.from('python'), library: Buffer.from('a library'), model: crypto.randomBytes(5000), source: crypto.randomBytes(700) };
    const manifest = (patch) => ({
        version: 'v1',
        made: [{ for: 'extra', name: 'made.bin', size: 4, with: 'convert.py' }],
        files: Object.entries(files).map(([kind, body]) => ({ kind, name: `${kind}.bin`, url: `https://x/${kind}`, size: body.length, sha256: sha(body), ...(kind === 'source' ? { for: 'extra' } : {}), ...(patch && patch[kind]) })),
    });
    const make = (options = {}) => {
        const asked = [];
        const setup = new AiSetup({
            dir: path.join(dir, 'ai'), scripts: 'scripts', manifest: manifest(options.patch), freeSpace: async () => options.free ?? 100 * GB,
            openPublic: async (url, { offset }) => {
                asked.push([url, offset]);
                const body = files[url.split('/').pop()].subarray(offset);
                const cut = options.cut && options.cut.shift();
                return Object.assign(Readable.from([cut ? body.subarray(0, cut) : body]), { statusCode: offset > 0 ? 206 : 200 });
            },
            run: async (program, args) => {
                if (args[0] === '-xf') fs.writeFileSync(path.join(args[3], 'python.exe'), '');
                else if (args.includes('-c') && options.broken) throw new Error('no dll');
                else if (args[2] && args[2].endsWith('convert.py')) fs.writeFileSync(args[4], fs.existsSync(path.join(args[3], 'source.bin')) ? 'made' : '');
            },
        });
        return { setup, asked };
    };

    test('fetches everything, checks it and is done once', async () => {
        const { setup, asked } = make();
        await setup.start('base');
        expect(setup.has('base')).toBe(true);
        expect(setup.state()).toMatchObject({ running: false, failure: null });
        expect(asked).toHaveLength(3);
        expect(fs.readFileSync(setup.model('model.bin')).equals(files.model)).toBe(true);
        expect(fs.existsSync(path.join(dir, 'ai', 'downloads'))).toBe(false);
        await setup.start('base');
        const again = make();
        expect((await again.setup.check()).has('base')).toBe(true);
        await again.setup.start('base');
        expect(asked.length + again.asked.length).toBe(3);
        await again.setup.remove();
        expect((await again.setup.check()).size).toBe(0);
    });

    test('a part comes later, is made into one file, and its sources go', async () => {
        const { setup, asked } = make();
        await setup.start('base');
        expect(setup.sizeFor('extra')).toBe(files.source.length);
        const work = setup.start('extra');
        expect(setup.state()).toMatchObject({ running: true, size: files.source.length });
        await work;
        expect(asked.map(([url]) => url.split('/').pop())).toEqual(['python', 'library', 'model', 'source']);
        expect(fs.readFileSync(setup.model('made.bin'), 'utf8')).toBe('made');
        expect(fs.existsSync(path.join(dir, 'ai', 'downloads'))).toBe(false);
        expect([setup.has('extra'), setup.sizeFor('extra')]).toEqual([true, 0]);
        const again = make();
        expect((await again.setup.check()).has('extra')).toBe(true);
        fs.unlinkSync(again.setup.model('made.bin'));
        expect((await again.setup.check()).has('extra')).toBe(false);
    });

    test('a part asked for at once brings the base along', async () => {
        const { setup, asked } = make();
        const whole = Object.values(files).reduce((sum, body) => sum + body.length, 0);
        expect(setup.sizeFor('extra')).toBe(whole);
        const work = setup.start('extra');
        expect(setup.state().size).toBe(whole);
        await work;
        expect(setup.has('extra')).toBe(true);
        expect(setup.state().received).toBe(whole);
        expect(asked).toHaveLength(4);
    });

    test('goes on where the connection broke', async () => {
        const { setup, asked } = make({ cut: [0, 0, 2000] });
        await setup.start('base');
        expect(setup.has('base')).toBe(true);
        expect(asked.filter(([url]) => url.endsWith('model'))).toEqual([['https://x/model', 0], ['https://x/model', 2000]]);
    });

    test('stops at once, also while it waits to try again', async () => {
        const { setup, asked } = make({ cut: [1, 1, 1, 1, 1, 1] });
        setup.start('base');
        await until(() => asked.length === 2, 'the second try');
        const before = Date.now();
        await setup.stop();
        expect(Date.now() - before).toBeLessThan(500);
        expect(setup.state()).toMatchObject({ running: false, failure: null });
    });

    test('never keeps a file that is not the right one', async () => {
        const { setup } = make({ patch: { model: { sha256: 'f'.repeat(64) } } });
        await setup.start('base');
        expect(setup.has('base')).toBe(false);
        expect(setup.state().failure).toBe('damaged');
        expect(fs.readdirSync(path.join(dir, 'ai', 'models'))).toEqual([]);
    });

    test('says so when there is no space, or Windows lacks something', async () => {
        const full = make({ free: GB });
        await full.setup.start('base');
        expect(full.setup.state().failure).toBe('space');
        expect(full.asked).toEqual([]);
        const broken = make({ broken: true });
        await broken.setup.start('base');
        expect(broken.setup.has('base')).toBe(false);
        expect(broken.setup.state().failure).toBe('libraries');
    });

    test('the real list names exact files', () => {
        const { files: listed } = require('../downloads/ai/setup.json');
        expect(listed.filter(({ kind }) => kind === 'python')).toHaveLength(1);
        expect(listed.filter(({ kind }) => kind === 'model').map(({ name }) => name).sort()).toEqual(['flash.safetensors', 'voice.safetensors', 'wan.safetensors']);
        // What convert.py looks for is what is fetched for it.
        const sources = Array.from(fs.readFileSync(path.join(__dirname, '../downloads/ai/convert.py'), 'utf8').matchAll(/"(\w+\.pth?)"/g), ([, name]) => name);
        expect(listed.filter(({ kind }) => kind === 'source').map(({ name }) => name).sort()).toEqual(sources.sort());
        listed.forEach(({ url, size, sha256 }) => {
            expect(url).toMatch(/^https:\/\/(www\.python\.org|download\.pytorch\.org|download-r2\.pytorch\.org|files\.pythonhosted\.org|huggingface\.co|dl\.fbaipublicfiles\.com)\//);
            expect(size).toBeGreaterThan(0);
            expect(sha256).toMatch(/^[0-9a-f]{64}$/);
        });
        // One version of the model, whatever is published later.
        listed.filter(({ url }) => url.includes('huggingface.co')).forEach(({ url }) => expect(url).toMatch(/\/resolve\/[0-9a-f]{40}\//));
    });
});

test('the launcher brings every file the engine needs', () => {
    const listed = fs.readFileSync(path.join(__dirname, '../downloads/launcher.rsp'), 'utf8').split('\n').filter((line) => line.startsWith('/resource:')).map((line) => line.slice(10).split(','));
    listed.forEach(([file]) => expect(fs.existsSync(path.join(__dirname, '..', file))).toBe(true));
    const names = listed.map(([, name]) => name.replace('downloads.', ''));
    const ai = (folder) => fs.readdirSync(path.join(__dirname, '../downloads', folder), { withFileTypes: true })
        .filter(({ name }) => name !== '__pycache__')
        .flatMap((entry) => (entry.isDirectory() ? ai(`${folder}/${entry.name}`) : `${folder}/${entry.name}`));
    expect(names.filter((name) => name.startsWith('ai/')).sort()).toEqual(ai('ai').sort());
    // And whatever those require in turn.
    listed.filter(([file]) => file.endsWith('.js')).forEach(([file]) => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        Array.from(source.matchAll(/(?:require|shared)\('(?:\.\/)?([\w/.]+)'\)/g), ([, name]) => name)
            .filter((name) => !require('module').builtinModules.includes(name))
            .forEach((name) => expect(names).toContain(name.includes('.') ? name : `${name}.js`));
    });
});

describe('a film before the AI sees it', () => {
    const picture = (light) => {
        const [width, height] = [96, 54];
        const data = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(light(x, y), (y * width + x) * 4, (y * width + x) * 4 + 4);
        return { data, width, height };
    };
    const scene = (seed) => (x, y) => (y < 7 || y >= 47 ? 40 : 60 + (x * 13 + y * 7 + seed * 31) % 180);

    test('its rate', () => {
        expect(rateOf({ avg_frame_rate: '24000/1001' })).toEqual({ fps: '24000/1001', rate: 24000 / 1001 });
        expect(rateOf({ avg_frame_rate: '25/1' })).toEqual({ fps: '25', rate: 25 });
        expect(rateOf({ avg_frame_rate: '60000/1001' })).toEqual({ fps: '60000/2002', rate: 60000 / 2002 });
        expect(rateOf({ avg_frame_rate: '0/0', r_frame_rate: '24/1' }).rate).toBe(24);
    });

    test('its size: 1920 wide, less where it is tall', () => {
        expect(sizeFor(2.4)).toEqual({ width: 1920, height: 800 });
        expect(sizeFor(16 / 9)).toEqual({ width: 1920, height: 1080 });
        const { width, height } = sizeFor(4 / 3);
        expect(width * height).toBeLessThan(1920 * 1080 * 1.01);
        expect(width / height).toBeCloseTo(4 / 3, 2);
    });

    test('grey bars are cut off, as a camera makes them', () => {
        const wholes = Array.from({ length: 10 }, (_, i) => picture(scene(i)));
        const crop = cropOf(wholes, { width: 1920, height: 1080 });
        expect(crop.x).toBe(0);
        expect(crop.y).toBeGreaterThanOrEqual(140);
        expect(crop.y).toBeLessThanOrEqual(170);
        expect(crop.y + crop.h).toBeLessThanOrEqual(940);
        // No bars, no cut.
        expect(cropOf(Array.from({ length: 10 }, (_, i) => picture((x, y) => 60 + (x * 13 + y * 7 + i * 31) % 180)), { width: 1920, height: 1080 })).toBe(null);
    });

    test('but not with subtitles printed into them', () => {
        const wholes = Array.from({ length: 10 }, (_, i) => picture((x, y) => (i % 3 === 0 && y === 50 && x > 30 && x < 60 && x % 2 ? 240 : scene(i)(x, y))));
        const crop = cropOf(wholes, { width: 1920, height: 1080 });
        expect(crop.y + crop.h).toBeGreaterThanOrEqual(51 / 54 * 1080);
    });
});

describe('in words', () => {
    test('how long a film is', () => {
        expect(text.secondsOf('2h 7min')).toBe(7620);
        expect(text.secondsOf('127 min')).toBe(7620);
        expect(text.secondsOf('45')).toBe(2700);
        expect(text.secondsOf('2:07:00')).toBe(7620);
        expect(text.secondsOf(undefined)).toBe(null);
    });

    test('how long it takes', () => {
        const film = { seconds: 5400, type: 'movie' };
        const speeds = { quick: 20, standard: 14, best: 6, ultra: 3 };
        const times = text.LEVELS.map(({ id }) => text.estimate(id, film, speeds));
        expect(times).toEqual(times.slice().sort((a, b) => a - b));
        expect(text.aboutText(times[1])).toBe('about 2 h');
        expect(text.aboutText(100)).toBe('about 2 min');
        expect(text.aboutText(47 * 60)).toBe('about 45 min');
        // Before anything is known of this PC there are still numbers.
        expect(text.estimate('standard', { seconds: null, type: 'series' }, null)).toBeGreaterThan(3600);
        expect(text.aboutText(text.estimateSound(film, null))).toBe('about 8 min');
    });

    test('without a length it is that of a usual film or episode', () => {
        expect(text.estimate('best', { seconds: null, type: 'series' }, null)).toBe(text.estimate('best', { seconds: 2700, type: 'series' }, null));
        expect(text.usual('series').name).toBe('a 45-minute episode');
        expect(text.usual('movie').name).toBe('a two-hour film');
    });

    test('how far its bar is', () => {
        const engine = (running) => ({ setup: { running, size: 100, received: 25 } });
        const remaster = { status: 'working', reason: null, percent: 60, soundPercent: null };
        expect(text.progressOf(remaster, engine(false))).toBe(60);
        // The AI is being fetched for another film.
        expect(text.progressOf(remaster, engine(true))).toBe(60);
        expect(text.progressOf({ ...remaster, status: 'waiting' }, engine(true))).toBe(25);
        expect(text.progressOf({ ...remaster, reason: 'sound', soundPercent: 40 }, engine(false))).toBe(40);
    });

    test('whether cancelling throws work away', () => {
        expect(text.hasWork({ status: 'paused', ready: false, percent: 63 })).toBe(true);
        expect(text.hasWork({ status: 'waiting', ready: false, percent: 0 })).toBe(false);
        expect(text.hasWork({ status: 'working', ready: true, percent: 0 })).toBe(false);
    });

    test('where it is', () => {
        const engine = { setup: { running: false, failure: null, size: 13e9, received: 0 }, testing: null };
        const at = (remaster, status = 'done') => text.statusText({ status, remaster: { level: 'standard', reason: null, percent: 0, secondsLeft: null, missing: null, ...remaster } }, engine);
        expect(at({ status: 'waiting' }, 'downloading')).toBe('Starts when the film is downloaded');
        expect(at({ status: 'working', percent: 34, secondsLeft: 4800 })).toBe('Remastering, 34% · 1 h 20 min left');
        expect(at({ status: 'waiting', reason: 'watching', percent: 34 })).toBe('Paused while you watch (34%)');
        expect(at({ status: 'waiting', reason: 'soon', percent: 34 })).toBe('Goes on in a moment (34%)');
        expect(at({ status: 'waiting', reason: 'soon' })).toBe('Starts in a moment');
        expect(at({ status: 'waiting', reason: 'memory', missing: 2.2 })).toBe('Waiting for memory: close a few apps (about 3 GB short)');
        expect(at({ status: 'done' })).toBe('Remastered, Standard');
        // Only its sound is changed.
        expect(at({ status: 'working', reason: 'sound', soundPercent: 40, ready: true })).toBe('Cleaning the sound, 40%');
        engine.setup.running = true;
        engine.setup.received = 3221225472;
        expect(at({ status: 'waiting' })).toBe('Downloading the AI, 3 GB of 12.1 GB');
    });
});

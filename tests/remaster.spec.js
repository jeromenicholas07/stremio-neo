const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { Engine } = require('../downloads/engine');
const { createServer } = require('../downloads/server');
const { readRemasters, readCard, unfitReason } = require('../downloads/remaster');
const { AiSetup } = require('../downloads/aiSetup');
const { rateOf, sizeFor, cropOf, largerSize } = require('../downloads/study');
const { usedBytes, GB } = require('../downloads/policy');
const text = require('../src/services/remaster/text');

jest.setTimeout(30000);

const CARD = { name: 'NVIDIA GeForce RTX 5070 Ti', memory: 16, driver: '621.47' };
const MANIFEST = { version: 'test', files: [{ kind: 'model', for: 'relay', name: 'wan.safetensors', size: 3 }, { kind: 'model', for: 'detail', name: 'detail.safetensors', size: 3 }, { kind: 'model', for: 'upscaler', name: 'upscaler', size: 3 }] };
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
const made = (level = 'Standard') => path.join(films(), 'Film (2012)', `Film (2012) [Enhanced ${level}].mkv`);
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
        fs.writeFileSync(path.join(work, 'sound.json'), JSON.stringify({ whole: true, with: 2 }));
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
// How a level of the film is doing; without one, the only one there is.
const now = (engine, level) => {
    const { remasters } = engine.state().items[0];
    return remasters.find((remaster) => remaster.level === level) || (level === undefined && remasters.length === 1 ? remasters[0] : null);
};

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
        const { play, playOriginal, remasters } = answer.items[0];
        expect(play.behaviorHints.bingeGroup).toBe('neo-remastered');
        expect(playOriginal.behaviorHints.bingeGroup).toBe('neo-downloads');
        expect(remasters[0].play).toEqual(play);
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
        // Once for watching it early, together with its sound, and once for the finished film.
        expect(read).toHaveLength(3);
        expect(read[1].join(' ')).toContain('-i sound.mka -i subtitles.mks -i subtitles.mks -i subtitles.mks -map 1:a:0 -map 0:a? -map 2:s:0 -map 3:s:1 -map 4:s:2 -map 0:t?');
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
            fs.writeFileSync(made('Best'), 'hours of work');
            await engine.remaster.request(engine.find(ID), 'best', true);
            await until(() => now(engine).soundPercent === 40, 'cleaning');
            return { engine, joined, finish: () => held() };
        };

        test('it can still be played', async () => {
            const { engine, finish } = await changing();
            const server = createServer({ engine, secret: 's', port: 0 });
            const port = await server.listen();
            const ask = () => fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-neo-secret': 's' } }).then((response) => response.json()).then(({ items: [first] }) => first);
            const { play, playOriginal, remasters: [remaster] } = await ask();
            expect(remaster).toMatchObject({ status: 'working', ready: true, play });
            expect(play.behaviorHints.bingeGroup).toBe('neo-remastered');
            expect(playOriginal.behaviorHints.bingeGroup).toBe('neo-downloads');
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
            expect(fs.readFileSync(made('Best'), 'utf8')).toBe('hours of work');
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
            expect(fs.readFileSync(made('Best'), 'utf8')).toBe('hours of work');
        });

        test('it is not replaced while it plays', async () => {
            const { engine, joined, finish } = await changing();
            // Play is pressed just as it is put together.
            engine.playing = { id: ID, streaming: false, torrent: null, at: engine.now() };
            await finish();
            await until(() => joined.length === 2 && engine.remaster.job === null, 'put together');
            // Left open and paused, it keeps neither the queue nor the PC busy.
            skew += 11000;
            engine.playing.at = engine.now();
            engine.tick();
            expect(now(engine)).toMatchObject({ status: 'waiting', reason: 'playing', ready: true });
            expect(engine.remaster.job).toBe(null);
            expect(engine.remaster.awake).toBe(false);
            expect(fs.readFileSync(made('Best'), 'utf8')).toBe('hours of work');
            engine.playing = null;
            engine.tick();
            await until(() => now(engine).status === 'done', 'done afterwards');
            expect(fs.readFileSync(made('Best')).length).toBe(500);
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
            fs.unlinkSync(made('Best'));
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
        expect(joined[1].join(' ')).toContain(`-itsoffset -0.021000 -i ${made('Best')}`);
        expect(joined[2].join(' ')).toContain(`-itsoffset -0.021000 -i ${made('Best')}`);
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
                told.push([task || 'picture', text.statusText(now(engine), engine.state().items[0], engine.state().remaster)]);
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
        expect(joined[1].join(' ')).toContain(`-i ${made('Best')} -i ${film()} -i sound.mka -i subtitles.mks -map 0:v:0 -map 2:a:0 -map 1:a? -map 3:s:0`);
        expect(now(engine)).toMatchObject({ level: 'best', sound: true, percent: 100 });
        // And left out again, without any AI.
        await engine.remaster.request(engine.find(ID), 'best', false);
        await until(() => now(engine).status === 'done' && joined.length === 3, 'done without it');
        expect(tasks).toHaveLength(2);
        expect(joined[2]).not.toContain('sound.mka');
        expect(fs.existsSync(made('Best'))).toBe(true);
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
        expect(engine.state().remaster.setup.needs).toEqual({ quick: 0, standard: 0, best: 3, ultra: 3, uhd: 3 });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).status === 'done', 'done');
        expect(started).toEqual([]);
        await engine.remaster.request(engine.find(ID), 'ultra');
        await until(() => now(engine, 'ultra').status === 'done', 'done again');
        expect(started).toEqual(['detail']);

        // Neo ended while it was being fetched: that goes on by itself.
        await engine.stop();
        const waiting = await makeEngine({ items: [item({ remaster: { level: 'best', sound: false, status: 'waiting', reason: null, done: 0, total: 0, file: null, size: 0 } })], installed: [], guard: finishes });
        expect(waiting.state().remaster.setup.running).toBe(true);
        expect(Array.from(waiting.remaster.setup.wanted)).toEqual(['detail']);
        expect(now(waiting).status).toBe('waiting');
    });

    test('a film being worked on steps aside while another level’s AI is tried out, then goes on', async () => {
        const at = [];
        let most = 0;
        let tested = null;
        // As the real one: never two at a time.
        const guard = (jobFile, job, onLine) => {
            const { level, most: test } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
            at.push(level);
            most = Math.max(most, at.length);
            const end = () => at.splice(at.indexOf(level), 1);
            if (test) return new Promise((resolve) => { tested = () => { end(); resolve({ fps: 3 }); }; });
            return untilStopped([])(jobFile, job, onLine).finally(end);
        };
        const engine = await makeEngine({ installed: ['relay'], guard });
        engine.remaster.speeds = { quick: 20, standard: 14 };
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine, 'standard').percent === 25, 'a quarter');
        engine.remaster.setup.start = (part) => { engine.remaster.setup.have.add(part); return Promise.resolve(); };
        await engine.remaster.request(engine.find(ID), 'ultra');
        await until(() => tested !== null, 'trying it out');
        expect(at).toEqual(['ultra']);
        expect(now(engine, 'standard')).toMatchObject({ status: 'waiting', percent: 25 });
        engine.tick();
        tested();
        await until(() => now(engine, 'standard').status === 'working' && at.length === 1, 'goes on');
        expect(at).toEqual(['standard']);
        expect(most).toBe(1);
        // It is still known: it can be paused.
        await engine.remaster.pause(engine.find(ID), 'ultra');
        await engine.remaster.pause(engine.find(ID), 'standard');
        expect(now(engine, 'standard').status).toBe('paused');
        await until(() => at.length === 0, 'really stopped');
    });

    test('asked for twice at once, it is there once', async () => {
        const engine = await makeEngine({ guard: fails('hdr') });
        await engine.remaster.request(engine.find(ID), 'best');
        await until(() => now(engine).status === 'error' && engine.remaster.job === null, 'failed');
        engine.remaster.guard = untilStopped([]);
        await Promise.all([engine.remaster.request(engine.find(ID), 'best'), engine.remaster.request(engine.find(ID), 'best')]);
        expect(engine.find(ID).remasters.map(({ level }) => level)).toEqual(['best']);
    });

    test('an older Neo still finds the one it knew', async () => {
        const old = { level: 'standard', sound: true, status: 'waiting', reason: null, done: 1200, total: 2400, file: null, made: null, size: 0 };
        const engine = await makeEngine({ items: [item({ remaster: old })], guard: untilStopped([]) });
        await engine.remaster.request(engine.find(ID), 'best');
        const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'data', 'index.json'), 'utf8')).items[0];
        expect(saved().remasters.map(({ level }) => level)).toEqual(['standard', 'best']);
        expect(saved().remaster).toMatchObject({ level: 'standard', work: ID });
        await engine.remaster.cancel(engine.find(ID), 'standard');
        expect(saved().remaster).toMatchObject({ level: 'best' });
        await engine.remaster.cancel(engine.find(ID), 'best');
        expect(saved().remaster).toBe(null);
        expect(engine.state().items[0].remaster).toBeUndefined();
    });

    test('how fast Best is comes from the level done by the same AI', async () => {
        const engine = await makeEngine();
        engine.remaster.speeds = { quick: 30, standard: 20, ultra: 2.6 };
        const { best, standard } = engine.state().remaster.speeds;
        expect(standard).toBe(20);
        expect(best).toBeCloseTo(4.5, 1);
    });

    test('times from before products in 8 bits become shorter on a card that has them', async () => {
        const file = path.join(dir, 'ai', 'speeds.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const levels = { standard: 10, best: 5, ultra: 3 };
        const later = async (card, made) => {
            fs.writeFileSync(file, JSON.stringify({ card, made, levels }));
            return (await makeEngine({ card: { ...CARD, name: card } })).remaster.speeds;
        };
        const now = await later(CARD.name, 2);
        expect([now.best > 7, now.ultra > 4.5, now.standard]).toEqual([true, true, 10]);
        expect(await later('NVIDIA GeForce RTX 3080', 2)).toEqual(levels);
        expect(await later(CARD.name, 3)).toEqual(levels);
    });

    test('that its AI multiplies in 8 bits is remembered, for this card', async () => {
        const engine = await makeEngine({ guard: finishes });
        const kept = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'ai', 'speeds.json'), 'utf8')).eight; } catch { return null; } };
        expect(engine.remaster.eight).toBe(false);
        engine.remaster.noteEight({ at: 0, of: 100 });
        expect(kept()).toBe(null);
        engine.remaster.noteEight({ at: 0, of: 100, eight: true });
        await until(() => kept() === true, 'kept');
        expect((await makeEngine()).remaster.eight).toBe(true);
        expect((await makeEngine({ card: { ...CARD, name: 'NVIDIA GeForce RTX 3080' } })).remaster.eight).toBe(false);
        // Should it not work any more, it gets the usual memory again.
        engine.remaster.noteEight({ at: 0, of: 100, eight: false });
        await until(() => kept() === false, 'taken back');
    });

    test('times from before frames were left out become shorter once', async () => {
        const file = path.join(dir, 'ai', 'speeds.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ card: CARD.name, levels: { standard: 10, ultra: 3 } }));
        const engine = await makeEngine();
        const { standard, ultra } = engine.remaster.speeds;
        expect(standard).toBeGreaterThan(11);
        expect(ultra).toBe(4.8);
        await engine.remaster.learn('ultra', 4.8);
        const next = await makeEngine();
        expect(next.remaster.speeds).toEqual({ standard, ultra });
        // Another card: nothing is known.
        const other = await makeEngine({ card: { ...CARD, name: 'Another' } });
        expect(other.remaster.speeds).toEqual({});
    });

    test('goes on while something is watched, and begins then, too', async () => {
        const seen = [];
        const engine = await makeEngine({ guard: untilStopped(seen) });
        await engine.remaster.request(engine.find(ID), 'standard');
        await until(() => now(engine).percent === 25, 'a quarter');
        expect(now(engine).secondsLeft).toBe(120);
        // Another film, or this one.
        for (const playing of [{ streaming: true }, { id: ID, streaming: false }]) {
            engine.setPlaying(playing);
            skew += 30000;
            engine.setPlaying(playing);
            expect(now(engine)).toMatchObject({ status: 'working', percent: 25 });
        }
        expect(seen).toHaveLength(1);
        await engine.remaster.cancel(engine.find(ID), 'standard');
        await engine.remaster.request(engine.find(ID), 'quick');
        await until(() => seen.length === 2, 'begins');
        expect(now(engine).status).toBe('working');
    });

    test('one that an older Neo had stopped for a film goes on at once', async () => {
        const seen = [];
        const engine = await makeEngine({ items: [item({ remaster: { level: 'standard', sound: false, status: 'waiting', reason: 'watching', done: 1200, total: 2400, file: null, made: null, size: 0 } })], guard: untilStopped(seen) });
        expect(engine.find(ID).remasters[0].reason).not.toBe('watching');
        engine.tick();
        await until(() => seen.length === 1, 'goes on');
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
            await until(() => engine.remaster.job === null, 'tidied up');
            // Another one may follow; then it may sleep.
            engine.tick();
            expect(awake).toEqual([true]);
            skew += 11000;
            engine.tick();
            expect(awake).toEqual([true, false]);
        });

        test('but not while it is paused, and not after Neo ended', async () => {
            const engine = await makeEngine({ guard: untilStopped([]), remaster: { keepAwake } });
            engine.tick();
            expect(awake).toEqual([]);
            await engine.remaster.request(engine.find(ID), 'standard');
            await until(() => now(engine).percent === 25, 'a quarter');
            await engine.remaster.pause(engine.find(ID));
            skew += 11000;
            engine.tick();
            expect(awake).toEqual([true, false]);
            await engine.remaster.resume(engine.find(ID));
            await until(() => awake.length === 3, 'goes on');
            await engine.stop();
            expect(awake).toEqual([true, false, true, false]);
        });

        test('through a short break, but not for ever while nothing gets any further', async () => {
            for (const code of ['hot', 'memory', 'crashed', 'running']) {
                awake.length = 0;
                fs.rmSync(path.join(dir, 'data'), { recursive: true, force: true });
                const engine = await makeEngine({ guard: fails(code), remaster: { keepAwake } });
                engine.remaster.engine.log = () => { /* not here */ };
                await engine.remaster.request(engine.find(ID), 'best');
                await until(() => now(engine).status === 'waiting' && engine.remaster.job === null, code);
                skew += 25000;
                engine.remaster.keepAwake();
                expect([code, awake]).toEqual([code, [true]]);
                skew += 31 * 60000;
                now(engine);
                engine.remaster.all()[0].remaster.retryAt = engine.now() + 60000;
                engine.remaster.keepAwake();
                skew += 11000;
                engine.remaster.keepAwake();
                expect([code, awake]).toEqual([code, [true, false]]);
                await engine.stop();
            }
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

    describe('at several levels', () => {
        test('each is a film of its own, played and deleted by itself, and the best one plays by default', async () => {
            const engine = await makeEngine({ guard: finishes });
            for (const level of ['best', 'quick']) await engine.remaster.request(engine.find(ID), level);
            await until(() => ['best', 'quick'].every((level) => now(engine, level).status === 'done'), 'both done');
            fs.writeFileSync(made('Best'), 'the best one');
            fs.writeFileSync(made('Quick'), 'the quick one');
            expect(usedBytes(engine.items)).toBe(2000);

            const server = createServer({ engine, secret: 's', port: 0 });
            const port = await server.listen();
            const ask = (method, address, body) => fetch(`http://127.0.0.1:${port}/${address}`, { method, headers: { 'x-neo-secret': 's' }, body: body && JSON.stringify(body) }).then((response) => response.json());
            const read = (stream) => fetch(stream.url).then((response) => response.text());
            const { play, playOriginal, remasters } = (await ask('GET', 'api/state')).items[0];
            // Listed in the order of the levels, whichever was asked for first.
            expect(remasters.map(({ level }) => level)).toEqual(['quick', 'best']);
            expect(await Promise.all(remasters.map((remaster) => read(remaster.play)))).toEqual(['the quick one', 'the best one']);
            expect(remasters.map((remaster) => remaster.play.name)).toEqual(['Enhanced Quick', 'Enhanced Best']);
            expect(await read(play)).toBe('the best one');
            expect((await read(playOriginal)).length).toBe(1000);
            // Without internet all three are offered, the best one first.
            const { streams } = await ask('GET', `offline/${engine.libraryToken}/stream/movie/tt1.json`);
            expect(streams.map(({ name }) => name)).toEqual(['Enhanced Best', 'Enhanced Quick', 'Downloaded']);

            const after = await ask('POST', `api/items/${ID}/remaster-remove`, { level: 'best' });
            expect(after.items[0].remasters.map(({ level }) => level)).toEqual(['quick']);
            expect(await read(after.items[0].play)).toBe('the quick one');
            expect([made('Best'), made('Quick'), film()].map((file) => fs.existsSync(file))).toEqual([false, true, true]);
            await server.close();
        });

        test('they are made one after the other, each paused and gone on with by itself', async () => {
            const seen = [];
            const engine = await makeEngine({ guard: untilStopped(seen) });
            const levelOf = (jobFile) => JSON.parse(fs.readFileSync(jobFile, 'utf8')).level;
            await engine.remaster.request(engine.find(ID), 'standard');
            await engine.remaster.request(engine.find(ID), 'ultra');
            await until(() => now(engine, 'standard').percent === 25, 'a quarter');
            expect(now(engine, 'ultra')).toMatchObject({ status: 'waiting', reason: null, percent: 0 });
            expect(engine.summary()).toMatchObject({ active: 2, percent: 25 });
            await engine.remaster.pause(engine.find(ID), 'standard');
            await until(() => now(engine, 'ultra').percent === 25, 'the other one');
            expect(now(engine, 'standard')).toMatchObject({ status: 'paused', percent: 25 });
            expect(seen.map(levelOf)).toEqual(['standard', 'ultra']);
            expect(path.dirname(seen[0])).not.toBe(path.dirname(seen[1]));
            // Resumed, it waits for its turn.
            await engine.remaster.resume(engine.find(ID), 'standard');
            expect(now(engine, 'standard').status).toBe('waiting');
            expect(now(engine, 'ultra').status).toBe('working');
            // Cancelled, the other one keeps all that it has.
            await engine.remaster.cancel(engine.find(ID), 'ultra');
            await until(() => seen.length === 3, 'the first again');
            expect(seen[2]).toBe(seen[0]);
            expect(engine.state().items[0].remasters).toHaveLength(1);
        });

        test('one that is under way is left alone by asking for another', async () => {
            const seen = [];
            const engine = await makeEngine({ guard: untilStopped(seen) });
            await engine.remaster.request(engine.find(ID), 'best');
            await until(() => seen.length === 1, 'under way');
            await engine.remaster.request(engine.find(ID), 'quick', true);
            expect(now(engine, 'best')).toMatchObject({ status: 'working', sound: false });
            expect(now(engine, 'quick')).toMatchObject({ status: 'waiting', sound: true });
            expect(seen).toHaveLength(1);
        });

        test('a film added just now can be asked for at two levels right away', async () => {
            const engine = await makeEngine({ guard: finishes });
            const { id } = await engine.add({ type: 'movie', metaId: 'tt2', videoId: 'tt2', name: 'Another', year: '2013', stream: { name: 'x', infoHash: 'c'.repeat(40), fileIdx: 0 }, addon: { id: 'x', name: 'x' } });
            expect(engine.state().items.find((other) => other.id === id).remasters).toEqual([]);
            await engine.remaster.request(engine.find(id), 'best');
            await engine.remaster.request(engine.find(id), 'quick');
            expect(engine.state().items.find((other) => other.id === id).remasters.map(({ level, status }) => [level, status])).toEqual([['quick', 'waiting'], ['best', 'waiting']]);
            expect(engine.summary()).toMatchObject({ keepRunning: true, text: 'Downloading a film to enhance, 0%' });
            await engine.remove(id);
            expect(engine.items).toHaveLength(1);
        });

        test('without saying which, nothing is done to either', async () => {
            const engine = await makeEngine({ guard: finishes });
            for (const level of ['best', 'quick']) await engine.remaster.request(engine.find(ID), level);
            await until(() => ['best', 'quick'].every((level) => now(engine, level).status === 'done'), 'both done');
            await expect(engine.remaster.cancel(engine.find(ID))).rejects.toMatchObject({ code: 'bad-request' });
            expect(engine.state().items[0].remasters).toHaveLength(2);
        });

        test('one deleted by hand is gone from the list, the other stays', async () => {
            const engine = await makeEngine({ guard: finishes });
            for (const level of ['best', 'quick']) await engine.remaster.request(engine.find(ID), level);
            await until(() => ['best', 'quick'].every((level) => now(engine, level).status === 'done'), 'both done');
            fs.unlinkSync(made('Quick'));
            await engine.checkFiles();
            expect(engine.state().items[0].remasters.map(({ level }) => level)).toEqual(['best']);
        });

        test('all of them are deleted with the film', async () => {
            const engine = await makeEngine({ guard: finishes });
            for (const level of ['best', 'quick']) await engine.remaster.request(engine.find(ID), level);
            await until(() => ['best', 'quick'].every((level) => now(engine, level).status === 'done'), 'both done');
            await engine.remove(ID);
            expect(fs.existsSync(films()) ? fs.readdirSync(films()) : []).toEqual([]);
        });
    });

    describe('of a clean film, which is only made larger', () => {
        const LARGE = { ...ABOUT, width: 3840, height: 1600, from: { width: 1920, height: 800 }, need: 0 };
        const large = { remaster: { study: async () => { throw new Error('looked at as a cam'); }, plan: async () => LARGE }, installed: ['relay', 'detail', 'upscaler'] };
        const levelOf = (jobFile) => JSON.parse(fs.readFileSync(jobFile, 'utf8')).level;

        test('is looked at in its own way, keeps its sound, and is called 4K', async () => {
            const jobs = [];
            const joined = [];
            const engine = await makeEngine({ ...large, joined, guard: (jobFile, ...rest) => { jobs.push(JSON.parse(fs.readFileSync(jobFile, 'utf8'))); return finishes(jobFile, ...rest); } });
            await engine.remaster.request(engine.find(ID), 'uhd', true);
            await until(() => now(engine).status === 'done', 'done');
            expect(jobs).toHaveLength(1);
            expect(jobs[0]).toMatchObject({ level: 'uhd', width: 3840, height: 1600, from: { width: 1920, height: 800 }, need: 0, study: null, upscaler: path.join(dir, 'ai', 'models', 'nvidia') });
            expect(now(engine)).toMatchObject({ level: 'uhd', sound: false, ready: true });
            expect(joined[0]).not.toContain('sound.mka');
            expect(fs.existsSync(made('4K'))).toBe(true);
            // Asked for again, there is nothing to do.
            await engine.remaster.request(engine.find(ID), 'uhd', true);
            expect(now(engine).status).toBe('done');
        });

        test('what takes all night steps aside for it, and goes on after it', async () => {
            const seen = [];
            let end = null;
            const engine = await makeEngine({ ...large, remaster: { ...large.remaster, study: async () => ABOUT }, guard: (jobFile, ...rest) => {
                seen.push(levelOf(jobFile));
                return levelOf(jobFile) === 'uhd' ? new Promise((resolve) => { end = () => resolve(finishes(jobFile, ...rest)); }) : untilStopped([])(jobFile, ...rest);
            } });
            await engine.remaster.request(engine.find(ID), 'best');
            await until(() => now(engine, 'best').percent === 25, 'a quarter');
            await engine.remaster.request(engine.find(ID), 'uhd');
            await until(() => end !== null, 'its turn');
            expect(now(engine, 'best')).toMatchObject({ status: 'waiting', percent: 25 });
            engine.tick();
            end();
            await until(() => now(engine, 'uhd').status === 'done' && seen.length === 3, 'goes on');
            expect(seen).toEqual(['best', 'uhd', 'best']);
        });

        test('but not while somebody watches that, and not for one that can’t begin', async () => {
            const seen = [];
            const engine = await makeEngine({ ...large, remaster: { ...large.remaster, study: async () => ABOUT }, guard: (jobFile, ...rest) => { seen.push(levelOf(jobFile)); return untilStopped([])(jobFile, ...rest); } });
            await engine.remaster.request(engine.find(ID), 'best');
            await until(() => now(engine, 'best').percent === 25, 'a quarter');
            engine.remaster.isWatched = () => true;
            await engine.remaster.request(engine.find(ID), 'uhd');
            engine.tick();
            expect(now(engine, 'best').status).toBe('working');
            engine.remaster.isWatched = () => false;
            engine.remaster.set(engine.find(ID).remasters.find(({ level }) => level === 'uhd'), 'waiting', 'memory', engine.now() + 60000);
            engine.tick();
            expect(now(engine, 'best').status).toBe('working');
            expect(seen).toEqual(['best']);
        });

        test('one that found no room when it was its turn doesn’t interrupt the other again and again', async () => {
            const seen = [];
            const engine = await makeEngine({ ...large, remaster: { ...large.remaster, study: async () => ABOUT }, guard: (jobFile, ...rest) => {
                seen.push(levelOf(jobFile));
                return levelOf(jobFile) === 'uhd' ? fails('memory', { short: { ram: 1 } })() : untilStopped([])(jobFile, ...rest);
            } });
            await engine.remaster.request(engine.find(ID), 'best');
            await until(() => now(engine, 'best').percent === 25, 'a quarter');
            await engine.remaster.request(engine.find(ID), 'uhd');
            await until(() => seen.length === 3, 'goes on');
            for (let i = 0; i < 3; i++) {
                skew += 61000;
                engine.tick();
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            expect(seen).toEqual(['best', 'uhd', 'best']);
            expect(now(engine, 'best').status).toBe('working');
            // Its turn comes when that is done, or paused.
            engine.remaster.guard = (jobFile, ...rest) => { seen.push(levelOf(jobFile)); return finishes(jobFile, ...rest); };
            await engine.remaster.pause(engine.find(ID), 'best');
            await until(() => now(engine, 'uhd').status === 'done', 'done after all');
        });

        test('a drive that fills up meanwhile stops it, and what is there tells how much more it needs', async () => {
            const engine = await makeEngine({ ...large, guard: (jobFile, job, onLine) => {
                const { work } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
                fs.writeFileSync(path.join(work, '00000.mkv'), Buffer.alloc(4000));
                fs.writeFileSync(path.join(work, 'pieces.json'), JSON.stringify({ frames: [1200] }));
                const running = untilStopped([])(jobFile, job, onLine);
                onLine({ at: 1300, kept: 1200, of: 2400, fps: 20 });
                return running;
            } });
            const job = engine.find(ID);
            let free = 1000 * GB;
            engine.freeSpace = async () => free;
            free = 100 * GB;
            const asked = engine.remaster.requireSpace.bind(engine.remaster);
            const enough = (pieces, bytes) => { free = bytes; return asked({ item: job, remaster: job.remasters[0] }, { ...LARGE, seconds: 7200, frames: 2400 }, path.join(dir, 'ai', 'work', `${ID}-uhd`), pieces).then(() => true, ({ code }) => code); };
            await engine.remaster.request(job, 'uhd');
            await until(() => now(engine).percent > 50, 'half of it');
            // Two hours, by rule of thumb, or by the half that is there: 4000 bytes.
            expect([await enough([], 40 * GB), await enough([], 60 * GB)]).toEqual(['space', true]);
            expect([await enough([1200], 6 * GB), await enough([1200], 7.1 * GB)]).toEqual(['space', true]);
            free = 2 * GB;
            engine.remaster.job.kept = 0;
            await engine.remaster.watchSpace(engine.remaster.job, dir);
            await until(() => now(engine).status === 'waiting', 'stopped');
            expect(now(engine)).toMatchObject({ reason: 'space', percent: 54 });
            expect(text.statusText(now(engine), { status: 'done' }, engine.state().remaster)).toBe('Waiting for space on the drive (54%)');
        });

        test('how long it takes has nothing to do with the others', async () => {
            const engine = await makeEngine();
            expect(engine.state().remaster.speeds).toBe(null);
            engine.remaster.speeds = { uhd: 30 };
            expect(engine.state().remaster.speeds).toEqual({ uhd: 30 });
            engine.remaster.speeds = { standard: 20 };
            expect(engine.state().remaster.speeds.uhd).toBeUndefined();
            expect(engine.state().remaster.speeds.best).toBeGreaterThan(0);
        });

        test('one that is 4K already says so and is not tried again', async () => {
            const { StudyError } = require('../downloads/study');
            const engine = await makeEngine({ ...large, remaster: { plan: async () => { throw new StudyError('sharp'); } }, guard: finishes });
            await engine.remaster.request(engine.find(ID), 'uhd');
            await until(() => now(engine).status === 'error', 'said so');
            expect(text.statusText(now(engine), { status: 'done' }, null)).toBe('This copy is as good as 4K already');
        });
    });

    describe('begun by a Neo that knew one level a film', () => {
        // As it was saved: one `remaster`, and its work in a folder named after the film alone.
        const saved = { level: 'standard', sound: true, status: 'waiting', reason: 'busy', done: 1200, total: 2400, file: null, made: null, size: 0, attempt: 0, retryAt: null, short: null };
        const folder = () => path.join(dir, 'ai', 'work', ID);
        const begun = () => {
            const { size, mtimeMs } = fs.statSync(film());
            fs.mkdirSync(folder(), { recursive: true });
            const job = { ...ABOUT, same: { version: 2, level: 'standard', size, changed: Math.round(mtimeMs) }, input: film(), level: 'standard', work: folder(), ffmpeg: 'x', weights: {} };
            fs.writeFileSync(path.join(folder(), 'job.json'), JSON.stringify(job));
            fs.writeFileSync(path.join(folder(), 'pieces.json'), JSON.stringify({ frames: [1200], whole: false }));
            fs.writeFileSync(path.join(folder(), '00000.mkv'), 'half of it');
            fs.writeFileSync(path.join(folder(), 'sound.mka'), 'cleaned');
        };

        test('it goes on from where it was', async () => {
            fs.mkdirSync(path.dirname(film()), { recursive: true });
            fs.writeFileSync(film(), Buffer.alloc(1000, 1));
            begun();
            const jobs = [];
            const engine = await makeEngine({
                items: [item({ remaster: saved })],
                guard: (jobFile, job, onLine) => {
                    jobs.push([jobFile, fs.readFileSync(path.join(folder(), '00000.mkv'), 'utf8')]);
                    return finishes(jobFile, job, onLine);
                },
            });
            expect(now(engine)).toMatchObject({ level: 'standard', sound: true, status: 'waiting', percent: 50 });
            engine.tick();
            await until(() => now(engine).status === 'done', 'done');
            // The picture only: its sound was cleaned before.
            expect(jobs).toEqual([[path.join(folder(), 'job.json'), 'half of it']]);
            expect(fs.existsSync(made())).toBe(true);
            await until(() => !fs.existsSync(folder()), 'tidied up');
        });

        test('also after another start, and beside another level', async () => {
            fs.mkdirSync(path.dirname(film()), { recursive: true });
            fs.writeFileSync(film(), Buffer.alloc(1000, 1));
            begun();
            const first = await makeEngine({ items: [item({ remaster: { ...saved, status: 'paused', reason: null } })], guard: untilStopped([]) });
            await first.remaster.request(first.find(ID), 'quick');
            await until(() => now(first, 'quick').percent === 25, 'the other one');
            await first.stop();
            const second = await makeEngine({ items: null, guard: finishes });
            expect(now(second, 'standard')).toMatchObject({ status: 'paused', percent: 50 });
            expect(fs.readFileSync(path.join(folder(), '00000.mkv'), 'utf8')).toBe('half of it');
            await second.remaster.cancel(second.find(ID), 'standard');
            expect(fs.existsSync(folder())).toBe(false);
        });

        test('a finished one keeps its file and still plays', async () => {
            fs.mkdirSync(path.dirname(film()), { recursive: true });
            const file = path.join('Film (2012)', 'Film (2012) [Remastered].mkv');
            fs.writeFileSync(path.join(films(), file), 'made before');
            const engine = await makeEngine({ items: [item({ remaster: { ...saved, status: 'done', reason: null, done: 2400, file, made: { sound: true }, size: 11 } })], guard: finishes });
            const server = createServer({ engine, secret: 's', port: 0 });
            const port = await server.listen();
            const { play } = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-neo-secret': 's' } }).then((response) => response.json()).then(({ items: [first] }) => first);
            expect(play.url).toContain('/remastered/');
            expect(await fetch(play.url).then((response) => response.text())).toBe('made before');
            await server.close();
            await engine.remaster.cancel(engine.find(ID), 'standard');
            expect(fs.existsSync(path.join(films(), file))).toBe(false);
        });
    });

    test('a sound cleaned by an older Neo can be cleaned again, and only that is done', async () => {
        const file = path.join('Film (2012)', 'Film (2012) [Enhanced Standard].mkv');
        fs.mkdirSync(path.dirname(film()), { recursive: true });
        fs.writeFileSync(path.join(films(), file), 'hours of work');
        const tasks = [];
        const joined = [];
        const engine = await makeEngine({
            joined,
            items: [item({ remasters: [{ level: 'standard', sound: true, status: 'done', reason: null, done: 2400, total: 2400, file, made: { sound: true }, size: 11 }] })],
            guard: (jobFile, job, onLine) => { tasks.push(JSON.parse(fs.readFileSync(jobFile, 'utf8')).task); return finishes(jobFile, job, onLine); },
        });
        expect(now(engine, 'standard')).toMatchObject({ status: 'done', sound: true, newerSound: true });
        await engine.remaster.request(engine.find(ID), 'standard', true);
        expect(now(engine, 'standard')).toMatchObject({ ready: true, newerSound: false });
        await until(() => now(engine, 'standard').status === 'done' && joined.length > 0, 'done again');
        expect(tasks).toEqual(['sound']);
        expect(joined[joined.length - 1].join(' ')).toContain('-i sound.mka');
        expect(now(engine, 'standard')).toMatchObject({ sound: true, newerSound: false });
        expect(engine.find(ID).remasters[0].made).toEqual({ sound: true, with: 2 });
        // Asked for once more there is nothing to do.
        await engine.remaster.request(engine.find(ID), 'standard', true);
        expect(now(engine, 'standard').status).toBe('done');
        expect(tasks).toHaveLength(1);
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
        expect(engine.summary()).toEqual({ active: 1, percent: 25, keepRunning: true, text: 'Enhancing, 25%' });
    });

    test('is not offered where it cannot work', async () => {
        const engine = await makeEngine({ card: null });
        expect(engine.state().remaster.unfit).toBe('no-card');
        await expect(engine.remaster.request(engine.find(ID), 'standard')).rejects.toMatchObject({ code: 'no-card' });
        await expect(engine.remaster.request(engine.find(ID), 'extreme')).rejects.toMatchObject({ code: 'bad-request' });
    });

    test('what is saved is checked before it is believed', () => {
        const good = { level: 'ultra', sound: true, status: 'working', reason: null, done: 5, total: 10, file: null, size: 0 };
        const read = (remasters) => readRemasters({ remasters }, ID, films());
        expect(read([good])).toEqual([expect.objectContaining({ level: 'ultra', sound: true, status: 'waiting', done: 5, work: `${ID}-ultra` })]);
        expect(read([{ ...good, level: 'x' }])).toEqual([]);
        expect(read([{ ...good, status: 'done' }])).toEqual([]);
        expect(read([{ ...good, status: 'done', file: '../../secret.mkv' }])).toEqual([]);
        expect(read(undefined)).toEqual([]);
        expect(read('x')).toEqual([]);
        // One a level, and only ever a folder of its own.
        expect(read([good, { ...good, done: 1 }, { ...good, level: 'best', work: '../..' }]).map(({ done, work }) => [done, work])).toEqual([[5, `${ID}-ultra`], [5, `${ID}-best`]]);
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
        expect(listed.filter(({ kind, for: part }) => kind === 'source' && part === 'detail').map(({ name }) => name).sort()).toEqual(sources.sort());
        // NVIDIA's comes from NVIDIA, and unwrap.py looks for it under that name.
        expect(listed.filter(({ for: part }) => part === 'upscaler').map(({ kind, name, url }) => [kind, url.startsWith(`https://pypi.nvidia.com/nvidia-vfx/${name}`)])).toEqual([['source', true]]);
        listed.forEach(({ url, size, sha256 }) => {
            expect(url).toMatch(/^https:\/\/(www\.python\.org|download\.pytorch\.org|download-r2\.pytorch\.org|files\.pythonhosted\.org|pypi\.nvidia\.com|huggingface\.co|dl\.fbaipublicfiles\.com)\//);
            expect(size).toBeGreaterThan(0);
            expect(sha256).toMatch(/^[0-9a-f]{64}$/);
        });
        // One version of the model, whatever is published later.
        listed.filter(({ url }) => url.includes('huggingface.co')).forEach(({ url }) => expect(url).toMatch(/\/resolve\/[0-9a-f]{40}\//));
    });
});

test('the launcher brings every file the engine needs', () => {
    const listed = fs.readFileSync(path.join(__dirname, '../downloads/launcher.rsp'), 'utf8').split(/\r?\n/).filter((line) => line.startsWith('/resource:')).map((line) => line.slice(10).split(','));
    listed.forEach(([file]) => expect(fs.existsSync(path.join(__dirname, '..', file))).toBe(true));
    const names = listed.map(([, name]) => name.replace('downloads.', ''));
    const ai = (folder) => fs.readdirSync(path.join(__dirname, '../downloads', folder), { withFileTypes: true })
        .filter(({ name }) => name !== '__pycache__')
        .flatMap((entry) => (entry.isDirectory() ? ai(`${folder}/${entry.name}`) : `${folder}/${entry.name}`));
    expect(names.filter((name) => name.startsWith('ai/')).sort()).toEqual(ai('ai').sort());
    // And whatever those require in turn.
    listed.filter(([file]) => file.endsWith('.js')).forEach(([file]) => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        Array.from(source.matchAll(/require\('(?:\.\/)?([\w/.]+)'\)/g), ([, name]) => name)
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

    test('a clean one is made larger to 4K, whatever its size and the shape of its pixels', () => {
        const to = (width, height, shape) => { const size = largerSize({ width, height, sample_aspect_ratio: shape }); return size && [size.from.width, size.from.height, size.width, size.height]; };
        expect(to(1920, 1080, '1:1')).toEqual([1920, 1080, 3840, 2160]);
        expect(to(1920, 800)).toEqual([1920, 800, 3840, 1600]);
        expect(to(1280, 720, '0:1')).toEqual([1280, 720, 3840, 2160]);
        expect(to(1440, 1080, '4:3')).toEqual([1920, 1080, 3840, 2160]);
        // A DVD: at most four times as large.
        expect(to(720, 576, '64:45')).toEqual([1024, 576, 3840, 2160]);
        expect(to(720, 480, '8:9')).toEqual([720, 540, 2880, 2160]);
        expect(to(640, 272)).toEqual([640, 272, 2560, 1088]);
        expect(to(3840, 1600)).toBe(null);
        expect(to(3200, 1800)).toBe(null);
        expect(rateOf({ avg_frame_rate: '50/1' }, 61)).toEqual({ fps: '50', rate: 50 });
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

    test('until this PC was tried, its graphics card says about how long it takes', () => {
        const film = { seconds: 7200, type: 'movie' };
        const on = (name, speeds = null) => text.estimate('standard', film, speeds, { name: `NVIDIA GeForce ${name}` });
        const known = text.estimate('standard', film, null);
        expect(on('RTX 5070 Ti')).toBeCloseTo(known);
        expect(on('RTX 4060') / known).toBeCloseTo(2.9, 1);
        expect(on('RTX 4090')).toBeLessThan(known * 0.65);
        expect(on('RTX 5090')).toBeLessThan(on('RTX 4090'));
        // Its name is all of it: a Ti is another card, and one in a laptop, too.
        expect(on('RTX 4070 Ti SUPER')).toBeLessThan(on('RTX 4070 Ti'));
        expect(on('RTX 4090 Laptop GPU')).toBeGreaterThan(on('RTX 4090') * 1.9);
        expect(text.estimateSound(film, null, { name: 'NVIDIA GeForce RTX 3060' })).toBeGreaterThan(3 * text.estimateSound(film, null));
        // An older one takes longer for Best than its size says.
        const best = (name) => text.estimate('best', film, null, { name: `NVIDIA GeForce ${name}` }) / on(name);
        expect(best('RTX 3080')).toBeGreaterThan(best('RTX 4070') * 1.4);
        // The same card with less memory takes longer.
        const memory = (gigabytes) => text.estimate('standard', film, null, { name: 'NVIDIA GeForce RTX 5060 Ti', memory: gigabytes });
        expect(memory(8)).toBeGreaterThan(memory(16) * 1.1);
        // One nobody knows yet is taken for that one; what was measured counts for more.
        expect(on('RTX 7090')).toBeCloseTo(known);
        expect(on('RTX 4060', { standard: 30 })).toBeCloseTo(7200 * 24 * 0.77 / 30);
        expect(text.basisText(null, { name: 'NVIDIA GeForce RTX 4070 Laptop GPU' })).toBe('estimated for your RTX 4070 Laptop until Neo has tried it');
        expect(text.basisText(null, { name: 'NVIDIA GeForce RTX 7090' })).toBe('rough until Neo has tried your graphics card');
        expect(text.basisText({ standard: 30 }, CARD)).toBe('for your graphics card');
    });

    test('4K has a time once this PC has tried it, and a name of its own', () => {
        const film = { seconds: 7200, type: 'movie' };
        expect(text.estimate('uhd', film, null)).toBe(null);
        expect(text.estimate('uhd', film, { standard: 14 })).toBe(null);
        expect(text.estimate('uhd', film, { uhd: 40 })).toBeCloseTo(7200 * 24 * 0.77 / 40);
        expect([text.levelName('uhd'), text.levelName('best')]).toEqual(['4K', 'Best']);
        expect(text.statusText({ level: 'uhd', status: 'working', reason: null, percent: 34 }, { status: 'done' }, null)).toBe('Upscaling, 34%');
        expect(text.canUpscale({ setup: { needs: { quick: 0 } } })).toBe(false);
        expect(text.canUpscale({ setup: { needs: { quick: 0, uhd: 0 } } })).toBe(true);
    });

    test('without a length it is that of a usual film or episode', () => {
        expect(text.estimate('best', { seconds: null, type: 'series' }, null)).toBe(text.estimate('best', { seconds: 2700, type: 'series' }, null));
        expect(text.usual('series').name).toBe('a 45-minute episode');
        expect(text.usual('movie').name).toBe('a two-hour film');
    });

    test('how far its bar is', () => {
        const engine = (running) => ({ setup: { running, size: 100, received: 25 } });
        const here = { status: 'done' };
        const remaster = { status: 'working', reason: null, percent: 60, soundPercent: null };
        expect(text.progressOf(remaster, here, engine(false))).toBe(60);
        // The AI is being fetched for another film.
        expect(text.progressOf(remaster, here, engine(true))).toBe(60);
        expect(text.progressOf({ ...remaster, status: 'waiting' }, here, engine(true))).toBe(25);
        // Its own is there: another level's is on its way.
        expect(text.progressOf({ ...remaster, status: 'waiting', needsAi: false }, here, engine(true))).toBe(60);
        expect(text.progressOf({ ...remaster, reason: 'sound', soundPercent: 40 }, here, engine(false))).toBe(40);
        // The film comes first.
        expect(text.progressOf({ ...remaster, status: 'waiting', percent: 0 }, { status: 'downloading', size: 200, received: 50 }, engine(true))).toBe(25);
        expect(text.progressOf({ ...remaster, status: 'waiting', percent: 0 }, { status: 'queued', size: null, received: 0 }, engine(false))).toBe(0);
    });

    test('the levels of a film, also from a Neo that knew only one', () => {
        const play = { url: 'x' };
        const several = [{ level: 'quick', play }, { level: 'best', play: null }];
        expect(text.levelsOf({ remasters: several })).toBe(several);
        expect(text.levelsOf({ remaster: null, play })).toEqual([]);
        expect(text.levelsOf({ remaster: { level: 'best', ready: true }, play })).toEqual([{ level: 'best', ready: true, play }]);
        expect(text.levelsOf({ remaster: { level: 'best', ready: false }, play })).toEqual([{ level: 'best', ready: false, play: null }]);
        expect(text.levelsOf(null)).toEqual([]);
        // That one would throw away what there is for another level.
        expect(text.mustRestart({ several: true }, several)).toBe(false);
        expect(text.mustRestart({}, several)).toBe(true);
        expect(text.mustRestart({}, [])).toBe(false);
    });

    test('whether cancelling throws work away', () => {
        expect(text.hasWork({ status: 'paused', ready: false, percent: 63 })).toBe(true);
        expect(text.hasWork({ status: 'waiting', ready: false, percent: 0 })).toBe(false);
        expect(text.hasWork({ status: 'working', ready: true, percent: 0 })).toBe(false);
    });

    test('where it is', () => {
        const engine = { setup: { running: false, failure: null, size: 13e9, received: 0 }, testing: null };
        const at = (remaster, film = { status: 'done' }) => text.statusText({ level: 'standard', reason: null, percent: 0, missing: null, ...remaster }, film, engine);
        expect(at({ status: 'waiting' }, { status: 'downloading', size: 200, received: 50 })).toBe('Downloading the film, 25%');
        expect(at({ status: 'waiting' }, { status: 'paused' })).toBe('Waiting: the film’s download is paused');
        expect(at({ status: 'waiting' }, { status: 'error' })).toBe('Waiting: the film couldn’t be downloaded');
        expect(at({ status: 'waiting' }, { status: 'queued' })).toBe('Waiting for the film to download');
        expect(at({ status: 'working', percent: 34 })).toBe('Enhancing, 34%');
        expect(at({ status: 'waiting' })).toBe('Waiting for its turn');
        expect(at({ status: 'waiting', percent: 34 })).toBe('Waiting for its turn, 34%');
        expect(at({ status: 'waiting', reason: 'watching', percent: 34 })).toBe('Paused while you watch (34%)');
        expect(at({ status: 'waiting', reason: 'soon', percent: 34 })).toBe('Goes on in a moment (34%)');
        expect(at({ status: 'waiting', reason: 'soon' })).toBe('Starts in a moment');
        expect(at({ status: 'waiting', reason: 'memory', missing: 2.2 })).toBe('Waiting for memory: close a few apps (about 3 GB short)');
        expect(at({ status: 'done', ready: true })).toBe('Ready to play');
        expect(at({ status: 'waiting', reason: 'playing' })).toBe('Goes on once you close the film');
        // Only its sound is changed.
        expect(at({ status: 'working', reason: 'sound', soundPercent: 40, ready: true })).toBe('Cleaning the sound, 40%');
        engine.setup.running = true;
        engine.setup.received = 3221225472;
        expect(at({ status: 'waiting' })).toBe('Downloading the AI, 3 GB of 12.1 GB');
        expect(at({ status: 'waiting', needsAi: true })).toBe('Downloading the AI, 3 GB of 12.1 GB');
        expect(at({ status: 'waiting', needsAi: false, percent: 74 })).toBe('Waiting for its turn, 74%');
        engine.setup = { running: false, failure: 'connection' };
        expect(text.setupFailed({ status: 'waiting', needsAi: true }, engine)).toBe(true);
        expect(text.setupFailed({ status: 'waiting' }, engine)).toBe(true);
        expect(text.setupFailed({ status: 'waiting', needsAi: false }, engine)).toBe(false);
        expect(text.setupFailed({ status: 'paused', needsAi: true }, engine)).toBe(false);
        engine.testing = { step: 1, steps: 2 };
        expect(at({ status: 'waiting', needsAi: false, percent: 74 })).toBe('Trying the AI out on this PC, 1 of 2');
        // Finished, but there is no stream of it.
        expect(at({ status: 'done', ready: true, play: { url: 'x' } })).toBe('Ready to play');
        expect(at({ status: 'done', ready: true, play: null }, { status: 'done', missing: 'drive' })).toBe('Its drive isn’t connected');
        expect(at({ status: 'done', ready: true, play: null }, { status: 'done', missing: 'file' })).toContain('is gone');
        expect(at({ status: 'done', ready: true, play: null }, { status: 'downloading', size: 2, received: 1 })).toContain('downloaded again');
    });
});

// Remaster: a poor copy that is on this PC, turned into a truly better picture
// by an AI on the graphics card. It takes hours, so it is a job of its own next
// to the downloads: one at a time, in pieces, stopped and gone on with at any
// moment. It goes on while something is watched: the graphics card serves the
// player first, and no frame came late in 4K. ai/guard.py runs it and keeps the
// PC safe; this keeps the queue, looks at the film first (study.js), has its
// sound cleaned if that was asked for (ai/sound.py), and joins the finished
// pieces with both sounds and the film's subtitles. Before that it can be
// watched already, as far as it is (growing.js).
//
// One level is for clean films: it only makes them larger, up to 4K (UPSCALE).
//
// A film can be done at several levels: each is a job and a file of its own,
// kept with the download it is about (`item.remasters`, in the order asked for):
//   { level, sound, status, reason, done, total, file, made, size, attempt, work }

const { spawn, execFile } = require('child_process');
const fsp = require('fs/promises');
const path = require('path');
const readline = require('readline');
const { AiSetup } = require('./aiSetup');
const { studyFile, planUpscale, probe, StudyError } = require('./study');
const { GrowingFilm, PART_SECONDS, HEAD_MS } = require('./growing');
const policy = require('./policy');

// Each level's speed against the default one's, for a PC where only that is known,
// and the part of the AI it needs (ai/setup.json).
const LEVELS = { quick: 1.6, standard: 1, best: 0.43, ultra: 0.25 };
const PART = { quick: 'relay', standard: 'relay', best: 'detail', ultra: 'detail' };
const DEFAULT_LEVEL = 'standard';
// A clean film made larger (ai/upscale.py): another thing than all of these, so
// its speed says nothing about theirs. It is last, and of several what plays first.
const UPSCALE = 'uhd';
LEVELS[UPSCALE] = null;
PART[UPSCALE] = 'upscaler';
const STATUSES = ['waiting', 'working', 'paused', 'error', 'done'];

// The least card this can be done on, and the oldest driver its libraries take.
const LEAST_CARD_GB = 8;
const LEAST_DRIVER = 570;

// How long to wait before another try, by what stood in the way.
const RETRY_MS = { memory: 60000, busy: 45000, hot: 120000, battery: 60000, running: 60000, space: 300000, playing: 1000 };
const CRASH_RETRY_MS = 30000;
const MOST_CRASHES = 3; // in a row, without a finished piece in between
const AWAKE_MS = 10000; // after the last step: another film may follow
// What passes by itself, and how long the PC is kept awake for it without
// getting any further: a shortage of memory may last all night.
const PASSING = ['hot', 'again', 'running', 'memory'];
const PASSING_MS = 30 * 60 * 1000;
// What one in 4K may have met when it was its turn: nothing steps aside for it a
// second time, or it would again at every try, and lose its start each time.
const MET = ['memory', 'space', 'hot', 'again'];
// Bytes a second of the finished film, for looking whether it fits. Generous.
const SIZE_PER_SECOND = { quick: 1300000, standard: 1300000, best: 1900000, ultra: 1900000 };
SIZE_PER_SECOND[UPSCALE] = 5000000; // a little more still with much grain (worker.py's limit)
// From this much of a film on, its pieces tell better how large it gets.
const TELLING = 0.05;
// With less than this left on the drive it stops, until there is more.
const LEAST_ROOM = 3 * policy.GB;
// The picture that and the speeds are counted for.
const FULL = 1920 * 1080;
const fullOf = (level) => (level === UPSCALE ? 4 * FULL : FULL);
// How the sound is cleaned (ai/sound.py): 2 since it is even in volume, too. A
// film finished with less can have it done again.
const SOUND_MADE = 2;
// The sound on its way: four files of plain numbers.
const SOUND_PER_SECOND = 600000;
// The film's own sound and subtitles, for watching it before it is finished.
const BESIDE_PER_SECOND = 400000;
const JOIN_MS = 60 * 60 * 1000;
const SUBTITLES = 'subtitles.mks';
const JOB_VERSION = 2; // pieces of an older worker are not joined with new ones
// A moving picture with a cut every 3.5 seconds, as a film has: each takes time.
// Soft shapes that drift, and now and then too much noise to follow them: as many frames
// can be left out (ai/between.py) as in a film, three in ten.
const TEST = {
    seconds: 11, most: 252,
    picture: 'mandelbrot=size=1920x1080:rate=24:maxiter=300:start_scale=2:end_scale=2,gblur=sigma=8,scroll=h=0.002:v=0.001,negate=enable=\'between(t,3.5,7)\',' +
        'noise=alls=12:allf=t,noise=alls=60:allf=t:enable=\'gt(mod(t,3.5),2.1)\'',
};
// How fast Best is depends on how much moves: it is worked out from Ultra, which always does the same.
const TESTED = ['quick', 'standard', 'ultra', UPSCALE];
// Times taken before the AI left frames out (ai/between.py, 2026-12-31) are turned
// into those of now, until the next film shows them.
const SPEEDS_MADE = 3;
// And from before Best and Ultra did their large products in 8 bits (ai/kernels/eight.py),
// which needs an RTX 40 or later.
const FASTER_SINCE = [
    { made: 2, quick: 1.3, standard: 1.25 },
    { made: 3, card: /RTX [4-9]0\d0/, best: 1.5, ultra: 1.6 },
];
const TEST_TRIES = 4;
const TEST_RETRY_MS = 8000; // the memory of the one before takes a moment to come back
// For telling when a film can be watched: how long the AI takes to start,
// seconds of sound cleaned in one, and how many frames more than needed there
// are when a piece is finished.
const START_SECONDS = 40;
const SOUND_SPEED = 12;
const PIECE_MORE = 300;
// Players close and open the file again: not before this is it left for good.
const LEFT_MS = 30000;

const sleep = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});
const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);

class RemasterError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

const nameOf = (level) => (level === UPSCALE ? '4K' : level[0].toUpperCase() + level.slice(1));
const folderFor = (id, level) => `${id}-${level}`;
const inOrder = (remasters) => Object.keys(LEVELS).flatMap((level) => remasters.filter((remaster) => remaster.level === level));

/**
 * The one of them that a Neo from before there could be several is told about,
 * should it ever be started again: it clears away the work of whatever it
 * doesn't know. The one whose folder it would use comes first.
 */
const forOlder = ({ id, remasters }) => remasters.find(({ work }) => work === id) || remasters.find(({ made }) => made !== null) || remasters[0] || null;

/**
 * What a saved download was asked for. Before there could be several levels it
 * had one `remaster`, whose work lies in a folder with the download's own name:
 * that goes on where it is.
 */
function readRemasters(raw, id, root) {
    const list = Array.isArray(raw.remasters) ? raw.remasters : raw.remaster ? [{ ...raw.remaster, work: id }] : [];
    const remasters = list.map((entry) => readRemaster(entry, id, root)).filter(Boolean);
    return remasters.filter(({ level }, index) => remasters.findIndex((other) => other.level === level) === index);
}

// One of them, checked field by field; null when it can't be trusted.
function readRemaster(raw, id, root) {
    if (!raw || typeof raw !== 'object' || !(raw.level in LEVELS) || !STATUSES.includes(raw.status)) return null;
    const file = typeof raw.file === 'string' && policy.videoExtension(raw.file) && policy.isInside(root, path.join(root, raw.file)) ? raw.file : null;
    if (raw.status === 'done' && file === null) return null;
    const made = file !== null && (raw.status === 'done' || Boolean(raw.made)) ? { sound: raw.made ? raw.made.sound === true : raw.sound === true, with: raw.made ? whole(raw.made.with) || 1 : 1 } : null;
    return {
        level: raw.level,
        sound: raw.sound === true,
        // It was running when everything stopped.
        status: raw.status === 'working' ? 'waiting' : raw.status,
        // Before 2026-12-30 it stopped for whatever was watched.
        reason: typeof raw.reason === 'string' && raw.reason !== 'watching' ? raw.reason.slice(0, 40) : null,
        done: whole(raw.done),
        total: whole(raw.total),
        file,
        // The finished film, and whether the sound in it is cleaned. It stays
        // and can be played while only its sound is changed.
        made,
        size: whole(raw.size),
        attempt: 0,
        work: raw.work === id ? id : folderFor(id, raw.level),
    };
}

// Finished with its sound cleaned as an older Neo did.
const isOlder = ({ made }) => made !== null && made.sound && made.with < SOUND_MADE;

// The part of the AI a request still needs: none to leave the sound out, and
// for cleaning only the sound not the one for the picture.
const partFor = ({ level, sound, made }) => (made ? (sound ? 'base' : null) : PART[level]);

function runToEnd(program, args, { cwd, signal, timeoutMs }) {
    return new Promise((resolve, reject) => {
        const child = spawn(program, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let said = '';
        const stop = () => child.kill();
        const timer = setTimeout(stop, timeoutMs);
        if (signal) {
            signal.addEventListener('abort', stop);
            if (signal.aborted) stop();
        }
        child.stderr.on('data', (chunk) => { said = (said + chunk).slice(-2000); });
        const end = (code) => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', stop);
            if (signal && signal.aborted) reject(new RemasterError('stopped'));
            else if (code === 0) resolve();
            else reject(Object.assign(new RemasterError('join'), { said }));
        };
        child.on('error', () => end(-1));
        child.on('close', end);
        // Behind everything else, like the rest of it.
        try { require('os').setPriority(child.pid, 10); } catch { /* as it is */ }
    });
}

/** What the driver says about the card; null without one. */
function readCard(text) {
    const cards = String(text).trim().split(/\r?\n/).map((line) => line.split(',').map((part) => part.trim()))
        .filter((parts) => parts.length >= 3 && Number(parts[1]) > 0)
        .map(([name, memory, driver]) => ({ name, memory: Math.round(Number(memory) / 1024), driver }));
    return cards.sort((a, b) => b.memory - a.memory)[0] || null;
}

function lookAtCard() {
    return new Promise((resolve) => {
        const program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
        execFile(program, ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 20000 },
            (error, stdout) => resolve(error ? null : readCard(stdout)));
    });
}

/** Whether this PC can do it: null when it can. */
function unfitReason(card) {
    if (!card) return 'no-card';
    if (!/RTX/i.test(card.name) || card.memory < LEAST_CARD_GB) return 'small-card';
    return parseInt(card.driver, 10) < LEAST_DRIVER ? 'old-driver' : null;
}

/** Frames a second for a full picture (1920 x 1080, or 4K): how long any other takes goes by its size. */
const fullSizeSpeed = (level, fps, { width, height }) => fps * width * height / fullOf(level);

class Remaster {
    /**
     * @param {object} engine - the download engine: items, `playingNow`, `save`, ...
     * @param {{ dir: string, tools: string, scripts?: string, manifest?: object,
     *   study?: Function, plan?: Function, card?: Function, python?: string, run?: Function,
     *   runToEnd?: Function, probe?: Function, keepAwake?: (on: boolean) => void }} options
     *   `dir`: where the AI lives, `tools`: where ffmpeg.exe is, `keepAwake`:
     *   whether the PC may go to sleep by itself. The rest is replaced in tests.
     */
    constructor(engine, options) {
        this.engine = engine;
        this.options = options;
        this.scripts = options.scripts || path.join(__dirname, 'ai');
        this.ffmpeg = path.join(options.tools, 'ffmpeg.exe');
        this.ffprobe = path.join(options.tools, 'ffprobe.exe');
        this.runToEnd = options.runToEnd || runToEnd;
        this.probe = options.probe || probe;
        this.setup = new AiSetup({
            dir: options.dir,
            scripts: this.scripts,
            manifest: options.manifest || require('./ai/setup.json'),
            openPublic: (...args) => engine.net.openPublic(...args),
            freeSpace: (folder) => engine.freeSpace(folder),
            log: engine.log,
            run: options.run,
        });
        this.card = null;
        this.unfit = 'unknown';
        this.speeds = {};
        // Whether the AI of Best and Ultra multiplies in 8 bits here: it says so when it
        // runs, and from then on the guard gives it less memory.
        this.eight = false;
        this.job = null;
        this.testing = null;
        this.awake = false;
        this.busyAt = 0;
        // When it last got any further, or was asked to by hand.
        this.movedAt = 0;
        this.stopped = false;
        // Films that can be watched while they are made, by their work's folder,
        // and folders that are only kept until the player is closed.
        this.films = new Map();
        this.following = Promise.resolve();
        this.later = new Map();
        // Those that can't: begun by a Neo from before this, or their sound
        // couldn't be laid out for it.
        this.notEarly = new Set();
    }

    get speedsPath() { return path.join(this.options.dir, 'speeds.json'); }
    workOf(id) { return path.join(this.options.dir, 'work', id); }
    log(line) { this.engine.log(line); }

    async start() {
        this.movedAt = this.engine.now();
        this.card = await (this.options.card || lookAtCard)();
        this.unfit = unfitReason(this.card);
        await this.setup.check();
        try {
            const saved = JSON.parse(await fsp.readFile(this.speedsPath, 'utf8'));
            if (saved.card === (this.card && this.card.name)) {
                const since = FASTER_SINCE.filter(({ made, card }) => !(saved.made >= made) && (!card || card.test(saved.card)));
                const faster = (level) => since.reduce((times, step) => times * (step[level] || 1), 1);
                this.eight = saved.eight === true;
                this.speeds = Object.fromEntries(Object.entries(saved.levels || {}).map(([level, speed]) => [level, Math.round(speed * faster(level) * 100) / 100]));
            }
        } catch { /* not known yet */ }
        // Folders of jobs that are no more.
        const wanted = new Set(this.all().filter(({ remaster }) => remaster.status !== 'done').map(({ remaster }) => remaster.work));
        for (const name of await fsp.readdir(path.join(this.options.dir, 'work')).catch(() => [])) {
            if (!wanted.has(name)) await fsp.rm(this.workOf(name), { recursive: true, force: true }).catch(() => { /* next time */ });
        }
        await Promise.all(this.all().map(({ remaster }) => this.follow(remaster)));
        // An AI that was still being fetched when Neo ended goes on.
        this.setUpWhatWaits();
    }

    async stop() {
        this.stopped = true;
        await Promise.all([this.stopJob('shutdown'), this.setup.stop()]);
        this.keepAwake();
    }

    /** Every level asked for, of every film. */
    all() { return this.engine.items.flatMap((item) => item.remasters.map((remaster) => ({ item, remaster }))); }

    // The level that is meant. Without one it has to be plain which.
    of(item, level) {
        if (level === undefined && item.remasters.length > 1) throw new RemasterError('bad-request');
        return item.remasters.find((remaster) => level === undefined || remaster.level === level) || null;
    }

    // ─── What the interface asks for ─────────────────────────────────────

    /** Remaster a download at one more level, or change the sound of one there is. It starts once the film is here. */
    async request(item, level, sound = false) {
        if (!(level in LEVELS)) throw new RemasterError('bad-request');
        if (this.unfit) throw new RemasterError(this.unfit);
        const before = this.of(item, level);
        // A clean film's sound is as good as its picture.
        const cleaned = Boolean(sound) && level !== UPSCALE;
        if (before && before.status !== 'error') return this.changeSound(item, before, cleaned);
        if (before) await this.drop(item, before);
        // Pressed twice: the other one was quicker.
        if (this.of(item, level) !== null) return undefined;
        item.remasters.push({ level, sound: cleaned, status: 'waiting', reason: null, done: 0, total: 0, file: null, made: null, size: 0, attempt: 0, work: folderFor(item.id, level) });
        // Asked for by hand: it is not cleaned up by itself after watching.
        item.auto = false;
        this.movedAt = this.engine.now();
        this.setUpWhatWaits();
        await this.engine.save();
        this.tick();
        return undefined;
    }

    // The same picture: what there is of it stays, and only the sound is done or left out.
    async changeSound(item, remaster, sound) {
        const again = sound && remaster.status === 'done' && isOlder(remaster);
        if (remaster.sound === sound && !again) return this.resume(item, remaster.level);
        if (remaster.made && remaster.made.sound === sound && !again) return this.putBack(item, remaster);
        await this.stopJobOf(remaster);
        if (remaster.made === null) this.close(remaster);
        remaster.sound = sound;
        remaster.attempt = 0;
        this.movedAt = this.engine.now();
        // Finished: its picture is taken from there.
        this.set(remaster, 'waiting', null);
        this.setUpWhatWaits();
        await this.engine.save();
        this.tick();
        return undefined;
    }

    async pause(item, level) {
        const remaster = this.of(item, level);
        if (!remaster || !['waiting', 'working'].includes(remaster.status)) return;
        await this.stopJobOf(remaster);
        // It may have been finished at that very moment.
        if (remaster.status !== 'done') this.set(remaster, 'paused', null);
        await this.engine.save();
    }

    async resume(item, level) {
        const remaster = this.of(item, level);
        if (!remaster || !['paused', 'error'].includes(remaster.status)) return;
        remaster.attempt = 0;
        this.movedAt = this.engine.now();
        this.set(remaster, 'waiting', null);
        this.setUpWhatWaits();
        await this.engine.save();
        this.tick();
    }

    /** Stops one level, or deletes it once it is finished. While only its sound is changed, the finished film stays as it was. */
    async cancel(item, level) {
        const remaster = this.of(item, level);
        if (!remaster) return;
        if (remaster.made && remaster.status !== 'done') return this.putBack(item, remaster);
        await this.drop(item, remaster);
        await this.engine.save();
    }

    // Only the sound of a finished film was to be changed: that is taken back.
    async putBack(item, remaster) {
        await this.stopJobOf(remaster);
        await fsp.rm(this.workOf(remaster.work), { recursive: true, force: true, maxRetries: 5 }).catch(() => { /* cleaned up at the next start */ });
        await this.engine.deleteFile(item, `${path.join(item.root, remaster.file)}.part`);
        remaster.sound = remaster.made.sound;
        remaster.done = remaster.total;
        this.set(remaster, 'done', null);
        await this.engine.save();
    }

    // One level and everything made for it, gone. The film itself stays.
    async drop(item, remaster) {
        await this.stopJobOf(remaster);
        this.close(remaster);
        await fsp.rm(this.workOf(remaster.work), { recursive: true, force: true, maxRetries: 5 }).catch(() => { /* cleaned up at the next start */ });
        const { file } = remaster;
        if (file !== null) {
            await this.engine.deleteFile(item, path.join(item.root, file));
            await this.engine.deleteFile(item, `${path.join(item.root, file)}.part`);
        }
        item.remasters = item.remasters.filter((other) => other !== remaster);
    }

    /** All levels of a film. */
    async forget(item) {
        for (const remaster of item.remasters) await this.drop(item, remaster);
    }

    ready(level) { return this.setup.has(PART[level]); }

    /** Whether it is being worked on. A finished one is not, though its job may still be ending. */
    isAt(remaster) { return this.job !== null && this.job.remaster === remaster && remaster.status !== 'done'; }

    canRun(remaster) {
        const part = partFor(remaster);
        return part === null || this.setup.has(part);
    }

    // Whatever of the AI the films in the queue need and isn't here.
    setUpWhatWaits() {
        if (this.unfit) return;
        const missing = this.all().filter(({ remaster }) => remaster.status === 'waiting' && !this.canRun(remaster));
        for (const part of new Set(missing.map(({ remaster }) => partFor(remaster)))) this.beginSetup(part);
    }

    beginSetup(part) {
        const already = this.setup.work !== null;
        const work = this.setup.start(part);
        if (already) return;
        work.then(() => (this.stopped ? undefined : this.tryOut())).then(() => this.tick());
    }

    async removeAi() {
        await this.stopJob('paused');
        for (const { item, remaster } of this.all()) if (remaster.status !== 'done') await this.cancel(item, remaster.level);
        await this.setup.remove();
        await this.engine.save();
    }

    set(remaster, status, reason, retryAt) {
        Object.assign(remaster, { status, reason: reason || null, retryAt: retryAt || null, short: null });
    }

    // ─── Watching it before it is finished ───────────────────────────────

    /** The film as far as it is made; null when there is nothing to watch yet. */
    filmOf(remaster) { return this.films.get(remaster.work) || null; }

    /** What the finished film is called. It keeps the name it was given at first. */
    fileOf(item, remaster) { return remaster.file || `${item.file.replace(/\.[^.\\/]+$/, '')} [Enhanced ${nameOf(remaster.level)}].mkv`; }

    // Looks at what there is of it by now, one after the other.
    follow(remaster) {
        this.following = this.following.then(async () => {
            const work = this.workOf(remaster.work);
            const [about, beside] = await Promise.all(['job.json', 'beside.json'].map((name) => readJson(path.join(work, name))));
            if (about && !about.part) this.notEarly.add(remaster.work);
            if (remaster.made !== null || !about || !about.part || !beside || beside.sound !== remaster.sound) return;
            const film = this.filmOf(remaster) || new GrowingFilm(work, about, { beside: beside.any, now: () => this.engine.now() });
            await film.look();
            if (film.made > 0) this.films.set(remaster.work, film);
        }).catch(() => { /* nothing there yet */ });
        return this.following;
    }

    // Everything but the picture, in one file: it only has to be read once.
    async layBeside({ remaster, controller: { signal } }, about, source, work) {
        const mark = path.join(work, 'beside.json');
        const before = await readJson(mark);
        if (!before || before.sound !== remaster.sound) {
            await fsp.rm(mark, { force: true });
            const options = { cwd: work, signal, timeoutMs: JOIN_MS };
            const streams = await this.streamsOf(source, signal);
            const tracks = await this.subtitlesOf(source, streams, options);
            const cleaned = remaster.sound && await exists(path.join(work, 'sound.mka'));
            const any = cleaned || tracks.length > 0 || streams.some(({ codec_type: type }) => type === 'audio');
            if (any) {
                await this.withSubtitles(tracks, (subtitles) => {
                    const rest = restOf(streams, cleaned, subtitles, 0);
                    return ['-nostdin', '-y', '-loglevel', 'error', '-i', source, ...rest.inputs, ...rest.maps, '-map_metadata', '0', '-c', 'copy',
                        ...rest.names, '-max_muxing_queue_size', '4096', '-f', 'matroska', path.join(work, 'beside.mkv')];
                }, options);
            }
            await fsp.writeFile(mark, JSON.stringify({ sound: remaster.sound, any }));
        }
        await this.follow(remaster);
    }

    /** Whether it is being watched from what is made so far. */
    isWatched(item, remaster) {
        const film = this.filmOf(remaster);
        return film !== null && film.usedAt > 0 && (film.readers > 0 || (this.engine.playingNow() || {}).id === item.id);
    }

    close(remaster) {
        const film = this.filmOf(remaster);
        if (film) film.closed = true;
        this.films.delete(remaster.work);
        this.later.delete(remaster.work);
        this.notEarly.delete(remaster.work);
    }

    // The job's folder isn't needed any more, but by someone who still watches from it.
    async clearAway(item, remaster) {
        const film = this.filmOf(remaster);
        if (film && (this.isWatched(item, remaster) || this.engine.now() - film.usedAt < LEFT_MS)) {
            this.later.set(remaster.work, { item, remaster });
            return;
        }
        this.close(remaster);
        await fsp.rm(this.workOf(remaster.work), { recursive: true, force: true, maxRetries: 5 }).catch(() => { /* cleaned up at the next start */ });
    }

    /** What the interface needs for it; null when this one can't be watched early. */
    earlyOf(remaster, job) {
        if (remaster.made !== null || this.notEarly.has(remaster.work)) return null;
        const film = this.filmOf(remaster);
        const open = film !== null && film.canStart;
        return {
            open,
            // Seconds until it can be started, as far as that can be told.
            wait: open ? 0 : this.secondsUntil(remaster, job, HEAD_MS),
            // How far it is made, in ms of the film.
            until: film === null ? 0 : film.until,
            // Where the player has caught up with it, and seconds until it gets more.
            waitsAt: film !== null && film.wait !== null ? film.wait.at : null,
            next: film !== null && film.wait !== null ? this.secondsUntil(remaster, job, film.wait.for) : null,
        };
    }

    // How long until so much of the film is made; null while nobody works on it.
    secondsUntil(remaster, job, place) {
        if (!job || !job.about || job.joining) return null;
        const { about } = job;
        const table = this.speedTable();
        const speed = job.fps || (table && table[remaster.level] * fullOf(remaster.level) / (about.width * about.height));
        if (!(speed > 0)) return null;
        const since = (this.engine.now() - job.stepAt) / 1000;
        let seconds = (Math.max(0, Math.min(about.frames, place / 1000 * about.rate) - remaster.done) + PIECE_MORE) / speed;
        const starts = Math.max(5, START_SECONDS - since);
        if (remaster.reason === 'sound') seconds += START_SECONDS + (job.sound >= 5 ? since * (100 - job.sound) / job.sound : Math.max(0, about.seconds / SOUND_SPEED - since));
        // The sound is still to come after this, and then the start of the picture.
        else if (job.cleaning) seconds += starts + about.seconds / SOUND_SPEED + START_SECONDS;
        else if (remaster.reason !== null) seconds += starts;
        return Math.round(seconds);
    }

    // ─── The queue ───────────────────────────────────────────────────────

    // A finished film whose sound is changed is not replaced while it is open
    // in the player, paused or not.
    isOpen(item, remaster) {
        return remaster.made !== null && (this.engine.playingNow() || {}).id === item.id;
    }

    // Windows puts an unused PC to sleep within a second of nobody keeping it
    // awake: between the sound and the picture, too. So it is kept awake from
    // the first step to the last, while what is needed for it arrives, and
    // through a short break.
    keepAwake() {
        const now = this.engine.now();
        const arrives = () => this.all().some(({ item, remaster }) => remaster.status === 'waiting' && item.status === 'downloading' && this.engine.speedOf(item.id) > 0);
        const passes = () => now - this.movedAt < PASSING_MS && this.all().some(({ remaster: { status, reason, retryAt } }) => status === 'waiting' && PASSING.includes(reason) && retryAt > now);
        const busy = !this.stopped && (this.job !== null || this.testing !== null || this.setup.work !== null || arrives() || passes());
        if (busy) this.busyAt = now;
        const awake = busy || (this.awake && !this.stopped && now - this.busyAt < AWAKE_MS);
        if (awake === this.awake) return;
        this.awake = awake;
        if (this.options.keepAwake) this.options.keepAwake(awake);
    }

    /** Called by the engine every few seconds, and whenever something changed. */
    tick() {
        this.stepAside();
        this.goOn();
        this.keepAwake();
        for (const { item, remaster } of [...this.later.values()]) this.clearAway(item, remaster);
        for (const film of this.films.values()) if (film.readers === 0 && this.engine.now() - film.usedAt > LEFT_MS) film.rest();
    }

    // Those that could be worked on now.
    next() {
        const now = this.engine.now();
        return this.all().filter(({ item, remaster }) => item.status === 'done' && !item.missing && remaster.status === 'waiting' &&
            this.canRun(remaster) && !(remaster.retryAt > now) && !this.isOpen(item, remaster));
    }

    // Making a clean film larger is for watching it that evening, and done in a
    // fraction of the time: what may take all night steps aside for it, and goes
    // on after it. Not what somebody watches meanwhile, or what is all but finished.
    stepAside() {
        const { job } = this;
        if (this.stopped || !job || !job.remaster || job.stopping || job.joining || job.remaster.level === UPSCALE) return;
        if (this.isWatched(job.item, job.remaster) || !this.next().some(({ remaster }) => remaster.level === UPSCALE && !MET.includes(remaster.reason))) return;
        this.stopJob('aside');
    }

    goOn() {
        if (this.stopped || !this.engine.started || this.job || this.testing) return;
        // That first, then the one that is furthest, then in the order they were asked for.
        const large = ({ remaster }) => (remaster.level === UPSCALE ? 1 : 0);
        const [first] = this.next()
            .sort((a, b) => large(b) - large(a) || b.remaster.done / (b.remaster.total || 1) - a.remaster.done / (a.remaster.total || 1) || a.item.order - b.item.order);
        if (first) this.run(first.item, first.remaster);
    }

    async stopJobOf(remaster) {
        if (this.job && this.job.remaster === remaster) await this.stopJob('paused');
    }

    async stopJob(why) {
        const { job } = this;
        if (!job) return;
        if (!job.stopping) {
            job.stopping = why;
            job.controller.abort();
        }
        await job.ended;
    }

    run(item, remaster) {
        const job = { item, remaster, controller: new AbortController(), stopping: null, joining: false, cleaning: false, about: null, stepAt: this.engine.now() };
        this.job = job;
        // Kept for someone who watches; now it is worked in again.
        this.later.delete(remaster.work);
        this.set(remaster, 'working', 'studying');
        job.ended = this.work(job).catch((error) => this.onFailure(job, error)).then(async () => {
            if (this.job === job) this.job = null;
            await this.engine.save();
            if (!this.stopped) this.tick();
        });
    }

    onFailure(job, error) {
        const { item, remaster } = job;
        const now = this.engine.now();
        if (job.stopping === 'space') return this.set(remaster, 'waiting', 'space', now + RETRY_MS.space);
        // Paused by hand it stays so: anything else would start again at once.
        if (job.stopping) return this.set(remaster, job.stopping === 'paused' ? 'paused' : 'waiting', null);
        const code = error instanceof RemasterError || error instanceof StudyError ? error.code : 'failed';
        if (code in RETRY_MS) {
            this.set(remaster, 'waiting', code, now + RETRY_MS[code]);
            remaster.short = error.short || null;
            return;
        }
        if (['hdr', 'sharp', 'unreadable', 'card', 'no-card'].includes(code)) return this.set(remaster, 'error', code);
        remaster.attempt = (remaster.attempt || 0) + 1;
        this.log(`remastering ${this.engine.label(item)} stopped (${code}${error.said ? `: ${error.said.trim().split('\n').pop().slice(0, 200)}` : ''}), try ${remaster.attempt}`);
        if (remaster.attempt >= MOST_CRASHES) return this.set(remaster, 'error', code);
        this.set(remaster, 'waiting', 'again', now + CRASH_RETRY_MS);
    }

    // ─── One film ────────────────────────────────────────────────────────

    async work(job) {
        const { item, remaster } = job;
        const source = this.engine.filePath(item);
        const work = this.workOf(remaster.work);
        const about = await this.prepare(job, source, work);
        job.about = about;
        remaster.total = about.frames;
        const saved = await readJson(path.join(work, 'pieces.json'));
        await this.requireSpace(job, about, work, saved ? saved.frames : []);
        if (remaster.sound) await this.cleanSound(job, about, work);
        const finished = !saved && remaster.made !== null && await exists(path.join(item.root, remaster.file));
        remaster.done = finished ? about.frames : saved ? saved.frames.reduce((sum, count) => sum + count, 0) : 0;
        if (!finished && (!saved || !saved.whole)) {
            this.step(job, 'starting');
            // It is no reason to stop when that fails.
            const beside = about.part ? this.layBeside(job, about, source, work).catch((error) => {
                if (error.code === 'stopped') return;
                this.log(`${this.engine.label(item)} can't be watched before it is finished (${error.said || error.code})`);
                this.notEarly.add(remaster.work);
            }) : null;
            const told = await this.guard(path.join(work, 'job.json'), job, (line) => {
                if (line.started) remaster.reason = null;
                if (!Number.isInteger(line.at)) return;
                if (line.kept > (this.filmOf(remaster) || { made: 0 }).made) this.follow(remaster);
                if (line.kept > (job.kept || 0)) {
                    job.kept = line.kept;
                    this.watchSpace(job, work);
                }
                if (line.at > remaster.done) {
                    remaster.attempt = 0;
                    this.movedAt = this.engine.now();
                }
                remaster.done = Math.min(line.at, about.frames);
                if (line.fps > 0) job.fps = line.fps;
            }).finally(() => beside).finally(() => this.follow(remaster));
            if (told.fps > 0) await this.learn(remaster.level, fullSizeSpeed(remaster.level, told.fps, about));
        }
        job.joining = true;
        remaster.reason = 'finishing';
        await this.join(job, about, source, work, finished);
        this.set(remaster, 'done', null);
        remaster.done = remaster.total;
        this.log(`remastered ${this.engine.label(item)} (${remaster.level})`);
        await this.clearAway(item, remaster);
    }

    step(job, reason) {
        job.remaster.reason = reason;
        job.stepAt = this.engine.now();
    }

    // A film whose sound can't be cleaned (or has none) keeps its own: no reason to stop.
    async cleanSound(job, about, work) {
        const { item, remaster } = job;
        if (await exists(path.join(work, 'sound.mka')) || await exists(path.join(work, 'no-sound'))) return;
        const file = path.join(work, 'sound-job.json');
        const { ffmpeg, weights, input } = about;
        await fsp.writeFile(file, JSON.stringify({ task: 'sound', input, work, ffmpeg, weights }));
        job.cleaning = true;
        this.step(job, 'starting');
        try {
            await this.guard(file, job, (line) => {
                if (line.sound >= 0) {
                    if (remaster.reason !== 'sound') this.step(job, 'sound');
                    this.movedAt = this.engine.now();
                    job.sound = Math.min(99, Math.floor(line.sound));
                }
            });
        } catch (error) {
            if (error.code === 'stopped' || error.code in RETRY_MS) throw error;
            this.log(`the sound of ${this.engine.label(item)} stays as it was (${error.code}${error.said ? `: ${error.said.trim().split('\n').pop().slice(0, 200)}` : ''})`);
            await fsp.writeFile(path.join(work, 'no-sound'), '');
        }
        job.cleaning = false;
        job.sound = null;
    }

    // The film looked at, and the job written down. What an earlier start made
    // is gone on with, as long as film, level and worker are the same.
    async prepare(job, source, work) {
        const { level } = job.remaster;
        const { size, mtimeMs } = await fsp.stat(source).catch(() => { throw new StudyError('unreadable'); });
        const same = { version: JOB_VERSION, level, size, changed: Math.round(mtimeMs) };
        const file = path.join(work, 'job.json');
        const before = await readJson(file);
        if (before && JSON.stringify(before.same) === JSON.stringify(same) && before.input === source) return before;
        this.close(job.remaster);
        await fsp.rm(work, { recursive: true, force: true, maxRetries: 5 });
        await fsp.mkdir(work, { recursive: true });
        const look = level === UPSCALE ? this.options.plan || planUpscale : this.options.study || studyFile;
        const about = await look({ ffmpeg: this.ffmpeg, ffprobe: this.ffprobe, file: source, signal: job.controller.signal });
        const written = this.describe({ ...about, part: Math.round(PART_SECONDS * about.rate), same, input: source, level, work });
        await fsp.writeFile(`${file}.part`, JSON.stringify(written));
        await fsp.rename(`${file}.part`, file);
        return written;
    }

    describe(about) {
        const weights = Object.fromEntries(['wan', 'flash', 'detail', 'voice'].map((name) => [name, this.setup.model(`${name}.safetensors`)]));
        return { ...about, ffmpeg: this.ffmpeg, weights, upscaler: this.setup.model('nvidia') };
    }

    // The pieces and the finished film both have to fit for a while. `pieces`:
    // how many frames each has that is there already.
    async requireSpace({ item, remaster }, about, work, pieces) {
        const beside = Math.min(item.size || Infinity, BESIDE_PER_SECOND * about.seconds) + (remaster.sound ? SOUND_PER_SECOND * about.seconds : 0);
        const done = Math.min(1, pieces.reduce((sum, count) => sum + count, 0) / about.frames);
        const sizes = await Promise.all(pieces.map((_, index) => fsp.stat(path.join(work, pieceName(index))).then(({ size }) => size, () => 0)));
        const film = remaster.made !== null ? remaster.size : done >= TELLING ? sizes.reduce((sum, size) => sum + size, 0) / done :
            SIZE_PER_SECOND[remaster.level] * about.seconds * about.width * about.height / fullOf(remaster.level);
        const still = remaster.made !== null ? 0 : film * (1 - done);
        const [here, there] = await Promise.all([this.engine.freeSpace(work), this.engine.freeSpace(item.root)]);
        const together = path.parse(work).root.toLowerCase() === path.parse(item.root).root.toLowerCase();
        const floor = 2 * policy.GB;
        // Beside the pieces lies a part of the AI while it works (model.py's Away).
        if (here < still + beside + (together ? film + beside : 0) + 5 * policy.GB + floor || there < film + beside + floor) throw new RemasterError('space');
    }

    // How large a film gets is only known once it is made: a full drive would
    // be one for all programs.
    async watchSpace(job, work) {
        const free = await this.engine.freeSpace(work).catch(() => Infinity);
        if (free < LEAST_ROOM && this.job === job && !job.joining) this.stopJob('space');
    }

    /** Runs one job file to its end. `onLine` gets what the worker says on the way. */
    guard(jobFile, { controller }, onLine) {
        return new Promise((resolve, reject) => {
            const python = this.options.python || this.setup.python;
            const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', NEO_EIGHT: this.eight ? '1' : '' };
            const child = spawn(python, ['-I', '-B', path.join(this.scripts, 'guard.py'), jobFile], { windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
            const told = { fps: null };
            let result = null;
            let complained = '';
            // Its input closing is how it is told to stop, also when this program ends.
            const stop = () => child.stdin.end();
            child.stdin.on('error', () => { /* it was gone already */ });
            controller.signal.addEventListener('abort', stop);
            if (controller.signal.aborted) stop();
            readline.createInterface({ input: child.stdout }).on('line', (text) => {
                let line;
                try { line = JSON.parse(text); } catch { return; }
                if (line.finished || line.stopped) result = line;
                if (line.fps > 0) told.fps = line.fps;
                this.noteEight(line);
                onLine(line);
            });
            child.stderr.on('data', (chunk) => { complained = (complained + chunk).slice(-4000); });
            child.on('error', () => reject(new RemasterError('failed')));
            child.on('close', () => {
                controller.signal.removeEventListener('abort', stop);
                if (controller.signal.aborted) return reject(new RemasterError('stopped'));
                if (result && result.low) this.log(`AI: ${result.stopped || 'finished'}, ${result.peak} GB at most; low point ${result.low.allowance} GB of memory, ${result.low.card} GB on the card; ${result.heat} degrees`);
                if (result && result.finished) return resolve(told);
                const code = result ? result.stopped : 'crashed';
                reject(Object.assign(new RemasterError(code === 'asked' ? 'stopped' : code), { short: (result && result.short) || null, said: ['failed', 'crashed', 'encoder'].includes(code) ? complained : '' }));
            });
        });
    }

    /** `finished`: the picture comes from the film that was joined before. */
    async join({ item, remaster, controller: { signal } }, about, source, work, finished = false) {
        const saved = finished ? null : await readJson(path.join(work, 'pieces.json'));
        const frames = saved ? saved.frames : [];
        const made = frames.reduce((sum, count) => sum + count, 0);
        // The end of a damaged film may be missing, but not much of it.
        if (!finished && made < about.frames * 0.9) throw new RemasterError('incomplete');
        // With its length written next to each piece: added up from the files
        // themselves, rounding would pull picture and sound apart.
        const list = frames.map((count, index) => `file '${pieceName(index)}'\nduration ${(count / about.rate).toFixed(6)}`).join('\n');
        await fsp.writeFile(path.join(work, 'list.txt'), `ffconcat version 1.0\n${list}\n`);
        const file = this.fileOf(item, remaster);
        const target = path.join(item.root, file);
        remaster.file = file;
        await this.engine.save();
        const streams = await this.streamsOf(source, signal);
        const options = { cwd: work, signal, timeoutMs: JOIN_MS };
        const tracks = await this.subtitlesOf(source, streams, options);
        const cleaned = remaster.sound && await exists(path.join(work, 'sound.mka'));
        // The picture begins where the film's does, also when it comes from a
        // file made earlier and stands a little later there.
        const late = finished ? about.late - ((await this.probe({ ffprobe: this.ffprobe, file: target, signal })).late || 0) : about.late;
        await this.withSubtitles(tracks, (subtitles) => {
            const rest = restOf(streams, cleaned, subtitles, 1);
            return [
                '-nostdin', '-y', '-loglevel', 'error',
                ...(Math.abs(late) > 0.001 ? ['-itsoffset', late.toFixed(6)] : []),
                ...(finished ? ['-i', target] : ['-f', 'concat', '-safe', '0', '-i', 'list.txt']), '-i', source, ...rest.inputs,
                '-map', '0:v:0', ...rest.maps, '-map_metadata', '1', '-map_chapters', '1', '-c', 'copy',
                ...rest.names, '-disposition:v:0', 'default', '-max_muxing_queue_size', '4096', '-f', 'matroska', `${target}.part`,
            ];
        }, options);
        const done = await this.probe({ ffprobe: this.ffprobe, file: `${target}.part`, signal });
        if (!(done.width > 0)) throw new RemasterError('join');
        // Opened in the meantime: put together again once it is closed.
        if (finished && this.isOpen(item, remaster)) throw new RemasterError('playing');
        // In one go: the one there may be hours of work.
        await fsp.rename(`${target}.part`, target);
        remaster.made = { sound: Boolean(cleaned), with: cleaned ? await madeWith(work) : 1 };
        remaster.size = (await fsp.stat(target)).size;
    }

    async withSubtitles(tracks, argsWith, options) {
        try {
            await this.runToEnd(this.ffmpeg, argsWith(tracks), options);
        } catch (error) {
            if (error.code !== 'join' || tracks.length === 0) throw error;
            // Odd subtitles or fonts are no reason to lose hours of work.
            this.log(`subtitles left out: ${error.said || error.code}`);
            await this.runToEnd(this.ffmpeg, argsWith([]), options);
        }
    }

    /**
     * The film's subtitles, put into a small file of their own: the tracks in
     * it. Each is then read by itself. Read together with the film, a track
     * with long gaps has ffmpeg read far ahead for its next line, and all of
     * the film's sound on the way is written at the file's beginning, where no
     * player finds it after a jump.
     */
    async subtitlesOf(source, streams, options) {
        const tracks = streams.filter(({ codec_type: type }) => type === 'subtitle');
        if (tracks.length === 0) return tracks;
        try {
            await this.runToEnd(this.ffmpeg, ['-nostdin', '-y', '-loglevel', 'error', '-i', source, '-map', '0:s', '-c', 'copy',
                // As MP4 keeps them, they don't go into this kind of file.
                ...(tracks.some(({ codec_name: name }) => name === 'mov_text') ? ['-c:s', 'srt'] : []),
                '-f', 'matroska', path.join(options.cwd, SUBTITLES)], options);
            return tracks;
        } catch (error) {
            if (error.code !== 'join') throw error;
            this.log(`subtitles left out: ${error.said || error.code}`);
            return [];
        }
    }

    streamsOf(file, signal) {
        return new Promise((resolve, reject) => {
            execFile(this.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:stream_tags=language', '-of', 'json', file], { windowsHide: true, timeout: 60000, signal }, (error, stdout) => {
                if (error) return reject(signal && signal.aborted ? new RemasterError('stopped') : new RemasterError('unreadable'));
                try { resolve(JSON.parse(stdout).streams || []); } catch { reject(new RemasterError('unreadable')); }
            });
        });
    }

    // ─── How long it takes on this PC ────────────────────────────────────

    /** After the setup: each level for a few seconds, for true times. */
    async tryOut() {
        const levels = TESTED.filter((level) => this.ready(level) && !(this.speeds[level] > 0));
        if (this.testing || levels.length === 0) return;
        const controller = new AbortController();
        this.testing = { step: 0, steps: levels.length };
        // A film that is being worked on steps aside for it: only one thing at
        // a time runs on the card. One that is all but finished is let finish.
        if (this.job) await (this.job.joining ? this.job.ended : this.stopJob('testing'));
        if (this.stopped) {
            this.testing = null;
            return;
        }
        this.job = { item: null, remaster: null, controller, stopping: null, joining: false, ended: null };
        const work = this.workOf('test');
        const test = async () => {
            await fsp.rm(work, { recursive: true, force: true });
            await fsp.mkdir(work, { recursive: true });
            const input = path.join(work, 'test.mkv');
            await this.runToEnd(this.ffmpeg, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', TEST.picture,
                '-t', String(TEST.seconds), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', input], { signal: controller.signal, timeoutMs: 120000 });
            for (const level of levels) {
                this.testing.step++;
                const folder = path.join(work, level);
                await fsp.mkdir(folder, { recursive: true });
                const size = { width: 1920, height: 1080 };
                const about = { source: size, ...size, fps: '24', rate: 24, frames: TEST.seconds * 24, matrix: 'bt709', crop: null, need: 0.35, study: null,
                    ...(level === UPSCALE ? { from: size, width: 3840, height: 2160, need: 0 } : {}) };
                await fsp.writeFile(path.join(folder, 'job.json'), JSON.stringify(this.describe({ ...about, input, level, work: folder, most: TEST.most })));
                for (let attempt = 1; attempt <= TEST_TRIES; attempt++) {
                    try {
                        const told = await this.guard(path.join(folder, 'job.json'), { controller }, () => { /* only the end counts */ });
                        if (told.fps > 0) await this.learn(level, told.fps, true);
                        break;
                    } catch (error) {
                        if (error.code === 'stopped') throw error;
                        // Not to be had just now: worked out from the others.
                        this.log(`trying out ${level}: ${error.code}`);
                        if (error.code !== 'memory') break;
                        await sleep(TEST_RETRY_MS, controller.signal);
                    }
                }
            }
        };
        this.job.ended = test().catch(() => { /* the times stay estimates */ }).then(() => fsp.rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(() => { /* at the next start */ })).then(() => {
            this.job = null;
            this.testing = null;
        });
        await this.job.ended;
    }

    async learn(level, fps, first = false) {
        const before = this.speeds[level];
        this.speeds[level] = Math.round((first || !(before > 0) ? fps : before * 0.4 + fps * 0.6) * 100) / 100;
        await this.keepSpeeds();
    }

    // Said by Best and Ultra as they begin.
    noteEight({ eight }) {
        if (typeof eight !== 'boolean' || eight === this.eight) return;
        this.eight = eight;
        this.keepSpeeds();
    }

    keepSpeeds() {
        return fsp.writeFile(this.speedsPath, JSON.stringify({ card: this.card && this.card.name, made: SPEEDS_MADE, eight: this.eight, levels: this.speeds })).catch(() => { /* known until the next start */ });
    }

    /** Frames a second at each level, for a full picture; null while nothing is known. */
    speedTable() {
        const redrawn = Object.keys(LEVELS).filter((level) => level !== UPSCALE);
        const known = redrawn.filter((level) => this.speeds[level] > 0);
        const larger = this.speeds[UPSCALE] > 0 ? { [UPSCALE]: this.speeds[UPSCALE] } : {};
        if (known.length === 0) return larger[UPSCALE] ? larger : null;
        const estimated = (level) => {
            // Rather from a level done by the same AI.
            const alike = known.filter((other) => PART[other] === PART[level]);
            const from = alike.length > 0 ? alike : known;
            return Math.round(from.reduce((sum, other) => sum + this.speeds[other] / LEVELS[other], 0) / from.length * LEVELS[level] * 100) / 100;
        };
        return { ...Object.fromEntries(redrawn.map((level) => [level, this.speeds[level] > 0 ? this.speeds[level] : estimated(level)])), ...larger };
    }

    // ─── What the interface sees ─────────────────────────────────────────

    state() {
        return {
            unfit: this.unfit,
            card: this.card,
            // A film can have more than one level: before, asking for another replaced it.
            several: true,
            // `needs`: what each level has to download first, in bytes. `takes`: what is here, on the disk.
            setup: { ...this.setup.state(), needs: Object.fromEntries(Object.keys(LEVELS).map((level) => [level, this.setup.sizeFor(PART[level])])), takes: this.setup.takes() },
            testing: this.testing,
            speeds: this.speedTable(),
        };
    }

    /** The levels of a film, in their own order. */
    itemStates(item) { return inOrder(item.remasters).map((remaster) => this.stateOf(remaster, item)); }

    stateOf(remaster, item = null) {
        const { level, sound, status, reason, done, total, size, made } = remaster;
        const job = this.job && this.job.remaster === remaster ? this.job : null;
        return {
            level, sound, status, size,
            reason: status === 'waiting' && (reason === null || reason === 'playing') ? (item !== null && this.isOpen(item, remaster) ? 'playing' : null) : reason,
            // Finished: it can be played, also while its sound is changed.
            ready: made !== null,
            newerSound: status === 'done' && isOlder(remaster),
            soundPercent: job && job.sound >= 0 ? job.sound : null,
            early: this.earlyOf(remaster, job),
            // It is its AI that is being fetched, not another level's.
            needsAi: !this.canRun(remaster),
            // GB of memory to be freed before it can start.
            missing: remaster.short ? Math.max(remaster.short.allowance || 0, remaster.short.ram || 0, remaster.short.card || 0) : null,
            percent: status === 'done' ? 100 : total > 0 && made === null ? Math.min(99, Math.floor(done / total * 100)) : 0,
            secondsLeft: job && job.fps > 0 && !job.joining ? Math.round((total - done) / job.fps) : null,
        };
    }

    /** Those that go on by themselves, for the icon by the clock. */
    left() {
        return this.all().filter(({ item, remaster }) => item.status === 'done' && !item.missing && ['waiting', 'working'].includes(remaster.status) &&
            (this.canRun(remaster) || this.setup.work !== null)).map(({ remaster }) => remaster);
    }
}

/**
 * What goes with the picture, for ffmpeg: the cleaned sound first, the film's
 * own stays there to choose, then its subtitles with the fonts they are written
 * in. `film`: the film's number among the inputs.
 */
function restOf(streams, cleaned, subtitles, film) {
    const spoken = streams.find(({ codec_type: type }) => type === 'audio');
    const language = spoken && spoken.tags && /^[a-z]{2,3}$/.test(spoken.tags.language) ? spoken.tags.language : null;
    const first = film + (cleaned ? 2 : 1);
    return {
        inputs: [...(cleaned ? ['-i', 'sound.mka'] : []), ...subtitles.flatMap(() => ['-i', SUBTITLES])],
        maps: [
            ...(cleaned ? ['-map', `${film + 1}:a:0`] : []), '-map', `${film}:a?`,
            ...subtitles.flatMap((track, index) => ['-map', `${first + index}:s:${index}`]), ...(subtitles.length > 0 ? ['-map', `${film}:t?`] : []),
        ],
        names: cleaned ? ['-metadata:s:a:0', 'title=Cleaned up', ...(language ? ['-metadata:s:a:0', `language=${language}`] : []), '-disposition:a', '0', '-disposition:a:0', 'default'] : [],
    };
}

// As worker.py calls them.
const pieceName = (index) => `${String(index).padStart(5, '0')}.mkv`;

const exists = (file) => fsp.access(file).then(() => true, () => false);

const madeWith = (work) => readJson(path.join(work, 'sound.json')).then((state) => whole(state && state.with) || 1);

async function readJson(file) {
    try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

module.exports = { Remaster, RemasterError, readRemasters, forOlder, inOrder, nameOf, readCard, unfitReason, LEVELS, DEFAULT_LEVEL, UPSCALE };

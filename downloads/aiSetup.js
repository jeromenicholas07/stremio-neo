// Remaster: the one-time setup. Fetches Python, the libraries and the AIs' own
// files (ai/setup.json: fixed addresses, sizes and checksums), checks every one
// and puts them where the worker finds them. Everything can stop and go on.
//
// What every level needs is the base; each of the AIs for the picture is a part
// of its own (`for` in the list), fetched when a level first needs it. A file of
// the kind "source" is not used as it is: ai/convert.py makes one lean file out
// of a part's sources, ai/unwrap.py unpacks NVIDIA's (`made` in the list: the
// file that shows it is there, and what all of it `takes`).

const crypto = require('crypto');
const { setMaxListeners } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');

const GB = 1024 ** 3;
const RETRIES = 6;
// Unpacked, it is larger than what was fetched; and never fill a drive up.
const ROOM_BESIDES = 5 * GB;
const LIBRARIES = path.join('Lib', 'site-packages');
const BASE = 'base';

class SetupError extends Error {
    constructor(code, details) {
        super(code);
        this.code = code;
        Object.assign(this, details);
    }
}

function run(program, args, { signal, cwd } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(program, args, { windowsHide: true, cwd, stdio: 'ignore' });
        const stop = () => child.kill();
        if (signal) signal.addEventListener('abort', stop);
        child.on('error', () => reject(new SetupError('unpack')));
        child.on('close', (code) => {
            if (signal) signal.removeEventListener('abort', stop);
            if (signal && signal.aborted) reject(new SetupError('stopped'));
            else if (code !== 0) reject(new SetupError('unpack'));
            else resolve();
        });
    });
}

async function checksum(file, signal) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
        if (signal && signal.aborted) throw new SetupError('stopped');
        hash.update(chunk);
    }
    return hash.digest('hex');
}

const sizeOf = (file) => fsp.stat(file).then((stat) => stat.size, () => null);

class AiSetup {
    /**
     * @param {{ dir: string, scripts: string, manifest: { version: string, files: object[] },
     *   openPublic: Function, freeSpace: (folder: string) => Promise<number>,
     *   log?: (line: string) => void, run?: Function }} options
     *   `dir`: where it all goes, `scripts`: where worker.py is; `run` is replaced in tests
     */
    constructor(options) {
        this.options = options;
        this.run = options.run || run;
        this.log = options.log || (() => { /* silent */ });
        this.have = new Set();
        this.wanted = new Set();
        this.work = null;
        this.stage = null;
        this.received = 0;
        this.failure = null;
    }

    get python() { return path.join(this.options.dir, 'python', 'python.exe'); }
    get marker() { return path.join(this.options.dir, 'installed.json'); }
    get parts() { return Array.from(new Set([BASE].concat(this.options.manifest.files.map((file) => file.for || BASE)))); }
    model(name) { return path.join(this.options.dir, 'models', name); }
    filesOf(part) { return this.options.manifest.files.filter((file) => (file.for || BASE) === part); }
    madeFor(part) { return (this.options.manifest.made || []).filter((file) => (file.for || BASE) === part); }

    /** Whether everything is there for a part of it, the base included. */
    has(part) { return this.have.has(BASE) && this.have.has(part); }

    /** What is still to be fetched before a part can be used, in bytes. */
    sizeFor(part) {
        return Array.from(new Set([BASE, part])).filter((name) => !this.have.has(name))
            .flatMap((name) => this.filesOf(name)).reduce((sum, { size }) => sum + size, 0);
    }

    /** What is here of it takes this much of the disk. */
    takes() {
        const placed = (part) => this.filesOf(part).filter(({ kind }) => kind === 'model').concat(this.madeFor(part)).reduce((sum, { size, takes = size }) => sum + takes, 0);
        const { unpacked = 0 } = this.options.manifest;
        return Array.from(this.have).reduce((sum, part) => sum + placed(part) + (part === BASE ? unpacked : 0), 0) + (this.work === null && !this.have.has(BASE) ? this.received : 0);
    }

    async check() {
        const { version } = this.options.manifest;
        let marker = null;
        try { marker = JSON.parse(await fsp.readFile(this.marker, 'utf8')); } catch { /* not set up */ }
        this.have = new Set();
        for (const part of this.parts) {
            const placed = this.filesOf(part).filter(({ kind }) => kind === 'model').concat(this.madeFor(part));
            const whole = await Promise.all(placed.map(async ({ name, size }) => await sizeOf(this.model(name)) === size));
            const unpacked = part !== BASE || Boolean(marker) && marker.version === version && await sizeOf(this.python) !== null;
            if (unpacked && whole.every(Boolean)) this.have.add(part);
        }
        return this.have;
    }

    state() {
        const wanted = Array.from(this.wanted).flatMap((part) => this.filesOf(part));
        return {
            running: this.work !== null,
            stage: this.stage,
            received: this.received,
            size: wanted.reduce((sum, { size }) => sum + size, 0),
            failure: this.failure,
        };
    }

    /** Runs until a part is in place, or `stop` is called. Never fails: see `state`. */
    start(part) {
        if (this.has(part)) return Promise.resolve();
        [BASE, part].filter((name) => !this.have.has(name)).forEach((name) => this.wanted.add(name));
        if (this.work === null) {
            this.controller = new AbortController();
            setMaxListeners(0, this.controller.signal); // one more for every file
            this.failure = null;
            this.work = this.installWanted(this.controller.signal).then(() => {
                this.log('the AI is in place');
            }).catch((error) => {
                if (error.code !== 'stopped' && error.code !== 'aborted') {
                    this.failure = error instanceof SetupError ? error.code : 'failed';
                    this.log(`setting the AI up failed (${error.code || error.name})`);
                }
            }).then(() => {
                this.work = null;
                this.stage = null;
                this.wanted.clear();
            });
        }
        return this.work;
    }

    async stop() {
        if (this.controller) this.controller.abort();
        await this.work;
    }

    async remove() {
        await this.stop();
        this.have.clear();
        this.received = 0;
        this.failure = null;
        for (const name of ['installed.json', 'python', 'models', 'downloads', 'work']) {
            await fsp.rm(path.join(this.options.dir, name), { recursive: true, force: true, maxRetries: 5 });
        }
    }

    // One part after the other, also one asked for while another is under way.
    async installWanted(signal) {
        const done = [];
        for (let part = BASE; part !== undefined; part = Array.from(this.wanted).find((name) => !this.have.has(name))) {
            if (!this.have.has(part)) await this.install(part, signal, () => done.reduce((sum, bytes) => sum + bytes, 0));
            done.push(this.wanted.has(part) ? this.filesOf(part).reduce((sum, { size }) => sum + size, 0) : 0);
        }
        await fsp.rm(path.join(this.options.dir, 'downloads'), { recursive: true, force: true, maxRetries: 5 });
    }

    async install(part, signal, before) {
        const { dir } = this.options;
        const downloads = path.join(dir, 'downloads');
        await fsp.mkdir(downloads, { recursive: true });
        await fsp.mkdir(path.join(dir, 'models'), { recursive: true });

        this.stage = 'downloading';
        const files = this.filesOf(part);
        const target = (file) => (file.kind === 'model' ? this.model(file.name) : path.join(downloads, file.name));
        const have = new Map();
        for (const file of files) {
            const done = await sizeOf(target(file));
            have.set(file, done === file.size ? file.size : Math.min(await sizeOf(`${target(file)}.part`) || 0, file.size));
        }
        const total = () => before() + Array.from(have.values()).reduce((sum, bytes) => sum + bytes, 0);
        this.received = total();
        const free = await this.options.freeSpace(dir);
        const wanted = files.reduce((sum, file) => sum + file.size - have.get(file), 0) + ROOM_BESIDES;
        if (Number.isFinite(free) && free < wanted) throw new SetupError('space', { missing: wanted - free });

        for (const file of files) {
            if (await sizeOf(target(file)) === file.size) continue;
            await this.fetch(file, target(file), signal, (bytes) => {
                have.set(file, bytes);
                this.received = total();
            });
        }

        this.stage = 'unpacking';
        if (part === BASE) await this.unpack(files, target, downloads, signal);
        for (const made of this.madeFor(part)) await this.make(made, files, target, downloads, signal);
        this.have.add(part);
    }

    async unpack(files, target, downloads, signal) {
        const { manifest, scripts } = this.options;
        const python = path.dirname(this.python);
        await fsp.rm(this.marker, { force: true });
        await fsp.rm(python, { recursive: true, force: true, maxRetries: 5 });
        await fsp.mkdir(path.join(python, LIBRARIES), { recursive: true });
        const base = files.find(({ kind }) => kind === 'python');
        await this.run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', target(base), '-C', python], { signal });
        const wheels = files.filter(({ kind }) => kind === 'library').map(target);
        const list = path.join(downloads, 'libraries.json');
        await fsp.writeFile(list, JSON.stringify(wheels));
        await this.run(this.python, ['-I', '-B', path.join(scripts, 'unpack.py'), list, path.join(python, LIBRARIES)], { signal });
        // Windows may lack something the libraries need: better known now.
        await this.run(this.python, ['-I', '-B', '-c', 'import torch, diffusers, cv2'], { signal }).catch((error) => { throw error.code === 'stopped' ? error : new SetupError('libraries'); });
        await fsp.writeFile(`${this.marker}.part`, JSON.stringify({ version: manifest.version }));
        await fsp.rename(`${this.marker}.part`, this.marker);
    }

    async make(made, files, target, downloads, signal) {
        await this.run(this.python, ['-I', '-B', path.join(this.options.scripts, made.with), downloads, this.model(made.name)], { signal });
        if (await sizeOf(this.model(made.name)) !== made.size) throw new SetupError('damaged');
        for (const file of files.filter(({ kind }) => kind === 'source')) await fsp.rm(target(file), { force: true });
    }

    async fetch(file, target, signal, onBytes) {
        const part = `${target}.part`;
        for (let attempt = 0; ; attempt++) {
            try {
                await this.fetchOnce(file, part, signal, onBytes);
                break;
            } catch (error) {
                if (signal.aborted) throw new SetupError('stopped');
                if (error instanceof SetupError || attempt >= RETRIES) throw error instanceof SetupError ? error : new SetupError('connection');
                await sleep(Math.min(30000, 1000 * 2 ** attempt), undefined, { signal }).catch(() => { throw new SetupError('stopped'); });
            }
        }
        if (await checksum(part, signal) !== file.sha256) {
            await fsp.rm(part, { force: true });
            onBytes(0);
            throw new SetupError('damaged');
        }
        await fsp.rename(part, target);
    }

    async fetchOnce(file, part, signal, onBytes) {
        let offset = await sizeOf(part) || 0;
        if (offset > file.size) {
            await fsp.rm(part, { force: true });
            offset = 0;
        }
        if (offset === file.size) return;
        const response = await this.options.openPublic(file.url, { offset, signal });
        if (response.statusCode !== 200 && response.statusCode !== 206) {
            response.destroy();
            throw new Error(`status ${response.statusCode}`);
        }
        if (response.statusCode === 200) offset = 0;
        const handle = await fsp.open(part, offset > 0 ? 'r+' : 'w');
        try {
            for await (const chunk of response) {
                await handle.write(chunk, 0, chunk.length, offset);
                offset += chunk.length;
                if (offset > file.size) throw new SetupError('damaged');
                onBytes(offset);
            }
        } finally {
            await handle.close();
        }
        if (offset !== file.size) throw new Error('short');
    }
}

module.exports = { AiSetup, SetupError };

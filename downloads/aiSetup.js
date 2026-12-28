// Remaster: the one-time setup. Fetches Python, the libraries and the AI's own
// files (ai/setup.json: fixed addresses, sizes and checksums), checks every one
// and puts them where the worker finds them. Everything can stop and go on.

const crypto = require('crypto');
const { setMaxListeners } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const GB = 1024 ** 3;
const RETRIES = 6;
// Unpacked, it is larger than what was fetched; and never fill a drive up.
const ROOM_BESIDES = 5 * GB;
const LIBRARIES = path.join('Lib', 'site-packages');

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
        this.installed = false;
        this.work = null;
        this.stage = null;
        this.received = 0;
        this.failure = null;
    }

    get size() { return this.options.manifest.files.reduce((sum, { size }) => sum + size, 0); }
    get python() { return path.join(this.options.dir, 'python', 'python.exe'); }
    get marker() { return path.join(this.options.dir, 'installed.json'); }
    model(name) { return path.join(this.options.dir, 'models', name); }

    async check() {
        const { version, files } = this.options.manifest;
        let marker = null;
        try { marker = JSON.parse(await fsp.readFile(this.marker, 'utf8')); } catch { /* not set up */ }
        const models = files.filter(({ kind }) => kind === 'model');
        const whole = await Promise.all(models.map(async ({ name, size }) => await sizeOf(this.model(name)) === size));
        this.installed = Boolean(marker) && marker.version === version && whole.every(Boolean) && await sizeOf(this.python) !== null;
        return this.installed;
    }

    state() {
        return {
            installed: this.installed,
            size: this.size,
            running: this.work !== null,
            stage: this.stage,
            received: this.received,
            failure: this.failure,
        };
    }

    /** Runs until everything is in place, or `stop` is called. Never fails: see `state`. */
    start() {
        if (this.installed) return Promise.resolve();
        if (this.work === null) {
            this.controller = new AbortController();
            setMaxListeners(0, this.controller.signal); // one more for every file
            this.failure = null;
            this.work = this.install(this.controller.signal).then(() => {
                this.installed = true;
                this.log('the AI is in place');
            }).catch((error) => {
                if (error.code !== 'stopped' && error.code !== 'aborted') {
                    this.failure = error instanceof SetupError ? error.code : 'failed';
                    this.log(`setting the AI up failed (${error.code || error.name})`);
                }
            }).then(() => {
                this.work = null;
                this.stage = null;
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
        this.installed = false;
        this.received = 0;
        this.failure = null;
        for (const name of ['installed.json', 'python', 'models', 'downloads', 'work']) {
            await fsp.rm(path.join(this.options.dir, name), { recursive: true, force: true, maxRetries: 5 });
        }
    }

    async install(signal) {
        const { dir, manifest, scripts } = this.options;
        const downloads = path.join(dir, 'downloads');
        await fsp.mkdir(downloads, { recursive: true });
        await fsp.mkdir(path.join(dir, 'models'), { recursive: true });

        this.stage = 'downloading';
        const target = (file) => (file.kind === 'model' ? this.model(file.name) : path.join(downloads, file.name));
        const have = new Map();
        for (const file of manifest.files) {
            const done = await sizeOf(target(file));
            have.set(file, done === file.size ? file.size : Math.min(await sizeOf(`${target(file)}.part`) || 0, file.size));
        }
        const total = () => Array.from(have.values()).reduce((sum, bytes) => sum + bytes, 0);
        this.received = total();
        const free = await this.options.freeSpace(dir);
        const wanted = this.size - this.received + ROOM_BESIDES;
        if (Number.isFinite(free) && free < wanted) throw new SetupError('space', { missing: wanted - free });

        for (const file of manifest.files) {
            if (await sizeOf(target(file)) === file.size) continue;
            await this.fetch(file, target(file), signal, (bytes) => {
                have.set(file, bytes);
                this.received = total();
            });
        }

        this.stage = 'unpacking';
        const python = path.dirname(this.python);
        await fsp.rm(this.marker, { force: true });
        await fsp.rm(python, { recursive: true, force: true, maxRetries: 5 });
        await fsp.mkdir(path.join(python, LIBRARIES), { recursive: true });
        const base = manifest.files.find(({ kind }) => kind === 'python');
        await this.run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', target(base), '-C', python], { signal });
        const wheels = manifest.files.filter(({ kind }) => kind === 'library').map(target);
        const list = path.join(downloads, 'libraries.json');
        await fsp.writeFile(list, JSON.stringify(wheels));
        await this.run(this.python, ['-I', '-B', path.join(scripts, 'unpack.py'), list, path.join(python, LIBRARIES)], { signal });
        // Windows may lack something the libraries need: better known now.
        await this.run(this.python, ['-I', '-B', '-c', 'import torch, diffusers'], { signal }).catch((error) => { throw error.code === 'stopped' ? error : new SetupError('libraries'); });
        await fsp.writeFile(`${this.marker}.part`, JSON.stringify({ version: manifest.version }));
        await fsp.rename(`${this.marker}.part`, this.marker);
        await fsp.rm(downloads, { recursive: true, force: true, maxRetries: 5 });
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
                await new Promise((resolve) => setTimeout(resolve, Math.min(30000, 1000 * 2 ** attempt)));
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

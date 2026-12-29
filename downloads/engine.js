// Downloads: the engine. Keeps the queue and its index, copies files, and
// saves what the player needs to show them with no internet.
//
// Everything is copied over HTTP and can resume: torrents from Stremio's own
// streaming server, direct links from wherever they point. policy.js decides
// what fits, what may be removed and what runs next.
//
// Direct links usually contain the person's debrid key and stop working after
// a while, so they are only ever held in memory (`links`). After a restart the
// interface looks the same file up again and hands over a new one.

const crypto = require('crypto');
const fsp = require('fs/promises');
const path = require('path');
const { NetError, openPublic, readPublic, openLocal, readLocalJson, parsePublicUrl, cleanHeaders } = require('./net');
const policy = require('./policy');
const streamKey = require('./streamKey');
const { Remaster, readRemasters } = require('./remaster');

const { MB } = policy;

const INDEX_VERSION = 1;
const TICK_MS = 3000;
const SAVE_PROGRESS_MS = 10000;
const CHECK_FILES_MS = 60000;
const CHECK_SPACE_MS = 15000;
// Without data for this long, a download needs another stream.
const STALLED_MS = 30 * 60 * 1000;
// Room is looked for again this often.
const ROOM_RETRY_MS = 60 * 1000;
const PREPARING_RETRY_MS = 60 * 1000;
// The player says what it is playing every 30 s; it is gone after this.
const PLAYING_MS = 90 * 1000;
// After streaming: the next episode, or another stream for this one, may be
// about to start.
const AFTER_STREAMING_MS = 10 * 1000;
// Re-copied after a restart, in case the last writes never reached the disk.
const REWIND_BYTES = 4 * MB;
// Debrid services answer with a short clip in place of a file they removed or
// are still preparing (see src/common/streamPreflight.js).
const CLIP_MAX_BYTES = 4 * MB;
const PREPARING_CLIP = /^downloading(?:_v\d+)?\.mp4$/i;

const MAX_ITEMS = 2000;
const MAX_META_BYTES = 6 * MB;
const MAX_IMAGE_BYTES = 12 * MB;
const MAX_SUBTITLE_BYTES = 5 * MB;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

const STATUSES = ['queued', 'downloading', 'waiting', 'paused', 'needs-stream', 'error', 'done'];
// Failures that another stream could fix, and trying the same one again won't.
const SOURCE_FAILURES = ['expired', 'removed', 'not-video', 'no-size', 'bad-address', 'not-public', 'redirects', 'no-file', 'too-big', 'stalled'];

class DownloadsError extends Error {
    constructor(code, details) {
        super(code);
        this.code = code;
        Object.assign(this, details);
    }
}

class RoomError extends DownloadsError {}

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const randomToken = (bytes) => crypto.randomBytes(bytes).toString('hex');

function text(value, max) {
    if (typeof value !== 'string') return null;
    // Add-ons sometimes put addresses in a stream's description; those can
    // hold a key, so none is kept.
    // eslint-disable-next-line no-control-regex
    const clean = value.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
    return clean ? clean.slice(0, max) : null;
}

const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
const positive = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : null);

// Trackers and DHT nodes for a torrent. Private trackers put the person's key
// in the address, so only the plain public form is saved.
const SOURCE_RE = /^(?:tracker:|dht:)?[\w.:/[\]?=&%~-]{1,500}$/i;
const PUBLIC_SOURCE_RE = /^(?:dht:[a-f0-9]{40}|tracker:(?:udp|https?|wss?):\/\/[\w.[\]:-]+(?::\d+)?(?:\/announce)?\/?)$/i;

function cleanSources(sources) {
    return (Array.isArray(sources) ? sources : [])
        .filter((source) => typeof source === 'string' && SOURCE_RE.test(source))
        .map((source) => (/^(?:tracker|dht):/i.test(source) ? source : `tracker:${source}`))
        .slice(0, 60);
}

/**
 * Splits a stream as an add-on describes it into what may be saved and what
 * only lives in memory.
 */
function readStream(stream) {
    if (!stream || typeof stream !== 'object') throw new DownloadsError('bad-stream');
    const hints = stream.behaviorHints && typeof stream.behaviorHints === 'object' ? stream.behaviorHints : {};
    const saved = {
        name: text(stream.name, 200),
        description: text(stream.description || stream.title, 1000),
        filename: text(hints.filename, 300),
        videoSize: positive(hints.videoSize),
        bingeGroup: text(hints.bingeGroup, 200),
    };
    let infoHash = stream.infoHash;
    let sources = cleanSources(stream.sources || stream.announce);
    if (typeof infoHash !== 'string' && typeof stream.url === 'string' && stream.url.startsWith('magnet:')) {
        const match = /btih:([a-f0-9]{40})/i.exec(stream.url);
        if (!match) throw new DownloadsError('bad-stream');
        infoHash = match[1];
        sources = cleanSources(new URLSearchParams(stream.url.slice(stream.url.indexOf('?') + 1)).getAll('tr'));
    }
    if (typeof infoHash === 'string') {
        if (!/^[a-f0-9]{40}$/i.test(infoHash)) throw new DownloadsError('bad-stream');
        saved.infoHash = infoHash.toLowerCase();
        saved.fileIdx = whole(stream.fileIdx);
        saved.sources = sources.filter((source) => PUBLIC_SOURCE_RE.test(source));
        return { kind: 'torrent', saved, live: { sources } };
    }
    if (typeof stream.url !== 'string') throw new DownloadsError('bad-stream');
    let url;
    try { url = parsePublicUrl(stream.url); } catch { throw new DownloadsError('bad-stream'); }
    if (/\.(?:m3u8?|mpd)$/i.test(url.pathname)) throw new DownloadsError('playlist');
    const proxyHeaders = hints.proxyHeaders && hints.proxyHeaders.request;
    return { kind: 'direct', saved, live: { url: url.href, headers: cleanHeaders(proxyHeaders) } };
}

async function exists(file) {
    try { return (await fsp.stat(file)).isFile(); } catch { return false; }
}

// The hash subtitle add-ons match a release by (OpenSubtitles'): the size plus
// the first and last 64 KB, added up as 64-bit numbers.
async function subtitlesHash(file, size) {
    const span = 64 * 1024;
    if (size < span * 2) return null;
    const handle = await fsp.open(file, 'r');
    try {
        const buffer = Buffer.alloc(span * 2);
        await handle.read(buffer, 0, span, 0);
        await handle.read(buffer, span, span, size - span);
        let sum = BigInt(size);
        for (let offset = 0; offset < buffer.length; offset += 8) sum += buffer.readBigUInt64LE(offset);
        return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
    } finally {
        await handle.close();
    }
}

// Antivirus and indexing can hold a new file for a moment.
async function retryBusy(action) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await action();
        } catch (error) {
            if (attempt >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
        }
    }
}

class Engine {
    /**
     * @param {{
     *   dataDir: string, defaultFolder: string, serverUrl: string,
     *   freeSpace: (folder: string) => Promise<number>,
     *   log?: (line: string) => void, now?: () => number,
     *   net?: object, isOnline?: () => Promise<boolean>, version?: string,
     *   remaster?: object,
     * }} options - `net` and `now` are replaced in tests; `remaster`: see remaster.js
     */
    constructor(options) {
        this.options = options;
        this.now = options.now || Date.now;
        this.log = options.log || (() => { /* silent */ });
        this.net = { openPublic, readPublic, openLocal, readLocalJson, ...(options.net || {}) };
        this.items = [];
        this.settings = { ...policy.DEFAULT_SETTINGS };
        this.folder = options.defaultFolder;
        this.chosenFolder = null;
        this.roots = [];
        this.libraryToken = randomToken(24);
        this.nextOrder = 1;
        this.links = new Map();
        this.jobs = new Map();
        this.idleSince = new Map();
        this.playing = null;
        this.quietUntil = 0;
        // Torrents nothing here reads any more, and the ones being dropped.
        this.unused = new Set();
        this.dropping = new Map();
        this.torrentsWork = true;
        this.free = null;
        this.started = false;
        this.stopped = false;
        this.timer = null;
        this.saving = Promise.resolve();
        this.lastSave = 0;
        this.lastCheck = 0;
        this.imageWork = Promise.resolve();
        this.metaIndex = new Map();
        this.recovered = null;
        this.choosing = Promise.resolve();
        this.remaster = options.remaster ? new Remaster(this, options.remaster) : null;
    }

    // ─── Start, stop, index ──────────────────────────────────────────────

    async start({ timer = true } = {}) {
        await fsp.mkdir(path.join(this.options.dataDir, 'meta'), { recursive: true });
        await fsp.mkdir(path.join(this.options.dataDir, 'images'), { recursive: true });
        await this.loadIndex();
        if (this.settings.limitBytes === null) {
            const free = await this.freeSpace(this.folder);
            // Unknown free space: leave it to be worked out next time.
            if (Number.isFinite(free)) this.settings.limitBytes = policy.defaultLimit(free);
        }
        await this.loadMetaIndex();
        for (const item of this.items) await this.recover(item);
        await this.checkFiles();
        if (this.remaster) await this.remaster.start();
        await this.save();
        this.started = true;
        if (timer) {
            this.timer = setInterval(() => { this.tick(); }, TICK_MS);
            this.tick();
        }
    }

    async stop() {
        this.stopped = true;
        clearInterval(this.timer);
        // Stopped while still starting: there may be nothing loaded to save yet.
        if (!this.started) return;
        await Promise.all(Array.from(this.jobs.keys()).map((id) => this.stopJob(id, 'shutdown')).concat(this.remaster ? this.remaster.stop() : []));
        await this.save();
        await this.imageWork.catch(() => { /* pictures are optional */ });
    }

    get indexPath() { return path.join(this.options.dataDir, 'index.json'); }

    async readIndexFile(file) {
        let raw;
        try { raw = await fsp.readFile(file, 'utf8'); } catch (error) {
            return error.code === 'ENOENT' ? undefined : null;
        }
        try {
            const data = JSON.parse(raw);
            return data && typeof data === 'object' && Array.isArray(data.items) ? data : null;
        } catch {
            return null;
        }
    }

    async loadIndex() {
        let data = await this.readIndexFile(this.indexPath);
        if (!data) {
            const damaged = data === null;
            data = await this.readIndexFile(`${this.indexPath}.bak`);
            if (damaged) {
                // Kept for a look later; the videos themselves are never touched.
                await fsp.rename(this.indexPath, `${this.indexPath}.damaged-${this.now()}`).catch(() => { /* gone */ });
                this.recovered = data ? 'backup' : 'empty';
                this.log(`index damaged, ${data ? 'using the backup' : 'starting empty'}`);
            }
        }
        if (!data) {
            this.roots = [this.folder];
            return;
        }
        this.settings = policy.mergeSettings(null, data.settings);
        // Only a folder the person picked: the default is the launcher's to say.
        if (typeof data.chosenFolder === 'string' && path.isAbsolute(data.chosenFolder)) this.folder = this.chosenFolder = data.chosenFolder;
        this.roots = Array.from(new Set((Array.isArray(data.roots) ? data.roots : [])
            .filter((root) => typeof root === 'string' && path.isAbsolute(root)).concat(this.folder)));
        if (/^[a-f0-9]{48}$/.test(data.libraryToken)) this.libraryToken = data.libraryToken;
        const seen = new Set();
        this.items = data.items.map((item) => this.readItem(item)).filter((item) => {
            if (!item || seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
        });
        this.nextOrder = Math.max(whole(data.nextOrder) || 1, ...this.items.map((item) => item.order + 1));
    }

    // One saved item, checked field by field; null when it can't be trusted.
    readItem(raw) {
        if (!raw || typeof raw !== 'object') return null;
        if (!/^[a-f0-9]{16}$/.test(raw.id) || !/^[a-f0-9]{48}$/.test(raw.token)) return null;
        if (!['torrent', 'direct'].includes(raw.kind) || !STATUSES.includes(raw.status)) return null;
        if (!this.roots.includes(raw.root) || typeof raw.file !== 'string') return null;
        if (!policy.isInside(raw.root, path.join(raw.root, raw.file))) return null;
        if (!policy.videoExtension(raw.file)) return null;
        if (typeof raw.metaId !== 'string' || typeof raw.videoId !== 'string' || typeof raw.type !== 'string') return null;
        const stream = raw.stream && typeof raw.stream === 'object' ? raw.stream : {};
        if (raw.kind === 'torrent' && !/^[a-f0-9]{40}$/.test(stream.infoHash)) return null;
        return {
            id: raw.id,
            token: raw.token,
            kind: raw.kind,
            type: raw.type,
            metaId: raw.metaId,
            videoId: raw.videoId,
            name: text(raw.name, 200) || 'Video',
            title: text(raw.title, 200),
            season: whole(raw.season),
            episode: whole(raw.episode),
            year: text(raw.year, 20),
            auto: raw.auto === true,
            batch: text(raw.batch, 40),
            order: whole(raw.order) || 0,
            status: raw.status,
            reason: text(raw.reason, 40),
            missingBytes: positive(raw.missingBytes),
            size: positive(raw.size),
            received: whole(raw.received) || 0,
            reserved: raw.reserved === true,
            addedAt: positive(raw.addedAt) || this.now(),
            doneAt: positive(raw.doneAt),
            watchedAt: positive(raw.watchedAt),
            root: raw.root,
            file: raw.file,
            sourceName: text(raw.sourceName, 300),
            videoHash: /^[a-f0-9]{16}$/.test(raw.videoHash) ? raw.videoHash : null,
            addon: { id: text(raw.addon && raw.addon.id, 200), name: text(raw.addon && raw.addon.name, 200) },
            stream: {
                name: text(stream.name, 200),
                description: text(stream.description, 1000),
                filename: text(stream.filename, 300),
                videoSize: positive(stream.videoSize),
                bingeGroup: text(stream.bingeGroup, 200),
                ...(raw.kind === 'torrent' ? {
                    infoHash: stream.infoHash,
                    fileIdx: whole(stream.fileIdx),
                    sources: cleanSources(stream.sources).filter((source) => PUBLIC_SOURCE_RE.test(source)),
                } : {}),
            },
            tried: (Array.isArray(raw.tried) ? raw.tried : []).map((key) => text(key, 300)).filter(Boolean).slice(-50),
            subtitles: (Array.isArray(raw.subtitles) ? raw.subtitles : [])
                .filter((entry) => entry && /^[a-z]{2,3}$/i.test(entry.lang) && typeof entry.file === 'string'
                    && /\.(?:srt|vtt)$/i.test(entry.file) && policy.isInside(raw.root, path.join(raw.root, entry.file)))
                .map(({ lang, file }) => ({ lang, file })),
            subtitlesChecked: raw.subtitlesChecked === true,
            remasters: readRemasters(raw, raw.id, raw.root),
        };
    }

    // Brings one item back in line with what is really on the disk.
    async recover(item) {
        if (item.status === 'done') return;
        const part = this.partPath(item);
        const partSize = await fsp.stat(part).then((stat) => stat.size, () => null);
        if (partSize === null && item.size && await fsp.stat(this.filePath(item)).then((stat) => stat.size === item.size, () => false)) {
            // Closed between renaming the finished file and saving that.
            this.finishItem(item);
            return;
        }
        if (partSize === null) {
            item.received = 0;
        } else {
            item.received = Math.max(0, Math.min(partSize, item.size || partSize) - REWIND_BYTES);
            await fsp.truncate(part, item.received).catch(() => { /* rewritten from there anyway */ });
        }
        if (!['downloading', 'queued', 'waiting'].includes(item.status)) return;
        if (item.kind === 'direct') this.setStatus(item, 'needs-stream', 'expired');
        else this.setStatus(item, 'queued', null);
    }

    save() {
        this.lastSave = this.now();
        this.saving = this.saving.then(async () => {
            const data = JSON.stringify({
                version: INDEX_VERSION,
                settings: this.settings,
                chosenFolder: this.chosenFolder,
                roots: this.roots,
                libraryToken: this.libraryToken,
                nextOrder: this.nextOrder,
                items: this.items.map(({ missing, retryAt, attempt, ...item }) => item), // eslint-disable-line no-unused-vars
            }, null, 1);
            const temporary = `${this.indexPath}.tmp`;
            const handle = await fsp.open(temporary, 'w');
            try {
                await handle.writeFile(data);
                await handle.sync();
            } finally {
                await handle.close();
            }
            await retryBusy(() => fsp.rename(this.indexPath, `${this.indexPath}.bak`)).catch((error) => {
                if (error.code !== 'ENOENT') throw error;
            });
            await retryBusy(() => fsp.rename(temporary, this.indexPath));
        }).catch((error) => {
            this.log(`could not save the index (${error.code || error.message})`);
        });
        return this.saving;
    }

    // ─── Lookups ─────────────────────────────────────────────────────────

    find(id) {
        const item = this.items.find((candidate) => candidate.id === id);
        if (!item) throw new DownloadsError('not-found');
        return item;
    }

    filePath(item) { return path.join(item.root, item.file); }
    partPath(item) { return `${this.filePath(item)}.part`; }

    async freeSpace(folder) {
        try {
            const free = await this.options.freeSpace(folder);
            return Number.isFinite(free) ? free : NaN;
        } catch {
            return NaN;
        }
    }

    playingNow() {
        return this.playing && this.now() - this.playing.at < PLAYING_MS ? this.playing : null;
    }

    // `infoHash` is the torrent being watched, null when it isn't one, and
    // missing while the player doesn't know yet. `still`: open, but left paused.
    setPlaying({ id, streaming, infoHash, still }) {
        const item = typeof id === 'string' ? this.items.find((candidate) => candidate.id === id) : null;
        const torrent = typeof infoHash === 'string' ? infoHash.toLowerCase() : infoHash;
        const before = this.playingNow();
        if (before && before.streaming && streaming !== true) this.quietUntil = this.now() + AFTER_STREAMING_MS;
        this.playing = item || torrent || streaming === true ? { id: item ? item.id : null, streaming: streaming === true, torrent, still: still === true, at: this.now() } : null;
        this.tick();
    }

    setStatus(item, status, reason, details) {
        item.status = status;
        item.reason = reason || null;
        item.missingBytes = details && details.missingBytes ? details.missingBytes : null;
        item.retryAt = details && details.retryAt ? details.retryAt : null;
        if (status === 'done' || status === 'error' || status === 'needs-stream') item.reserved = false;
    }

    hasMeta(item) { return this.metaIndex.has(`${item.type}:${item.metaId}`); }

    // ─── Adding ──────────────────────────────────────────────────────────

    // One at a time: two adds at once must not see the same name as free, or
    // both miss that the episode is already there.
    inTurn(action) {
        const result = this.choosing.then(action);
        this.choosing = result.catch(() => { /* reported to whoever asked */ });
        return result;
    }

    /**
     * Queue one film or episode.
     * @returns {Promise<{ id: string, existing?: boolean }>}
     */
    add(input) { return this.inTurn(() => this.addNow(input)); }

    /** Give a download another stream, or a fresh link to the same one. */
    async setSource(id, input) {
        const item = this.find(id);
        // Refuse a bad one before stopping what is running.
        readStream(input.stream);
        // Stopped before taking a turn: the copy itself takes turns to choose
        // its file name, so waiting for it in one would never end.
        await this.stopJob(id, 'source');
        this.setStatus(item, 'paused', null);
        return this.inTurn(() => this.setSourceNow(id, input));
    }

    async addNow(input) {
        const type = text(input && input.type, 40);
        const metaId = text(input && input.metaId, 200);
        const videoId = text(input && input.videoId, 200);
        if (!type || !metaId || !videoId) throw new DownloadsError('bad-request');
        const { kind, saved, live } = readStream(input.stream);
        const auto = input.auto === true;
        const existing = this.items.find((item) => item.type === type && item.videoId === videoId);
        if (existing) {
            // Asking for an automatic one by hand makes it the person's own,
            // so it is never cleaned up.
            if (!auto && existing.auto) existing.auto = false;
            if (['error', 'needs-stream'].includes(existing.status) || existing.missing === 'file') {
                await this.setSourceNow(existing.id, input);
            } else {
                await this.save();
            }
            return { id: existing.id, existing: true };
        }
        if (this.items.length >= MAX_ITEMS) throw new DownloadsError('too-many');

        const item = {
            id: randomToken(8),
            token: randomToken(24),
            kind,
            type,
            metaId,
            videoId,
            name: text(input.name, 200) || 'Video',
            title: text(input.title, 200),
            season: whole(input.season),
            episode: whole(input.episode),
            year: text(input.year, 20),
            auto,
            batch: text(input.batch, 40),
            order: this.nextOrder++,
            status: 'queued',
            reason: null,
            missingBytes: null,
            size: null,
            received: 0,
            reserved: false,
            addedAt: this.now(),
            doneAt: null,
            watchedAt: null,
            root: this.folder,
            file: null,
            // The file's name where it came from, when the add-on didn't say.
            sourceName: null,
            videoHash: null,
            addon: { id: text(input.addon && input.addon.id, 200), name: text(input.addon && input.addon.name, 200) },
            stream: saved,
            tried: [],
            subtitles: [],
            subtitlesChecked: false,
            remasters: [],
        };
        item.file = await this.chooseFile(item, policy.videoExtension(saved.filename) || 'mkv');
        this.links.set(item.id, live);
        this.items.push(item);
        await this.save();
        this.fetchImages(`${type}:${metaId}`);
        this.tick();
        return { id: item.id };
    }

    // A path below the downloads folder that no other download and no file
    // already there uses.
    async chooseFile(item, extension) {
        const { folder, base } = policy.fileNames(item);
        const taken = new Set(this.items.filter((other) => other.id !== item.id && other.root === item.root)
            .map((other) => other.file.toLowerCase()));
        for (let number = 1; number < 1000; number++) {
            const file = path.join(folder, `${base}${number > 1 ? ` (${number})` : ''}.${extension}`);
            const full = path.join(item.root, file);
            if (!policy.isInside(item.root, full)) throw new DownloadsError('bad-name');
            if (taken.has(file.toLowerCase())) continue;
            if (await exists(full) || await exists(`${full}.part`)) continue;
            return file;
        }
        throw new DownloadsError('bad-name');
    }

    async useExtension(item, extension) {
        if (extension === policy.videoExtension(item.file)) return;
        const file = await this.chooseFile(item, extension);
        await this.moveSubtitles(item, file);
        item.file = file;
    }

    async setSourceNow(id, input) {
        const item = this.find(id);
        const { kind, saved, live } = readStream(input.stream);
        const before = streamKey(item.stream);
        const same = kind === item.kind && streamKey(saved) === before;
        if (!same) {
            item.tried = item.tried.filter((key) => key !== before).concat(before).slice(-50);
            await this.deleteFile(item, this.partPath(item));
            item.received = 0;
            item.size = null;
            item.reserved = false;
            item.sourceName = null;
        }
        item.kind = kind;
        item.stream = saved;
        item.missing = undefined;
        item.doneAt = null;
        if (input.addon) item.addon = { id: text(input.addon.id, 200), name: text(input.addon.name, 200) };
        const extension = policy.videoExtension(saved.filename);
        if (!same && extension) await this.useExtension(item, extension);
        this.links.set(id, live);
        this.idleSince.delete(id);
        item.attempt = 0;
        this.setStatus(item, 'queued', null);
        await this.save();
        this.tick();
    }

    // ─── What the person can do to a download ────────────────────────────

    async pause(id) {
        const item = this.find(id);
        if (item.status === 'done') return;
        await this.stopJob(id, 'pause');
        this.idleSince.delete(id);
        this.setStatus(item, 'paused', null);
        await this.save();
        this.tick();
    }

    async resume(id) {
        const item = this.find(id);
        if (item.status === 'downloading' || (item.status === 'done' && !item.missing)) return;
        if (item.missing) {
            item.missing = undefined;
            item.received = 0;
        }
        item.attempt = 0;
        this.idleSince.delete(id);
        if (item.kind === 'direct' && !this.links.has(id)) this.setStatus(item, 'needs-stream', 'expired');
        else this.setStatus(item, 'queued', null);
        await this.save();
        this.tick();
    }

    /** The interface looked for another stream and there is none to try. */
    async giveUp(id, reason) {
        const item = this.find(id);
        if (item.status !== 'needs-stream') return;
        this.setStatus(item, 'error', ['no-stream', ...SOURCE_FAILURES].includes(reason) ? reason : 'no-stream');
        await this.save();
    }

    async setWatched(id, watched) {
        const item = this.find(id);
        const watchedAt = watched ? item.watchedAt || this.now() : null;
        if (watchedAt === item.watchedAt) return;
        item.watchedAt = watchedAt;
        await this.save();
        this.tick();
    }

    async remove(id) {
        const item = this.find(id);
        const playing = this.playingNow();
        if (playing && playing.id === id) throw new DownloadsError('playing');
        // Forgetting it now would leave the file behind on that drive for good.
        await this.requireDrive(item);
        await this.stopJob(id, 'remove');
        await this.deleteItem(item);
        this.tick();
    }

    async deleteItem(item) {
        if (this.remaster) await this.remaster.forget(item);
        else for (const { file } of item.remasters) if (file) await this.deleteFile(item, path.join(item.root, file));
        await this.deleteFile(item, this.partPath(item));
        for (const { file } of item.subtitles) await this.deleteFile(item, path.join(item.root, file));
        if (item.status === 'done') await this.deleteFile(item, this.filePath(item));
        // Only ever an empty folder of ours: rmdir refuses anything else.
        const folder = path.dirname(this.filePath(item));
        if (policy.isInside(item.root, folder)) await fsp.rmdir(folder).catch(() => { /* not empty, or gone */ });
        this.items = this.items.filter((other) => other !== item);
        this.links.delete(item.id);
        this.idleSince.delete(item.id);
        await this.save();
        await this.forgetMeta(item);
        this.log(`removed ${this.label(item)}`);
    }

    // The only place a file is deleted. `file` has to be one this item owns,
    // below a folder downloads were saved to, and reached without a link
    // leading out of it.
    async deleteFile(item, file) {
        const made = item.remasters.filter((remaster) => remaster.file).map((remaster) => path.join(item.root, remaster.file));
        const own = [this.filePath(item), this.partPath(item), ...item.subtitles.map((entry) => path.join(item.root, entry.file)), ...made.flatMap((one) => [one, `${one}.part`])];
        const kind = /\.(?:srt|vtt)$/i.test(file) || policy.videoExtension(file.replace(/\.part$/, ''));
        if (!own.includes(file) || !kind || !this.roots.includes(item.root) || !policy.isInside(item.root, file)) {
            throw new DownloadsError('unsafe-delete');
        }
        let stat;
        try { stat = await fsp.lstat(file); } catch (error) {
            if (error.code === 'ENOENT') return;
            throw new DownloadsError('in-use');
        }
        if (!stat.isFile()) throw new DownloadsError('unsafe-delete');
        const [realRoot, realFolder] = await Promise.all([fsp.realpath(item.root), fsp.realpath(path.dirname(file))]);
        if (realFolder !== realRoot && !policy.isInside(realRoot, realFolder)) throw new DownloadsError('unsafe-delete');
        try {
            await retryBusy(() => fsp.unlink(file));
        } catch (error) {
            if (error.code !== 'ENOENT') throw new DownloadsError('in-use');
        }
    }

    async setSettings(patch) {
        const { folder, ...rest } = patch || {};
        if (typeof folder === 'string' && folder !== this.folder) await this.setFolder(folder);
        this.settings = policy.mergeSettings(this.settings, rest);
        // Whatever was waiting for room gets another look at once.
        this.items.forEach((item) => {
            if (item.status === 'waiting' && ['limit', 'floor'].includes(item.reason)) item.retryAt = null;
        });
        await this.save();
        this.tick();
    }

    // New downloads go to the new folder; finished ones stay where they are.
    async setFolder(folder) {
        const next = path.resolve(folder);
        if (!path.isAbsolute(folder) || next === path.parse(next).root || next.startsWith('\\\\?\\')) throw new DownloadsError('bad-folder');
        const windows = process.env.SystemRoot;
        if (windows && (next.toLowerCase() === windows.toLowerCase() || policy.isInside(windows, next))) throw new DownloadsError('bad-folder');
        try {
            await fsp.mkdir(next, { recursive: true });
            const probe = path.join(next, `.neo-${randomToken(4)}.tmp`);
            await fsp.writeFile(probe, '');
            await fsp.unlink(probe);
        } catch {
            throw new DownloadsError('bad-folder');
        }
        this.folder = this.chosenFolder = next;
        this.roots = Array.from(new Set(this.roots.concat(next)));
        this.free = null;
    }

    // ─── Queue ───────────────────────────────────────────────────────────

    label(item) {
        return item.season !== null && item.episode !== null ? `${item.name} S${item.season}E${item.episode}` : item.name;
    }

    tick() {
        if (this.stopped) return;
        const now = this.now();
        const playing = this.playingNow();
        // What is being watched gets the whole connection.
        const hold = Boolean(playing && playing.streaming) || now < this.quietUntil;
        if (hold) {
            for (const [id, job] of this.jobs) {
                if (job.stopping) continue;
                this.stopJob(id, 'hold').then(() => {
                    if (job.item.status === 'downloading') {
                        // The wait doesn't count as a source that gives nothing.
                        this.idleSince.delete(id);
                        this.setStatus(job.item, 'queued', 'streaming');
                    }
                    this.tick();
                });
            }
        }
        if (this.settings.removeAfterWatching) {
            const [finished] = policy.removable(this.items, playing && playing.id);
            if (finished && !this.cleaning) {
                this.cleaning = this.deleteItem(finished)
                    .catch((error) => this.log(`could not remove ${this.label(finished)} (${error.code})`))
                    .then(() => { this.cleaning = null; });
            }
        }
        policy.nextToStart(this.items, { now, hold })
            .filter((id) => !this.jobs.has(id))
            .forEach((id) => this.startJob(this.find(id)));
        this.dropTorrents();
        if (this.remaster) this.remaster.tick();
        if (this.jobs.size > 0 && now - this.lastSave > SAVE_PROGRESS_MS) this.save();
        if (now - this.lastCheck > CHECK_FILES_MS) this.checkFiles();
    }

    startJob(item) {
        const controller = new AbortController();
        const job = { item, controller, stopping: null, samples: [], gotData: false };
        this.setStatus(item, 'downloading', null);
        if (!this.idleSince.has(item.id)) this.idleSince.set(item.id, this.now());
        this.jobs.set(item.id, job);
        job.promise = this.copy(item, job)
            .then(() => {
                this.finishItem(item);
                this.log(`finished ${this.label(item)}`);
            }, (error) => this.onFailure(item, job, error))
            .then(() => {
                this.jobs.delete(item.id);
                return this.save();
            })
            .then(() => { this.tick(); });
    }

    async stopJob(id, why) {
        const job = this.jobs.get(id);
        if (!job) return;
        const { infoHash } = job.item.stream;
        job.stopping = why;
        job.controller.abort();
        await job.promise;
        // Dropped by the next tick, unless that starts another part of it.
        if (infoHash) this.unused.add(infoHash);
    }

    // Stremio's server fetches the whole file once it has been opened, and goes
    // on at full speed after nobody reads it. Dropping a torrent ends everything
    // that reads from it, so never the one being watched: a season is often a
    // single torrent.
    dropTorrents() {
        if (this.stopped || this.unused.size === 0) return;
        const playing = this.playingNow();
        // The next episode may be in the same torrent.
        if (!playing && this.now() < this.quietUntil) return;
        const reading = new Set(Array.from(this.jobs.values(), ({ item }) => item.stream.infoHash));
        for (const infoHash of this.unused) {
            if (!reading.has(infoHash)) {
                if (playing && (playing.torrent === undefined || playing.torrent === infoHash)) continue;
                this.dropping.set(infoHash, this.net.readLocalJson(`${this.options.serverUrl}/${infoHash}/remove`, { timeoutMs: 5000 })
                    .catch(() => { /* the server ends it by itself after a minute */ })
                    .then(() => { this.dropping.delete(infoHash); }));
            }
            this.unused.delete(infoHash);
        }
    }

    finishItem(item) {
        item.received = item.size;
        item.doneAt = this.now();
        item.attempt = 0;
        this.links.delete(item.id);
        this.idleSince.delete(item.id);
        this.setStatus(item, 'done', null);
    }

    async onFailure(item, job, error) {
        // Stopped on purpose: whoever asked sets the status.
        if (job.stopping) return;
        const now = this.now();
        if (error instanceof RoomError) {
            item.reserved = false;
            this.setStatus(item, 'waiting', error.code, { missingBytes: error.missingBytes, retryAt: now + ROOM_RETRY_MS });
            return;
        }
        if (job.gotData) {
            item.attempt = 0;
            this.idleSince.set(item.id, now);
        }
        let code = error instanceof NetError || error instanceof DownloadsError ? error.code : error && error.code === 'ENOSPC' ? 'floor' : 'disk';
        if (code === 'floor') {
            this.setStatus(item, 'waiting', 'floor', { retryAt: now + ROOM_RETRY_MS });
            return;
        }
        // No internet is not the stream's fault, however long it lasts.
        const offline = code === 'dns' || (code !== 'disk' && this.options.isOnline && now - this.idleSince.get(item.id) > STALLED_MS && !(await this.options.isOnline()));
        if (offline) {
            code = 'offline';
            this.idleSince.set(item.id, now);
        } else if (now - this.idleSince.get(item.id) > STALLED_MS && code !== 'disk') {
            code = 'stalled';
        }
        if (SOURCE_FAILURES.includes(code)) {
            // The same file under a fresh link, or for automatic and season
            // downloads the next best stream: the interface can look for it.
            // A single one the person picked stops and says why instead.
            const ask = code === 'expired' || item.auto || item.batch;
            this.links.delete(item.id);
            this.setStatus(item, ask ? 'needs-stream' : 'error', code);
            this.log(`${this.label(item)}: ${code}`);
            return;
        }
        if (code === 'preparing') {
            this.setStatus(item, 'waiting', 'preparing', { retryAt: now + PREPARING_RETRY_MS });
            return;
        }
        const attempt = item.attempt || 0;
        item.attempt = attempt + 1;
        this.setStatus(item, 'queued', code, { retryAt: now + policy.retryDelayMs(attempt) });
    }

    // Reserves the full size, removing watched automatic downloads if that is
    // what it takes.
    async makeRoom(item) {
        const freeBytes = await this.freeSpace(item.root);
        const playing = this.playingNow();
        const room = policy.checkRoom({
            item,
            items: this.items,
            limitBytes: this.settings.limitBytes === null ? policy.defaultLimit(freeBytes) : this.settings.limitBytes,
            floorBytes: this.settings.floorBytes,
            freeBytes,
            playingId: playing && playing.id,
        });
        if (!room.ok) throw new RoomError(room.reason, { missingBytes: room.missingBytes });
        for (const id of room.remove) await this.deleteItem(this.find(id));
        item.reserved = true;
    }

    // ─── Copying ─────────────────────────────────────────────────────────

    async copy(item, job) {
        const { signal } = job.controller;
        const checkStopped = () => { if (signal.aborted) throw new NetError('aborted'); };
        await this.requireDrive(item);
        // Waiting for room: no need to bother the source again until there is.
        if (item.size && !item.reserved) await this.makeRoom(item);
        const torrent = item.kind === 'torrent' ? await this.prepareTorrent(item, signal) : null;
        checkStopped();
        if (torrent) this.useSize(item, torrent.size, torrent.name);
        if (torrent && !item.reserved) await this.makeRoom(item);

        // The file on the disk is the truth about how far this got.
        const partSize = await fsp.stat(this.partPath(item)).then((stat) => stat.size, () => 0);
        item.received = Math.min(item.received, partSize);

        let opened = await this.openSource(item, torrent, signal);
        if (opened.restart) {
            item.received = 0;
            item.reserved = false;
            opened = await this.openSource(item, torrent, signal);
            if (opened.restart) throw new NetError('bad-answer');
        }
        const { response } = opened;
        try {
            if (!item.reserved) await this.makeRoom(item);
            checkStopped();
            if (item.received === 0) await this.inTurn(() => this.useExtension(item, policy.videoExtension(item.stream.filename, item.sourceName) || 'mkv'));
            const part = this.partPath(item);
            await fsp.mkdir(path.dirname(part), { recursive: true });
            const handle = await fsp.open(part, item.received > 0 ? 'r+' : 'w');
            try {
                await handle.truncate(item.received);
                await this.pump(item, job, response, handle);
                await handle.sync();
            } finally {
                await handle.close();
            }
        } finally {
            response.destroy();
        }
        if (item.received !== item.size) throw new NetError('short');
        const part = this.partPath(item);
        if (await exists(this.filePath(item))) {
            // Someone put a file there meanwhile; renaming would replace it.
            const file = await this.inTurn(() => this.chooseFile(item, policy.videoExtension(item.file)));
            await this.moveSubtitles(item, file);
            item.file = file;
        }
        await retryBusy(() => fsp.rename(part, this.filePath(item)));
        item.videoHash = await subtitlesHash(this.filePath(item), item.size).catch(() => null);
    }

    async requireDrive(item) {
        const drive = path.parse(item.root).root;
        if (!(await fsp.stat(drive).then(() => true, () => false))) throw new DownloadsError('drive-missing');
    }

    async pump(item, job, response, handle) {
        let position = item.received;
        let first = position === 0;
        let checkedSpace = this.now();
        for await (const chunk of response) {
            if (job.controller.signal.aborted) throw new NetError('aborted');
            if (first) {
                first = false;
                // A page or a playlist served as if it were the video.
                if (/^\s*(?:<!doctype|<html|<\?xml|#extm3u|\{")/i.test(chunk.subarray(0, 64).toString('latin1'))) throw new NetError('not-video');
            }
            if (position + chunk.length > item.size) throw new NetError('bad-answer');
            let written = 0;
            while (written < chunk.length) {
                const { bytesWritten } = await handle.write(chunk, written, chunk.length - written, position);
                written += bytesWritten;
                position += bytesWritten;
            }
            item.received = position;
            job.gotData = true;
            const now = this.now();
            this.idleSince.set(item.id, now);
            const last = job.samples[job.samples.length - 1];
            if (!last || now - last.at >= 500) {
                job.samples.push({ at: now, received: position });
                while (job.samples.length > 2 && now - job.samples[0].at > 10000) job.samples.shift();
            }
            if (now - checkedSpace > CHECK_SPACE_MS) {
                checkedSpace = now;
                // Something else is filling the drive.
                if (await this.freeSpace(item.root) < this.settings.floorBytes) throw new RoomError('floor');
            }
        }
    }

    // The size is known now, and may differ from last time's (another file
    // behind the same description): then what was copied is of no use.
    useSize(item, size, name) {
        if (item.size !== size) {
            item.received = item.size ? 0 : item.received;
            item.reserved = false;
            item.size = size;
        }
        if (name) item.sourceName = text(name, 300);
        const most = item.type === 'series' ? this.settings.autoMaxEpisodeBytes : this.settings.autoMaxMovieBytes;
        if (item.auto && size > most) throw new DownloadsError('too-big');
    }

    async prepareTorrent(item, signal) {
        await this.dropping.get(item.stream.infoHash);
        const live = this.links.get(item.id);
        // Most add-ons name no trackers. The server then has a list of its own,
        // but only when it isn't sent one.
        const named = Array.from(new Set([...((live && live.sources) || []), ...item.stream.sources]));
        const trackers = named.some((source) => source.startsWith('tracker:'));
        const answer = await this.net.readLocalJson(`${this.options.serverUrl}/${item.stream.infoHash}/create`, {
            method: 'POST',
            json: {
                torrent: { infoHash: item.stream.infoHash },
                ...(trackers ? { peerSearch: { sources: Array.from(new Set([`dht:${item.stream.infoHash}`, ...named])), min: 40, max: 200 } } : {}),
                guessFileIdx: item.stream.fileIdx === null ?
                    (item.season !== null && item.episode !== null ? { season: item.season, episode: item.episode } : {})
                    : false,
            },
            // Finding a torrent's details can take a while with few peers.
            timeoutMs: 180000,
            signal,
        });
        if (!answer || typeof answer !== 'object' || !('infoHash' in answer)) {
            this.torrentsWork = false;
            throw new DownloadsError('server-changed');
        }
        this.torrentsWork = true;
        if (!Array.isArray(answer.files) || answer.files.length === 0) throw new NetError('timeout');
        const index = item.stream.fileIdx === null ? answer.guessedFileIdx : item.stream.fileIdx;
        const file = answer.files[index];
        if (!file || !positive(file.length) || !policy.videoExtension(file.name)) throw new DownloadsError('no-file');
        return { index, size: file.length, name: file.name };
    }

    async openSource(item, torrent, signal) {
        const offset = item.received;
        let response;
        if (torrent) {
            response = await this.net.openLocal(`${this.options.serverUrl}/${item.stream.infoHash}/${torrent.index}`, { offset, timeoutMs: 120000, signal });
        } else {
            const link = this.links.get(item.id);
            if (!link || !link.url) throw new NetError('expired');
            response = await this.net.openPublic(link.url, { headers: link.headers, offset, signal });
        }
        try {
            return this.readAnswer(item, response, offset, Boolean(torrent));
        } catch (error) {
            response.destroy();
            throw error;
        }
    }

    readAnswer(item, response, offset, torrent) {
        const status = response.statusCode;
        const type = String(response.headers['content-type'] || '').toLowerCase();
        const restart = () => {
            response.destroy();
            return { restart: true };
        };
        if (status === 416) return restart();
        if (status !== 200 && status !== 206) {
            if (!torrent && [400, 401, 403, 404, 410, 451].includes(status)) throw new NetError('expired');
            throw new NetError('status', { status });
        }
        let total = null;
        if (status === 206) {
            const range = /^bytes (\d+)-\d+\/(\d+)$/i.exec(response.headers['content-range'] || '');
            if (!range || Number(range[1]) !== offset) throw new NetError('bad-answer');
            total = Number(range[2]);
        } else {
            total = positive(Number(response.headers['content-length']));
            // The whole file, from its start.
            if (offset > 0) return restart();
        }
        if (!torrent) {
            const name = path.posix.basename(response.finalUrl ? decodeURIComponentSafe(response.finalUrl.pathname) : '');
            if (total !== null && total <= CLIP_MAX_BYTES) throw new NetError(PREPARING_CLIP.test(name) ? 'preparing' : 'removed');
            if (/mpegurl|dash\+xml/.test(type)) throw new NetError('not-video');
            if (/^(?:text\/|application\/(?:json|xml|xhtml))/.test(type)) throw new NetError('not-video');
            if (total === null) throw new NetError('no-size');
            if (item.size && item.size !== total && offset > 0) {
                item.size = null;
                return restart();
            }
            this.useSize(item, total, policy.videoExtension(name) ? name : null);
        } else if (total !== item.size) {
            throw new NetError('bad-answer');
        }
        return { response };
    }

    // ─── Files on the disk ───────────────────────────────────────────────

    // A finished file can be moved or deleted by hand, or be on a drive that
    // isn't plugged in now. Neither removes it from the list.
    async checkFiles() {
        this.lastCheck = this.now();
        for (const item of this.items) {
            if (item.status !== 'done') continue;
            const size = await fsp.stat(this.filePath(item)).then((stat) => stat.size, () => null);
            if (size !== null) item.missing = size === item.size ? undefined : 'file';
            else item.missing = await fsp.stat(item.root).then(() => 'file', () => 'drive');
            // Remastered copies that were deleted by hand; not those on a drive that is away.
            if (item.missing === 'drive') continue;
            for (const remaster of item.remasters) {
                const atIt = this.remaster !== null && this.remaster.isAt(remaster);
                if (remaster.made && !atIt && !await exists(path.join(item.root, remaster.file))) item.remasters = item.remasters.filter((other) => other !== remaster);
            }
        }
        this.free = await this.freeSpace(this.folder);
    }

    // ─── Details, pictures and subtitles for offline ─────────────────────

    metaFile(key) { return path.join(this.options.dataDir, 'meta', `${sha1(key)}.json`); }

    async loadMetaIndex() {
        const wanted = new Set(this.items.map((item) => `${item.type}:${item.metaId}`));
        for (const key of wanted) {
            const saved = await fsp.readFile(this.metaFile(key), 'utf8').then(JSON.parse).catch(() => null);
            if (saved && saved.meta && typeof saved.meta === 'object') this.indexMeta(key, saved.meta, saved.images || {});
        }
    }

    // What the list of downloads needs from the details, without reading them
    // from the disk each time.
    indexMeta(key, meta, images) {
        this.metaIndex.set(key, {
            images,
            poster: meta.poster || null,
            thumbnails: new Map((meta.videos || []).filter((video) => video && video.thumbnail).map((video) => [video.id, video.thumbnail])),
        });
    }

    // The addresses of an item's pictures where they came from; `images` in
    // the index maps those to files here.
    picturesOf(item) {
        const entry = this.metaIndex.get(`${item.type}:${item.metaId}`);
        if (!entry) return { poster: null, thumbnail: null, images: {} };
        return { poster: entry.poster, thumbnail: entry.thumbnails.get(item.videoId) || null, images: entry.images };
    }

    /** Save a show or film's details, in the form an add-on returns them. */
    async saveMeta({ type, id, meta }) {
        const key = `${type}:${id}`;
        if (!meta || typeof meta !== 'object' || typeof meta.name !== 'string') throw new DownloadsError('bad-request');
        if (!this.items.some((item) => `${item.type}:${item.metaId}` === key)) throw new DownloadsError('not-found');
        const kept = {
            ...meta,
            id,
            type,
            // Streams inside details can carry links with keys in them.
            videos: (Array.isArray(meta.videos) ? meta.videos : []).map(({ streams, ...video }) => video), // eslint-disable-line no-unused-vars
        };
        const images = (this.metaIndex.get(key) || { images: {} }).images;
        const json = JSON.stringify({ meta: kept, images });
        if (json.length > MAX_META_BYTES) throw new DownloadsError('too-big');
        await fsp.writeFile(this.metaFile(key), json);
        this.indexMeta(key, kept, images);
        this.fetchImages(key);
    }

    async readMeta(type, id) {
        const key = `${type}:${id}`;
        if (!this.metaIndex.has(key)) return null;
        return fsp.readFile(this.metaFile(key), 'utf8').then(JSON.parse).catch(() => null);
    }

    fetchImages(key) {
        this.imageWork = this.imageWork.then(async () => {
            const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
            const saved = await this.readMeta(type, id);
            if (!saved) return;
            const episodes = new Set(this.items.filter((item) => item.type === type && item.metaId === id).map((item) => item.videoId));
            const wanted = [saved.meta.poster, saved.meta.background, saved.meta.logo]
                .concat(saved.meta.videos.filter((video) => episodes.has(video.id)).map((video) => video.thumbnail))
                .filter((url) => typeof url === 'string' && /^https?:/i.test(url));
            const { images } = this.metaIndex.get(key);
            let changed = false;
            for (const url of new Set(wanted)) {
                if (this.stopped) break;
                if (images[url] && await exists(path.join(this.options.dataDir, 'images', images[url]))) continue;
                try {
                    const { body, contentType } = await this.net.readPublic(url, { maxBytes: MAX_IMAGE_BYTES });
                    const extension = IMAGE_TYPES[contentType.split(';')[0].trim().toLowerCase()];
                    if (!extension) continue;
                    const file = `${sha1(url)}.${extension}`;
                    await fsp.writeFile(path.join(this.options.dataDir, 'images', file), body);
                    images[url] = file;
                    changed = true;
                } catch { /* a missing picture is only a missing picture */ }
            }
            if (changed && this.metaIndex.has(key)) await fsp.writeFile(this.metaFile(key), JSON.stringify({ meta: saved.meta, images }));
        }).catch((error) => { this.log(`pictures: ${error.code || 'failed'}`); });
        return this.imageWork;
    }

    // Once a show's last download is gone, so are its details and pictures.
    async forgetMeta({ type, metaId }) {
        const key = `${type}:${metaId}`;
        if (this.items.some((item) => `${item.type}:${item.metaId}` === key)) return;
        const entry = this.metaIndex.get(key);
        this.metaIndex.delete(key);
        await fsp.unlink(this.metaFile(key)).catch(() => { /* never saved */ });
        if (!entry) return;
        const used = new Set(Array.from(this.metaIndex.values()).flatMap(({ images }) => Object.values(images)));
        for (const file of Object.values(entry.images)) {
            if (used.has(file) || !/^[a-f0-9]{40}\.[a-z]+$/.test(file)) continue;
            await fsp.unlink(path.join(this.options.dataDir, 'images', file)).catch(() => { /* gone */ });
        }
    }

    /**
     * Fetch subtitles and save them beside the video, for each language the
     * first that works of `url` and then `others`.
     */
    async saveSubtitles(id, list) {
        const item = this.find(id);
        const base = item.file.replace(/\.[^.]+$/, '');
        let failed = 0;
        for (const { lang, url, others } of (Array.isArray(list) ? list : []).slice(0, 10)) {
            if (typeof url !== 'string' || !/^[a-z]{2,3}$/i.test(lang)) continue;
            try {
                const body = await this.readSubtitles([url].concat(Array.isArray(others) ? others.slice(0, 5) : []));
                const content = body.toString('latin1');
                const same = item.subtitles.filter((entry) => entry.lang === lang.toLowerCase()).length;
                const file = `${base}.${lang.toLowerCase()}${same > 0 ? `.${same + 1}` : ''}.${/^\W{0,3}WEBVTT/.test(content) ? 'vtt' : 'srt'}`;
                const full = path.join(item.root, file);
                if (!policy.isInside(item.root, full)) throw new DownloadsError('bad-name');
                await fsp.mkdir(path.dirname(full), { recursive: true });
                // Never over a file of the person's own.
                await fsp.writeFile(full, body, { flag: 'wx' });
                if (!this.items.includes(item)) {
                    await fsp.unlink(full);
                    return;
                }
                item.subtitles.push({ lang: lang.toLowerCase(), file });
            } catch (error) {
                if (error.code !== 'EEXIST') failed++;
            }
        }
        // Left unchecked when a fetch failed, so it is tried again later.
        item.subtitlesChecked = failed === 0;
        await this.save();
    }

    async readSubtitles(urls) {
        let problem;
        for (const url of urls) {
            try {
                const { body } = await this.net.readPublic(url, { maxBytes: MAX_SUBTITLE_BYTES });
                if (body.toString('latin1').includes('-->')) return body;
                problem = new NetError('not-subtitles');
            } catch (error) {
                problem = error;
            }
        }
        throw problem;
    }

    async moveSubtitles(item, file) {
        const from = item.file.replace(/\.[^.]+$/, '');
        const to = file.replace(/\.[^.]+$/, '');
        if (from === to) return;
        for (const entry of item.subtitles) {
            const next = `${to}${entry.file.slice(from.length)}`;
            try {
                await fsp.rename(path.join(item.root, entry.file), path.join(item.root, next));
                entry.file = next;
            } catch { /* stays under its old name */ }
        }
    }

    // ─── What the interface sees ─────────────────────────────────────────

    speedOf(id) {
        const job = this.jobs.get(id);
        if (!job || job.samples.length < 2) return 0;
        const first = job.samples[0];
        const last = job.samples[job.samples.length - 1];
        if (this.now() - last.at > 10000) return 0;
        return Math.max(0, Math.round((last.received - first.received) / Math.max(1, last.at - first.at) * 1000));
    }

    state() {
        return {
            version: this.options.version || null,
            settings: this.settings,
            folder: this.folder,
            usedBytes: policy.usedBytes(this.items),
            committedBytes: policy.committedBytes(this.items),
            freeBytes: Number.isFinite(this.free) ? this.free : null,
            torrentsWork: this.torrentsWork,
            remaster: this.remaster ? this.remaster.state() : null,
            recovered: this.recovered,
            libraryToken: this.libraryToken,
            items: this.items.map((item) => ({
                id: item.id,
                token: item.token,
                kind: item.kind,
                type: item.type,
                metaId: item.metaId,
                videoId: item.videoId,
                name: item.name,
                title: item.title,
                season: item.season,
                episode: item.episode,
                year: item.year,
                auto: item.auto,
                batch: item.batch,
                order: item.order,
                status: item.status,
                reason: item.reason,
                missingBytes: item.missingBytes,
                missing: item.missing || null,
                size: item.size,
                received: item.received,
                speed: this.speedOf(item.id),
                addedAt: item.addedAt,
                doneAt: item.doneAt,
                watchedAt: item.watchedAt,
                fileName: path.basename(item.file),
                sourceName: item.sourceName,
                videoHash: item.videoHash,
                addon: item.addon,
                stream: item.stream,
                tried: item.tried,
                subtitles: item.subtitles.map(({ lang }) => lang),
                subtitlesChecked: item.subtitlesChecked,
                remasters: this.remaster ? this.remaster.itemStates(item) : [],
                hasDetails: this.hasMeta(item),
                offline: item.status === 'done' && !item.missing && this.hasMeta(item),
            })),
        };
    }

    // For the launcher: is there anything it can finish without the interface?
    summary() {
        const active = this.items.filter((item) => ['queued', 'downloading'].includes(item.status)
            || (item.status === 'waiting' && item.reason === 'preparing'));
        const total = active.reduce((sum, item) => sum + (item.size || 0), 0);
        const received = active.reduce((sum, item) => sum + (item.size ? item.received : 0), 0);
        const percent = total > 0 ? Math.floor(received / total * 100) : 0;
        // Asked for by hand and hours long: it goes on after the window is
        // closed, whatever is set for downloads. So does the download it waits for.
        const remastering = this.remaster ? this.remaster.left() : [];
        const wanted = this.remaster ? active.filter(({ remasters }) => remasters.some(({ status }) => status === 'waiting')) : [];
        const setup = this.remaster !== null && this.remaster.setup.work !== null;
        const goesOn = remastering.length + wanted.length > 0 || setup;
        const now = remastering.map((remaster) => this.remaster.stateOf(remaster)).find(({ status }) => status === 'working');
        return {
            active: (this.settings.keepRunning ? active.length : wanted.length) + remastering.length + (setup ? 1 : 0),
            percent: now ? now.percent : percent,
            keepRunning: this.settings.keepRunning || goesOn,
            ...(goesOn ? { text: now ? `Enhancing, ${now.percent}%` : wanted.length > 0 ? `Downloading a film to enhance, ${percent}%` : 'AI Enhance is waiting' } : {}),
        };
    }
}

function decodeURIComponentSafe(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

module.exports = { Engine, DownloadsError, readStream, STALLED_MS };

// Downloads: the local server around the engine, on 127.0.0.1:12472.
//
// Two separate doors:
//   /api/...      add, pause, delete, settings. Only for the launcher, which
//                 passes a secret made fresh at each start (NEO_SECRET) and
//                 only forwards requests from Neo's own pages. Any website can
//                 send requests to this port, so without it nothing here does
//                 anything.
//   /file/...     the video and subtitles, at addresses with a long random
//   /offline/...  token, so the player, ffmpeg and Stremio's core can read
//                 them directly. Read-only.
//
// Run by the launcher with the bundled runtime. It ends when its standard
// input closes, so it never outlives the launcher.

const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const { Engine, DownloadsError } = require('./engine');
const { RemasterError, inOrder, nameOf } = require('./remaster');

const VERSION = '2026-12-30.2';
const DEFAULT_PORT = 12472;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const VIDEO_TYPES = {
    mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', avi: 'video/x-msvideo',
    mov: 'video/quicktime', ts: 'video/mp2t', m2ts: 'video/mp2t', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', flv: 'video/x-flv',
};
const IMAGE_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };

// The pages that may read answers. Matches LauncherOrigins in StremioLauncher.cs.
const PAGE_ORIGINS = ['https://jeromenicholas07.github.io', 'http://localhost:8080', 'http://127.0.0.1:8080'];

function sameSecret(given, secret) {
    if (typeof given !== 'string' || !secret) return false;
    const digest = (value) => crypto.createHash('sha256').update(value).digest();
    return crypto.timingSafeEqual(digest(given), digest(secret));
}

const extensionOf = (file) => path.extname(file).slice(1).toLowerCase();

// "bytes=a-b" | "bytes=a-" | "bytes=-n" against a file of `size` bytes.
// undefined: no usable header; null: outside the file.
function parseRange(header, size) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
    if (!match || (match[1] === '' && match[2] === '')) return undefined;
    if (match[1] === '') {
        const length = Math.min(Number(match[2]), size);
        return length > 0 ? { start: size - length, end: size - 1 } : null;
    }
    const start = Number(match[1]);
    const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    return start < size && start <= end ? { start, end } : null;
}

function createServer({ engine, secret, port = DEFAULT_PORT, openFolder }) {
    let ownPort = port;
    const base = () => `http://127.0.0.1:${ownPort}`;

    const fileUrl = (item) => `${base()}/file/${item.token}/${encodeURIComponent(path.basename(item.file))}`;
    const offlineUrl = () => `${base()}/offline/${engine.libraryToken}`;
    const localImage = (url, images) => (typeof url === 'string' && Object.prototype.hasOwnProperty.call(images, url) ? `${offlineUrl()}/image/${images[url]}` : url);

    // The levels that are finished, the best one first.
    const madeOf = (item) => inOrder(item.remasters).filter(({ made }) => made).reverse();

    // Where a level is while it is made. The address stays good once it is finished.
    const makingUrl = (item, { level }, file) => `${base()}/file/${item.token}/making/${level}/${encodeURIComponent(file)}`;

    // A remastered copy, or the film as it was downloaded. Add-ons and Skip
    // Intro know them all by the original file: they run exactly alike.
    function streamOf(item, remastered = null) {
        const file = path.basename(remastered ? engine.remaster.fileOf(item, remastered) : item.file);
        return {
            name: remastered ? `Enhanced ${nameOf(remastered.level)}` : 'Downloaded',
            description: file,
            url: !remastered ? fileUrl(item) : remastered.made ? `${base()}/file/${item.token}/remastered/${encodeURIComponent(file)}` : makingUrl(item, remastered, file),
            subtitles: item.subtitles.map(({ lang, file: subtitles }, index) => ({
                id: `neo-download-${index}`,
                lang,
                url: `${base()}/file/${item.token}/subtitles/${index}/${encodeURIComponent(path.basename(subtitles))}`,
            })),
            behaviorHints: {
                notWebReady: true,
                bingeGroup: remastered ? 'neo-remastered' : 'neo-downloads',
                // The original file's name and size: Skip Intro files its
                // results under them, so what it found while streaming counts
                // for the downloaded copy too.
                filename: item.stream.filename || item.sourceName || path.basename(item.file),
                videoSize: item.stream.videoSize || item.size,
            },
        };
    }

    function send(request, response, status, body, headers) {
        const origin = request.headers.origin;
        const common = PAGE_ORIGINS.includes(origin) ? {
            'access-control-allow-origin': origin,
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': 'range, content-type',
            'access-control-expose-headers': 'content-length, content-range, accept-ranges',
            'access-control-allow-private-network': 'true',
        } : {};
        response.writeHead(status, { vary: 'origin', 'x-content-type-options': 'nosniff', ...common, ...headers });
        response.end(body);
    }

    const sendJson = (request, response, status, value) => send(request, response, status, JSON.stringify(value), {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });

    // Begins the answer to a request for all or a part of something this long:
    // the part that is to follow, or null when that was all.
    function beginPart(request, response, size, contentType, headers) {
        const range = parseRange(request.headers.range, size);
        if (range === null) {
            send(request, response, 416, undefined, { 'content-range': `bytes */${size}` });
            return null;
        }
        const { start, end } = range || { start: 0, end: size - 1 };
        const origin = request.headers.origin;
        response.writeHead(range ? 206 : 200, {
            'content-type': contentType,
            'content-length': Math.max(0, end - start + 1),
            'accept-ranges': 'bytes',
            'x-content-type-options': 'nosniff',
            vary: 'origin',
            ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
            ...(PAGE_ORIGINS.includes(origin) ? {
                'access-control-allow-origin': origin,
                'access-control-expose-headers': 'content-length, content-range, accept-ranges',
            } : {}),
            ...headers,
        });
        if (request.method !== 'HEAD' && size > 0) return { start, end };
        response.end();
        return null;
    }

    function sendFile(request, response, file, contentType, headers) {
        fs.stat(file, (error, stat) => {
            if (error || !stat.isFile()) return send(request, response, 404);
            const part = beginPart(request, response, stat.size, contentType, headers);
            if (part === null) return;
            const stream = fs.createReadStream(file, { ...part, highWaterMark: 512 * 1024 });
            stream.on('error', () => response.destroy());
            response.on('close', () => stream.destroy());
            stream.pipe(response);
        });
    }

    // A level that is still being made (growing.js), or in the meantime was
    // finished: whoever has the address from before gets the whole film.
    function sendMaking(request, response, item, level, name) {
        const remaster = item.remasters.find((candidate) => candidate.level === level);
        if (!remaster) return send(request, response, 404);
        const film = engine.remaster.filmOf(remaster);
        // Its sound alone, for lining up subtitles: that doesn't wait for the picture.
        if (film !== null && name === 'listen.mkv') return sendFile(request, response, film.beside ? path.join(film.work, 'beside.mkv') : engine.filePath(item), VIDEO_TYPES.mkv);
        if (film !== null && film.canStart) {
            const part = beginPart(request, response, film.size, VIDEO_TYPES.mkv, { 'cache-control': 'no-store' });
            if (part === null) return undefined;
            // The player shouldn't take what isn't made yet for a server that doesn't answer.
            response.flushHeaders();
            return film.send(response, part.start, part.end).catch((error) => engine.log(`a film in the making couldn't be read (${error.code || error.message})`));
        }
        return remaster.made ? sendFile(request, response, path.join(item.root, remaster.file), VIDEO_TYPES.mkv) : send(request, response, 404);
    }

    // ─── Read-only, by token ─────────────────────────────────────────────

    function serveItem(request, response, parts) {
        const item = engine.items.find((candidate) => candidate.token === parts[1]);
        if (!item) return send(request, response, 404);
        if (parts[2] === 'subtitles') {
            const entry = /^\d+$/.test(parts[3] || '') ? item.subtitles[Number(parts[3])] : undefined;
            if (!entry) return send(request, response, 404);
            return sendFile(request, response, path.join(item.root, entry.file), extensionOf(entry.file) === 'vtt' ? 'text/vtt; charset=utf-8' : 'application/x-subrip; charset=utf-8');
        }
        if (item.status !== 'done') return send(request, response, 404);
        if (parts[2] === 'remastered') {
            const remastered = madeOf(item).find(({ file }) => path.basename(file) === parts[3]);
            if (!remastered) return send(request, response, 404);
            return sendFile(request, response, path.join(item.root, remastered.file), VIDEO_TYPES.mkv);
        }
        if (parts[2] === 'making') return sendMaking(request, response, item, parts[3], parts[4]);
        return sendFile(request, response, engine.filePath(item), VIDEO_TYPES[extensionOf(item.file)] || 'application/octet-stream');
    }

    // The saved details in the form an add-on gives them, so Stremio's core
    // shows a title, its episodes and the next one from the disk.
    async function serveOffline(request, response, parts) {
        if (parts[1] !== engine.libraryToken) return send(request, response, 404);
        const [, , resource, type, rawId] = parts;
        if (resource === 'manifest.json') {
            return sendJson(request, response, 200, {
                id: 'neo.downloads', version: '1.0.0', name: 'Downloads', description: 'Films and episodes saved on this PC',
                resources: ['meta', 'stream'], types: ['movie', 'series'], catalogs: [],
            });
        }
        if (resource === 'image' && /^[a-f0-9]{40}\.[a-z]+$/.test(type || '')) {
            return sendFile(request, response, path.join(engine.options.dataDir, 'images', type), IMAGE_TYPES[extensionOf(type)] || 'application/octet-stream', { 'cache-control': 'max-age=86400' });
        }
        const id = String(rawId || '').replace(/\.json$/, '');
        if (resource === 'meta') {
            const saved = await engine.readMeta(type, id);
            if (!saved) return sendJson(request, response, 404, { error: 'not-found' });
            const local = (url) => localImage(url, saved.images);
            const { meta } = saved;
            return sendJson(request, response, 200, {
                meta: {
                    ...meta,
                    // The poster keeps its own address: Stremio copies it into
                    // the library, which syncs to the person's other devices.
                    background: local(meta.background),
                    logo: local(meta.logo),
                    videos: meta.videos.map((video) => ({ ...video, thumbnail: local(video.thumbnail) })),
                },
            });
        }
        if (resource === 'stream') {
            const items = engine.items.filter((item) => item.type === type && item.videoId === id && item.status === 'done' && !item.missing);
            return sendJson(request, response, 200, { streams: items.flatMap((item) => madeOf(item).concat(null).map((remastered) => streamOf(item, remastered))) });
        }
        return send(request, response, 404);
    }

    // ─── Control, for the launcher only ──────────────────────────────────

    function readBody(request) {
        return new Promise((resolve, reject) => {
            const chunks = [];
            let total = 0;
            request.on('data', (chunk) => {
                total += chunk.length;
                if (total > MAX_BODY_BYTES) {
                    reject(new DownloadsError('too-big'));
                    request.destroy();
                } else {
                    chunks.push(chunk);
                }
            });
            request.on('error', reject);
            request.on('end', () => {
                if (total === 0) return resolve({});
                try {
                    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    resolve(value && typeof value === 'object' ? value : {});
                } catch {
                    reject(new DownloadsError('bad-request'));
                }
            });
        });
    }

    function state() {
        const current = engine.state();
        const { libraryToken, ...rest } = current; // eslint-disable-line no-unused-vars
        return {
            ...rest,
            offlineUrl: `${offlineUrl()}/manifest.json`,
            items: current.items.map(({ token, ...item }) => { // eslint-disable-line no-unused-vars
                const own = engine.items.find((candidate) => candidate.id === item.id);
                const { poster, thumbnail, images } = engine.picturesOf(own);
                const playable = item.status === 'done' && !item.missing;
                const made = playable ? madeOf(own) : [];
                return {
                    ...item,
                    poster: localImage(poster, images),
                    thumbnail: localImage(thumbnail, images),
                    // What Play means without saying which: the best there is.
                    play: playable ? streamOf(own, made[0]) : null,
                    playOriginal: made.length > 0 ? streamOf(own) : null,
                    remasters: item.remasters.map((remaster) => {
                        const mine = own.remasters.find(({ level }) => level === remaster.level);
                        const plays = made.includes(mine) || (playable && remaster.early !== null && remaster.early.open);
                        return { ...remaster, play: plays ? streamOf(own, mine) : null };
                    }),
                };
            }),
        };
    }

    async function remasterItem(item, action, body) {
        const { remaster } = engine;
        if (!remaster) throw new DownloadsError('not-found');
        const { level } = body;
        const playing = engine.playingNow();
        // Any of its copies may be the one that plays.
        const finished = madeOf(item).some((made) => level === undefined || made.level === level);
        if (['remaster', 'remaster-remove'].includes(action) && playing && playing.id === item.id && finished) throw new DownloadsError('playing');
        // Watched while it is made: its pieces are needed, and the sound that goes with them.
        const watched = item.remasters.find((other) => (level === undefined || other.level === level) && remaster.isWatched(item, other));
        if (watched && (action === 'remaster-remove' || (action === 'remaster' && watched.sound !== (body.sound === true)))) throw new DownloadsError('playing');
        if (action === 'remaster') await remaster.request(item, level, body.sound === true);
        else if (action === 'remaster-pause') await remaster.pause(item, level);
        else if (action === 'remaster-resume') await remaster.resume(item, level);
        else if (action === 'remaster-remove') {
            const { file } = remaster.of(item, level) || { file: null };
            // Deleted while its drive is away, the film would stay there for good.
            if (file !== null && item.missing === 'drive') throw new DownloadsError('drive-missing');
            if (file !== null) await engine.requireDrive(item);
            await remaster.cancel(item, level);
        }
        else throw new DownloadsError('not-found');
    }

    async function remasterSetup(action) {
        const { remaster } = engine;
        if (!remaster) throw new DownloadsError('not-found');
        if (action === 'setup') remaster.setUpWhatWaits();
        else if (action === 'setup-stop') await remaster.setup.stop();
        else if (action === 'setup-remove') {
            if (remaster.all().some((entry) => remaster.isWatched(entry.item, entry.remaster))) throw new DownloadsError('playing');
            await remaster.removeAi();
        }
        else throw new DownloadsError('not-found');
    }

    async function control(request, parts) {
        const { method } = request;
        const [, name, id, action] = parts;
        if (method === 'GET' && name === 'state') return state();
        if (method === 'GET' && name === 'summary') return engine.summary();
        if (method === 'DELETE' && name === 'items' && id && !action) {
            await engine.remove(id);
            return state();
        }
        if (method !== 'POST') throw new DownloadsError('not-found');
        const body = await readBody(request);
        if (name === 'items' && !id) {
            const list = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
            const results = [];
            for (const input of list) {
                results.push(await engine.add(input).catch((error) => {
                    if (error instanceof DownloadsError) return { error: error.code };
                    throw error;
                }));
            }
            return { results, state: state() };
        }
        if (name === 'items' && id) {
            if (action === 'pause') await engine.pause(id);
            else if (action === 'resume') await engine.resume(id);
            else if (action === 'source') await engine.setSource(id, body);
            else if (action === 'give-up') await engine.giveUp(id, body.reason);
            else if (action === 'watched') await engine.setWatched(id, body.watched !== false);
            else if (action === 'subtitles') await engine.saveSubtitles(id, body.subtitles);
            else if (action === 'open') openFolder(engine.filePath(engine.find(id)));
            else if (action.startsWith('remaster')) await remasterItem(engine.find(id), action, body);
            else throw new DownloadsError('not-found');
            return state();
        }
        if (name === 'meta') await engine.saveMeta(body);
        else if (name === 'settings') await engine.setSettings(body);
        else if (name === 'playing') engine.setPlaying(body);
        else if (name === 'remaster') {
            await remasterSetup(id);
            return state();
        } else throw new DownloadsError('not-found');
        return name === 'settings' ? state() : { ok: true };
    }

    const STATUS_OF = { 'not-found': 404, playing: 409, 'in-use': 409, 'drive-missing': 409 };

    const server = http.createServer((request, response) => {
        // Another site can point its own name at 127.0.0.1; it still sends
        // that name.
        if (![`127.0.0.1:${ownPort}`, `localhost:${ownPort}`].includes(request.headers.host)) return send(request, response, 403);
        if (!engine.started) return sendJson(request, response, 503, { error: 'starting' });
        let parts;
        try {
            parts = request.url.split('?')[0].split('/').slice(1).map(decodeURIComponent);
        } catch {
            return send(request, response, 400);
        }
        const failed = (error) => {
            if (response.headersSent) return response.destroy();
            const code = error instanceof DownloadsError || error instanceof RemasterError ? error.code : 'failed';
            if (code === 'failed') engine.log(`request failed (${error.code || error.name})`);
            sendJson(request, response, STATUS_OF[code] || (code === 'failed' ? 500 : 400), { error: code });
        };
        if (parts[0] === 'api') {
            if (!sameSecret(request.headers['x-neo-secret'], secret)) return send(request, response, 403);
            control(request, parts).then((result) => sendJson(request, response, 200, result)).catch(failed);
            return;
        }
        if (request.method === 'OPTIONS') return send(request, response, 204);
        if (request.method !== 'GET' && request.method !== 'HEAD') return send(request, response, 405);
        if (parts[0] === 'file') return serveItem(request, response, parts);
        if (parts[0] === 'offline') return serveOffline(request, response, parts).catch(failed);
        send(request, response, 404);
    });

    return {
        server,
        listen: () => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '127.0.0.1', () => {
                ownPort = server.address().port;
                resolve(ownPort);
            });
        }),
        close: () => new Promise((resolve) => {
            server.close(resolve);
            if (server.closeAllConnections) server.closeAllConnections();
        }),
    };
}

// ─── Run by the launcher ─────────────────────────────────────────────────

// This runtime can't read a drive's free space, so the launcher is asked:
// "@free <number> <folder>" out, "<number> <bytes>" back in.
function askLauncher(input, output, onEnd) {
    const waiting = new Map();
    let last = 0;
    const lines = readline.createInterface({ input });
    lines.on('line', (line) => {
        const match = /^(\d+) (-?\d+)$/.exec(line.trim());
        const resolve = match && waiting.get(match[1]);
        if (!resolve) return;
        waiting.delete(match[1]);
        resolve(Number(match[2]) >= 0 ? Number(match[2]) : NaN);
    });
    lines.on('close', onEnd);
    return (folder) => new Promise((resolve) => {
        const number = String(++last);
        const timer = setTimeout(() => {
            waiting.delete(number);
            resolve(NaN);
        }, 5000);
        waiting.set(number, (value) => {
            clearTimeout(timer);
            resolve(value);
        });
        output.write(`@free ${number} ${folder}\n`);
    });
}

function showInExplorer(file) {
    // Windows file names can't contain quotes, so this can't be broken out of.
    const target = fs.existsSync(file) ? `/select,"${file}"` : `"${path.dirname(file)}"`;
    spawn('explorer.exe', [target], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' })
        .on('error', () => { /* nothing to show */ })
        .unref();
}

async function main() {
    const { NEO_SECRET: secret, NEO_DATA_DIR: dataDir, NEO_DOWNLOADS_DIR: defaultFolder, NEO_AI_DIR: aiDir, NEO_TOOLS_DIR: tools } = process.env;
    delete process.env.NEO_SECRET;
    if (!secret || !dataDir || !defaultFolder) {
        console.error('Started without its settings; the launcher runs this.');
        process.exit(2);
    }
    const log = (line) => process.stdout.write(`${line}\n`);
    // The launcher starts it again. Only the kind of error is printed: a
    // message could quote an address.
    process.on('uncaughtException', (error) => {
        log(`stopped by an error (${error.code || error.name})`);
        process.exit(1);
    });
    let quit = () => process.exit(0);
    const freeSpace = askLauncher(process.stdin, process.stdout, () => quit());
    const engine = new Engine({
        dataDir,
        defaultFolder,
        serverUrl: process.env.NEO_SERVER_URL || 'http://127.0.0.1:11470',
        freeSpace,
        log,
        version: VERSION,
        // The launcher keeps the PC awake: "@awake 1" and "@awake 0".
        remaster: aiDir && tools ? { dir: aiDir, tools, keepAwake: (on) => { process.stdout.write(`@awake ${on ? 1 : 0}\n`); } } : null,
        isOnline: () => new Promise((resolve) => { dns.lookup('strem.io', (error) => resolve(!error)); }),
    });
    const { listen } = createServer({ engine, secret, port: Number(process.env.NEO_PORT) || DEFAULT_PORT, openFolder: showInExplorer });
    let quitting = false;
    quit = () => {
        if (quitting) return;
        quitting = true;
        setTimeout(() => process.exit(0), 4000).unref();
        engine.stop().then(() => process.exit(0), () => process.exit(1));
    };
    process.on('SIGINT', () => quit());
    process.on('SIGTERM', () => quit());
    // The port first: if another engine has it, this one must not touch the index.
    const port = await listen();
    await engine.start();
    log(`ready on ${port}`);
}

if (require.main === module) {
    main().catch((error) => {
        console.error(`could not start (${error.code || error.message})`);
        process.exit(1);
    });
}

module.exports = { createServer, parseRange, askLauncher, VERSION, DEFAULT_PORT };

// Copyright (C) 2017-2026 Smart code 203358507

// What changes for Neo between two releases of stremio-core-web?
//
//   node scripts/compare-engines.js <old package folder> <new package folder> [cache folder]
//
// Runs both engines outside the browser through the same steps (browse, open a
// series, play, change a setting, look at the library), signed out, and lists
// every field that disappeared or changed type in what Neo's pages get. Then it
// lets the new engine take over the old one's saved data, checks nothing was
// lost, and goes back with src/common/engineBackup.js.
//
// The catalogs and titles are real (Cinemeta); each answer is kept in the cache
// folder, so both engines see the same. Streams come from a made-up add-on, and
// the account, analytics and streaming server addresses are never contacted.
// Exits with 1 if something Neo needs may be missing: look at each one listed.
// What Neo should get differently from the new engine goes in
// src/services/Core/adaptState.js.

/* eslint-disable no-console */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const FAKE_ADDON = 'https://neo-test.invalid/manifest.json';
const CINEMETA = 'https://v3-cinemeta.strem.io/manifest.json';
const SERVER = 'http://127.0.0.1:11470/';
const SERIES = { type: 'series', id: 'tt0903747' };
const EPISODE = 'tt0903747:1:1';

const manifest = {
    id: 'neo.test', version: '1.0.0', name: 'Neo test', description: 'made up', resources: ['stream', 'subtitles'],
    types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: [], behaviorHints: {},
};
const urlStream = {
    name: 'Neo 1080p', title: 'direct', url: 'https://neo-test.invalid/episode.mkv',
    behaviorHints: { bingeGroup: 'neo-1080', filename: 'episode.mkv', videoSize: 1000 },
    subtitles: [{ id: 'own', lang: 'eng', url: 'https://neo-test.invalid/own.srt' }],
};
const torrentStream = {
    name: 'Neo 720p', description: 'torrent', infoHash: '08ada5a7a6183aae1e09d831df6748d566095a10', fileIdx: 1,
    sources: ['tracker:udp://tracker.neo-test.invalid:1337', 'dht:08ada5a7a6183aae1e09d831df6748d566095a10'],
};
const serverSettings = {
    baseUrl: SERVER,
    options: [{ id: 'cacheSize', label: 'CACHING', type: 'select', selections: [] }],
    values: {
        appPath: 'C:\\neo-test', cacheRoot: 'C:\\neo-test', serverVersion: '4.20.17', cacheSize: 2147483648,
        btMaxConnections: 55, btHandshakeTimeout: 20000, btRequestTimeout: 4000, btDownloadSpeedSoftLimit: 2621440,
        btDownloadSpeedHardLimit: 3670016, btMinPeersForStable: 5, remoteHttps: '', transcodeProfile: null,
        proxyStreamsEnabled: false, localAddonEnabled: false,
    },
};

// ─── One engine, one process ──────────────────────────────────────────────

// Mirrors the engine's own worker.js, without the worker.
async function startEngine(folder, storage, cache) {
    const packageJson = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
    const modern = path.join(folder, 'dist', 'modern');
    const build = fs.existsSync(modern) ? modern : folder;
    const listeners = new Set();

    globalThis.self = globalThis;
    globalThis.WorkerGlobalScope = class { static [Symbol.hasInstance](value) { return value === globalThis; } };
    globalThis.document = { baseURI: 'http://localhost' };
    globalThis.app_version = 'compare';
    globalThis.shell_version = null;
    globalThis.client_info = JSON.stringify({ platform: 'desktop', os: 'windows' });
    globalThis.get_location_hash = async () => '#/';
    globalThis.local_storage_get_item = async (key) => key in storage ? storage[key] : null;
    globalThis.local_storage_set_item = async (key, value) => { storage[key] = value; };
    globalThis.local_storage_remove_item = async (key) => { delete storage[key]; };

    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const realFetch = globalThis.fetch;
    const unknown = new Set();
    globalThis.fetch = async (input) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname === 'neo-test.invalid') {
            if (url.pathname.startsWith('/stream/')) return answer({ streams: [urlStream, torrentStream] });
            if (url.pathname.startsWith('/subtitles/')) return answer({ subtitles: [{ id: 's1', lang: 'eng', url: 'https://neo-test.invalid/s1.srt' }] });
            return answer(manifest);
        }
        if (url.port === '11470' || url.port === '12470') {
            if (url.pathname === '/settings') return answer(serverSettings);
            if (url.pathname === '/device-info') return answer({ availableHardwareAccelerations: [] });
            if (url.pathname === '/network-info') return answer({ availableInterfaces: [] });
            if (url.pathname === '/casting' || url.pathname === '/casting/') return answer([]);
            return answer({ error: 'not in this test' }, 404);
        }
        if (url.hostname !== 'v3-cinemeta.strem.io' && url.hostname !== 'cinemeta-catalogs.strem.io') {
            unknown.add(url.hostname);
            return answer({ error: { message: 'not in this test', code: 1 } }, 404);
        }
        const file = path.join(cache, `${crypto.createHash('sha1').update(url.href).digest('hex')}.json`);
        if (!fs.existsSync(file)) {
            const response = await realFetch(url.href);
            fs.writeFileSync(file, JSON.stringify({ status: response.status, body: await response.text() }));
        }
        const { status, body } = JSON.parse(fs.readFileSync(file, 'utf8'));
        return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
    };

    const engine = require(path.join(build, 'stremio_core_web.js'));
    const wasm = fs.readFileSync(path.join(build, 'stremio_core_web_bg.wasm'));
    await engine.default(build === modern ? { module_or_path: wasm } : wasm);
    const events = [];
    await engine.initialize_runtime((event) => {
        if (event.name === 'CoreEvent') events.push(event.args);
        listeners.forEach((listener) => listener(event));
    });
    return {
        version: packageJson.version,
        engine,
        events,
        unknown,
        dispatch: (action, model) => engine.dispatch(action, model, '#/'),
        // Resolves once nothing has changed for a while.
        settle: () => new Promise((resolve) => {
            const QUIET_MS = 700;
            let timer = setTimeout(done, QUIET_MS);
            const listener = () => { clearTimeout(timer); timer = setTimeout(done, QUIET_MS); };
            const limit = setTimeout(done, 12000);
            listeners.add(listener);
            function done() {
                clearTimeout(timer);
                clearTimeout(limit);
                listeners.delete(listener);
                resolve();
            }
        }),
    };
}

const load = (model, args) => ({ action: 'Load', args: { model, args } });
const request = (base, resource, type, id) => ({ base, path: { resource, type, id, extra: [] } });

async function run(folder, storage, cache, steps) {
    const { engine, version, events, unknown, dispatch, settle } = await startEngine(folder, storage, cache);
    const states = {};
    const take = (name, model) => { states[name] = JSON.parse(JSON.stringify(engine.get_state(model) ?? null)); };
    await settle();
    take('ctx: at start', 'ctx');
    take('library: at start', 'library');
    if (steps === 'start') return { version, states, events, storage };

    dispatch({ action: 'Ctx', args: { action: 'InstallAddon', args: { manifest, transportUrl: FAKE_ADDON, flags: { official: false, protected: false } } } });
    await settle();
    take('streaming_server', 'streaming_server');

    dispatch(load('CatalogsWithExtra', { extra: [] }), 'board');
    dispatch({ action: 'CatalogsWithExtra', args: { action: 'LoadRange', args: { start: 0, end: 1 } } }, 'board');
    dispatch(load('CatalogWithFilters', { request: request(CINEMETA, 'catalog', 'movie', 'top') }), 'discover');
    dispatch(load('CatalogsWithExtra', { extra: [['search', 'breaking']] }), 'search');
    dispatch({ action: 'CatalogsWithExtra', args: { action: 'LoadRange', args: { start: 0, end: 1 } } }, 'search');
    dispatch(load('LocalSearch'), 'local_search');
    dispatch(load('InstalledAddonsWithFilters', { request: { type: null } }), 'installed_addons');
    dispatch(load('AddonDetails', { transportUrl: FAKE_ADDON }), 'addon_details');
    dispatch(load('Calendar', null), 'calendar');
    await settle();
    dispatch({ action: 'Search', args: { action: 'Search', args: { searchQuery: 'breaking', maxResults: 5 } } }, 'local_search');
    await settle();
    for (const model of ['board', 'discover', 'search', 'local_search', 'installed_addons', 'addon_details', 'calendar']) take(model, model);

    dispatch(load('MetaDetails', {
        metaPath: { resource: 'meta', ...SERIES, extra: [] },
        streamPath: { resource: 'stream', type: SERIES.type, id: EPISODE, extra: [] },
        guessStream: false,
    }), 'meta_details');
    await settle();
    take('meta_details: episode', 'meta_details');

    // The link the way Neo writes it itself for Incognito and downloads
    const zlib = require('zlib');
    const encoded = zlib.deflateSync(Buffer.from(JSON.stringify(urlStream))).toString('base64');
    states['decoded: Neo\'s own link'] = JSON.parse(JSON.stringify(engine.decode_stream(encoded) ?? null));

    for (const [name, stream] of [['direct', urlStream], ['torrent', torrentStream]]) {
        const link = states['meta_details: episode']?.streams?.flatMap(({ content }) => content?.type === 'Ready' ? content.content : [])
            .find((item) => name === 'direct' ? item.url === urlStream.url : item.infoHash === torrentStream.infoHash)?.deepLinks?.player;
        states[`link: ${name}`] = link ?? null;
        const decoded = typeof link === 'string' ? engine.decode_stream(decodeURIComponent(link.split('/')[2])) : null;
        states[`decoded: ${name}`] = JSON.parse(JSON.stringify(decoded ?? null));
        dispatch(load('Player', {
            stream: decoded ?? stream,
            streamRequest: request(FAKE_ADDON, 'stream', SERIES.type, EPISODE),
            metaRequest: request(CINEMETA, 'meta', SERIES.type, SERIES.id),
            subtitlesPath: { resource: 'subtitles', type: SERIES.type, id: EPISODE, extra: [] },
        }), 'player');
        await settle();
        const player = (action, args) => dispatch({ action: 'Player', args: args === undefined ? { action } : { action, args } }, 'player');
        player('VideoParamsChanged', { videoParams: { hash: null, size: 1000, filename: 'episode.mkv' } });
        player('PausedChanged', { paused: false });
        player('StreamStateChanged', { state: { playbackSpeed: 1, playerType: null, audioTrack: { id: 'EMBEDDED_1' }, subtitleTrack: null, subtitleDelay: 0, subtitleSize: 100, subtitleOffset: 5 } });
        for (let time = 0; time <= 600000; time += 60000) player('TimeChanged', { time, duration: 3500000, device: 'mpv' });
        player('PausedChanged', { paused: true });
        await settle();
        take(`player: ${name}`, 'player');
        dispatch({ action: 'Unload' }, 'player');
        await settle();
    }

    dispatch({ action: 'MetaDetails', args: { action: 'MarkVideoAsWatched', args: [{ id: 'tt0903747:1:3', title: 'three', released: null, overview: null, thumbnail: null, streams: [], trailerStreams: [], season: 1, episode: 3 }, true] } }, 'meta_details');
    const { settings } = engine.get_state('ctx').profile;
    dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...settings, subtitlesSize: 150, seekTimeDuration: 20000 } } });
    dispatch(load('LibraryWithFilters', { request: { type: null } }), 'library');
    dispatch(load('LibraryWithFilters', { request: { type: null } }), 'continue_watching');
    await settle();
    take('meta_details: after watching', 'meta_details');
    take('ctx: after use', 'ctx');
    take('library', 'library');
    take('continue_watching', 'continue_watching');
    take('continue_watching_preview', 'continue_watching_preview');
    return { version, states, events, storage, unknown: [...unknown] };
}

// ─── The comparison ───────────────────────────────────────────────────────

const kind = (value) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

// Every field with the types it was seen with: 'streams[].content.type' → string
function shape(value, at, result) {
    if (!result.has(at)) result.set(at, new Set());
    result.get(at).add(kind(value));
    if (Array.isArray(value)) value.forEach((item) => shape(item, `${at}[]`, result));
    else if (value !== null && typeof value === 'object') {
        Object.entries(value).forEach(([key, item]) => shape(item, at ? `${at}.${key}` : key, result));
    }
    return result;
}

function compareShapes(oldStates, newStates) {
    const findings = [];
    for (const [name, before] of Object.entries(oldStates)) {
        const oldShape = shape(before, '', new Map());
        const newShape = shape(newStates[name], '', new Map());
        const gone = [];
        for (const [field, types] of oldShape) {
            if (gone.some((parent) => field.startsWith(`${parent}.`) || field.startsWith(`${parent}[`))) continue;
            // Neo stopped using these: useMetaExtensionTabs is gone
            if (field === 'metaExtensions') continue;
            if (!newShape.has(field)) {
                gone.push(field);
                findings.push(`${name}: ${field || '(all)'} is gone (was ${[...types].join('/')})`);
                continue;
            }
            const other = newShape.get(field);
            const added = [...other].filter((type) => !types.has(type));
            const lost = [...types].filter((type) => !other.has(type));
            if (added.length + lost.length > 0) findings.push(`${name}: ${field || '(all)'} was ${[...types].join('/')}, is ${[...other].join('/')}`);
        }
    }
    return findings;
}

function child(args) {
    const { status, stderr } = spawnSync(process.execPath, [__filename, '--run', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (status !== 0) throw new Error(`engine run failed (${args[0]}): ${stderr.slice(-3000)}`);
    return JSON.parse(fs.readFileSync(args[2], 'utf8'));
}

async function main([oldFolder, newFolder, cacheFolder]) {
    if (!newFolder) throw new Error('usage: compare-engines.js <old package folder> <new package folder> [cache folder]');
    const cache = cacheFolder ?? fs.mkdtempSync(path.join(os.tmpdir(), 'neo-engines-'));
    fs.mkdirSync(cache, { recursive: true });
    const file = (name) => path.join(cache, name);
    const write = (name, content) => { fs.writeFileSync(file(name), JSON.stringify(content)); return file(name); };

    const nothing = write('empty-storage.json', {});
    const before = child([oldFolder, nothing, file('old.json'), cache, 'all']);
    const after = child([newFolder, nothing, file('new.json'), cache, 'all']);
    console.log(`${before.version} → ${after.version}. Everything the engines returned: ${cache}`);

    let problems = 0;
    const report = (title, lines) => {
        console.log(`\n${title}: ${lines.length === 0 ? 'none' : ''}`);
        lines.forEach((line) => console.log(`  ${line}`));
    };
    const changed = compareShapes(before.states, after.states);
    problems += changed.length;
    report('Fields gone or with another type', changed);
    const eventNames = ({ events }) => [...new Set(events.map(({ event }) => event))].sort();
    const missing = eventNames(before).filter((name) => !eventNames(after).includes(name));
    problems += missing.length;
    report('Events that no longer come', missing);
    const errors = ({ events }) => [...new Set(events.filter(({ event }) => event === 'Error').map(({ args }) => `${args.source?.event}: ${args.error?.message}`))];
    const newErrors = errors(after).filter((error) => !errors(before).includes(error));
    problems += newErrors.length;
    report('New errors', newErrors);

    // The new engine takes over the old one's data
    const upgraded = child([newFolder, write('old-storage.json', before.storage), file('upgraded.json'), cache, 'start']);
    const kept = ({ states }, from) => ({
        settings: states[from].profile.settings,
        addons: states[from].profile.addons.map(({ transportUrl }) => transportUrl),
    });
    const was = kept(before, 'ctx: after use');
    const is = kept(upgraded, 'ctx: at start');
    const lost = Object.keys(was.settings).filter((key) => JSON.stringify(was.settings[key]) !== JSON.stringify(is.settings[key]))
        .map((key) => `setting ${key}: ${JSON.stringify(was.settings[key])} → ${JSON.stringify(is.settings[key])}`)
        .concat(was.addons.filter((addon) => !is.addons.includes(addon)).map((addon) => `add-on ${addon}`));
    const recent = (storage) => JSON.parse(storage.library_recent ?? '{"items":{}}').items;
    for (const [id, item] of Object.entries(recent(before.storage))) {
        const now = recent(upgraded.storage)[id];
        if (JSON.stringify(now?.state) !== JSON.stringify(item.state)) lost.push(`progress of ${id}: ${JSON.stringify(item.state)} → ${JSON.stringify(now?.state)}`);
    }
    problems += lost.length;
    console.log(`\nSaved data: version ${before.storage.schema_version} → ${upgraded.storage.schema_version}`);
    report('Lost in the upgrade', lost);

    // And back
    if (before.storage.schema_version !== upgraded.storage.schema_version) {
        const { prepareEngineData } = require(path.join(__dirname, '..', 'src', 'common', 'engineBackup.js'));
        const content = { ...before.storage };
        const storage = {
            getItem: (key) => key in content ? content[key] : null,
            setItem: (key, value) => { content[key] = value; },
            removeItem: (key) => { delete content[key]; },
        };
        const map = new Map();
        const backups = { all: async () => [...map.values()], put: async (backup) => { map.set(backup.version, backup); }, remove: async (version) => { map.delete(version); } };
        await prepareEngineData({ storage, backups, schema: Number(upgraded.storage.schema_version) });
        Object.keys(content).forEach((key) => delete content[key]);
        Object.assign(content, upgraded.storage);

        let refused = false;
        try {
            child([oldFolder, write('newer-storage.json', content), file('refused.json'), cache, 'start']);
        } catch { refused = true; }
        console.log(`\nThe old engine on the new data: ${refused ? 'refuses, as expected' : 'starts'}`);
        const result = await prepareEngineData({ storage, backups, schema: Number(before.storage.schema_version) });
        const back = child([oldFolder, write('restored-storage.json', content), file('back.json'), cache, 'start']);
        const same = JSON.stringify(kept(back, 'ctx: at start')) === JSON.stringify(was);
        if (!same) problems += 1;
        console.log(`After going back (${result}): settings and add-ons ${same ? 'as before' : 'DIFFERENT'}`);
    }
    process.exitCode = problems > 0 ? 1 : 0;
}

if (process.argv[2] === '--run') {
    const [folder, storageFile, outFile, cache, steps] = process.argv.slice(3);
    run(path.resolve(folder), JSON.parse(fs.readFileSync(storageFile, 'utf8')), cache, steps)
        .then((result) => { fs.writeFileSync(outFile, JSON.stringify(result, null, 1)); process.exit(0); })
        .catch((error) => { console.error(error); process.exit(1); });
} else {
    main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 2; });
}

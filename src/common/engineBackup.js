// Copyright (C) 2017-2026 Smart code 203358507

// A way back from an engine update.
//
// stremio-core upgrades its saved data (localStorage) the first time a newer
// version runs, and an older version then refuses to start: the user would get
// the error page, whose "Clear data" also wipes everything Neo keeps there. So
// before the engine starts:
//   - data older than this engine is copied to IndexedDB, then left for the
//     engine to upgrade. Not to localStorage: that is nearly full
//     (pruneStorage), and "Clear data" empties it.
//   - data newer than this engine (an update was taken back, or this is an old
//     offline copy of Neo) is replaced with the copy this engine can read. The
//     library then catches up from the account.
//
// A copy holds no sign-in: the key is taken from the current data, and copies
// of any other account are deleted.

const idb = require('./idbKeyval');

// The saved-data version of each engine release Neo has shipped: SCHEMA_VERSION
// in stremio-core's src/constants.rs, at the tag stremio-core-web-v<version>.
// tests/engineBackup.spec.js fails if the installed release is missing here.
const SCHEMA_BY_ENGINE = {
    '0.54.1': 22,
    '0.71.2': 31,
};
const ENGINE_VERSION = require('@stremio/stremio-core-web/package.json').version;
const ENGINE_SCHEMA = SCHEMA_BY_ENGINE[ENGINE_VERSION];

const SCHEMA_KEY = 'schema_version';
// Everything the engine saves, in any release so far (*_STORAGE_KEY in the same
// file). installation_id is left out: it isn't versioned.
const ENGINE_KEYS = [
    SCHEMA_KEY,
    'profile',
    'profile_pin',
    'library',
    'library_recent',
    'streams',
    'search_history',
    'streaming_server_urls',
    'notifications',
    'calendar',
    'dismissed_events',
    'content_settings',
    'stream_presets',
    'remote_config',
];

const BACKUPS_KEPT = 2;
// Neo opens without a copy rather than not at all.
const TIME_LIMIT_MS = 4000;

const parse = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
};

const userIdOf = (profile) => profile?.auth?.user?._id ?? null;

function readEngineData(storage) {
    const data = {};
    for (const key of ENGINE_KEYS) {
        const value = storage.getItem(key);
        if (value !== null) data[key] = value;
    }
    return data;
}

function writeEngineData(storage, data) {
    ENGINE_KEYS.forEach((key) => storage.removeItem(key));
    // The version goes last: without it the engine would take whatever is
    // there for the oldest format.
    Object.keys(data)
        .filter((key) => key !== SCHEMA_KEY)
        .concat(SCHEMA_KEY in data ? [SCHEMA_KEY] : [])
        .forEach((key) => storage.setItem(key, data[key]));
}

function makeBackup(version, data, savedAt) {
    const profile = parse(data.profile);
    const copy = { ...data };
    if (profile?.auth) copy.profile = JSON.stringify({ ...profile, auth: { ...profile.auth, key: null } });
    return { version, userId: userIdOf(profile), savedAt, data: copy };
}

function restoreBackup(storage, backup) {
    const current = parse(storage.getItem('profile'));
    const data = { ...backup.data };
    const profile = parse(data.profile);
    if (profile?.auth) data.profile = JSON.stringify({ ...profile, auth: { ...profile.auth, key: current.auth.key } });
    writeEngineData(storage, data);
}

/**
 * Run before the engine starts.
 * @param {object} options
 * @param {Storage} options.storage - localStorage
 * @param {{ all: Function, put: Function, remove: Function }} options.backups - where the copies are
 * @param {number} options.schema - the saved-data version this engine writes
 * @param {number} [options.now]
 * @returns {Promise<'new'|'current'|'saved'|'restored'|'signed-out'|'unreadable'>}
 */
async function prepareEngineData({ storage, backups, schema, now = Date.now() }) {
    const stored = parse(storage.getItem(SCHEMA_KEY));
    if (typeof stored !== 'number') return 'new';

    // Read before anything is waited for: past the time limit the engine starts
    // anyway, and would upgrade the data under us.
    const data = readEngineData(storage);
    const userId = userIdOf(parse(data.profile));
    const own = [];
    for (const backup of await backups.all()) {
        if (backup.userId === userId) own.push(backup);
        else await backups.remove(backup.version);
    }

    if (stored === schema) return 'current';

    if (stored < schema) {
        await backups.put(makeBackup(stored, data, now));
        const older = own.filter(({ version }) => version !== stored).sort((a, b) => b.savedAt - a.savedAt);
        for (const backup of older.slice(BACKUPS_KEPT - 1)) await backups.remove(backup.version);
        return 'saved';
    }

    const readable = own.filter(({ version }) => version <= schema).sort((a, b) => b.version - a.version);
    if (readable.length > 0) {
        restoreBackup(storage, readable[0]);
        return 'restored';
    }
    // No copy to go back to. Signed in, the library and add-ons are in the
    // account, so signing in again brings them back. Without an account they
    // are only here: leave them for the engine that can read them.
    if (userId === null) return 'unreadable';
    writeEngineData(storage, {});
    return 'signed-out';
}

const DB = 'neo-engine-backup';
const STORE = 'backups';
const savedBackups = {
    all: async () => (await Promise.all((await idb.keys(DB, STORE)).map((version) => idb.get(DB, STORE, version)))).filter(Boolean),
    put: async (backup) => {
        if (!await idb.set(DB, STORE, backup.version, backup)) throw new Error('could not save a copy of the engine data');
    },
    remove: (version) => idb.del(DB, STORE, version),
};

/** Never rejects, and never holds Neo up for more than a few seconds. */
async function prepareEngine() {
    if (typeof ENGINE_SCHEMA !== 'number') return;
    const work = prepareEngineData({ storage: window.localStorage, backups: savedBackups, schema: ENGINE_SCHEMA })
        .then((result) => { if (result !== 'new' && result !== 'current') console.warn('[engineBackup]', result); })
        .catch((error) => console.error('[engineBackup]', error));
    // Nothing for the engine to wait for when the versions match.
    if (parse(window.localStorage.getItem(SCHEMA_KEY)) === ENGINE_SCHEMA) return;
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, TIME_LIMIT_MS))]);
}

module.exports = { prepareEngine, prepareEngineData, savedBackups, SCHEMA_BY_ENGINE, ENGINE_VERSION, ENGINE_KEYS };

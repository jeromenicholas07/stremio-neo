// Copyright (C) 2017-2026 Smart code 203358507

const { prepareEngineData, SCHEMA_BY_ENGINE, ENGINE_VERSION } = require('../src/common/engineBackup');

function makeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem: (key) => map.has(key) ? map.get(key) : null,
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: (key) => { map.delete(key); },
        content: () => Object.fromEntries(map),
        order: () => Array.from(map.keys()),
    };
}

function makeBackups(initial = []) {
    const map = new Map(initial.map((backup) => [backup.version, backup]));
    return {
        all: async () => Array.from(map.values()),
        put: async (backup) => { map.set(backup.version, backup); },
        remove: async (version) => { map.delete(version); },
        versions: () => Array.from(map.keys()).sort((a, b) => a - b),
        get: (version) => map.get(version),
    };
}

const profile = (userId, key, more = {}) => JSON.stringify({
    auth: userId === null ? null : { key, user: { _id: userId } },
    addons: [],
    settings: { interfaceLanguage: 'eng', ...more },
});

const engineData = (version, userId, key, more) => ({
    schema_version: String(version),
    profile: profile(userId, key, more),
    library: '{"items":{}}',
    library_recent: '{"items":{"tt1":{}}}',
});

describe('engineBackup', () => {
    it('knows the saved-data version of the installed engine', () => {
        // After an engine update: look the number up as engineBackup.js says.
        expect(typeof SCHEMA_BY_ENGINE[ENGINE_VERSION]).toBe('number');
    });

    it('does nothing on a first start or when the versions match', async () => {
        const fresh = makeStorage({ auto_pick: 'x' });
        expect(await prepareEngineData({ storage: fresh, backups: makeBackups(), schema: 31 })).toBe('new');
        expect(fresh.content()).toEqual({ auto_pick: 'x' });

        const storage = makeStorage(engineData(31, 'u1', 'secret'));
        const before = storage.content();
        const backups = makeBackups();
        expect(await prepareEngineData({ storage, backups, schema: 31 })).toBe('current');
        expect(storage.content()).toEqual(before);
        expect(backups.versions()).toEqual([]);
    });

    it('copies older data before the engine upgrades it, without the sign-in key', async () => {
        const storage = makeStorage({ ...engineData(22, 'u1', 'secret'), auto_pick: 'x' });
        const before = storage.content();
        const backups = makeBackups();
        expect(await prepareEngineData({ storage, backups, schema: 31, now: 5 })).toBe('saved');
        // Left as it is for the engine
        expect(storage.content()).toEqual(before);
        const backup = backups.get(22);
        expect(backup).toMatchObject({ version: 22, userId: 'u1', savedAt: 5 });
        expect(backup.data.library_recent).toBe(before.library_recent);
        expect(backup.data).not.toHaveProperty('auto_pick');
        expect(JSON.stringify(backup)).not.toContain('secret');
    });

    it('puts the copy back when the data is newer than the engine, still signed in', async () => {
        const storage = makeStorage(engineData(22, 'u1', 'old-key', { interfaceLanguage: 'fra' }));
        const backups = makeBackups();
        await prepareEngineData({ storage, backups, schema: 31 });
        // The new engine ran: data upgraded, signed in again since, new keys
        Object.entries({ ...engineData(31, 'u1', 'new-key', { interfaceTheme: null }), stream_presets: '{}', auto_pick: 'x' })
            .forEach(([key, value]) => storage.setItem(key, value));

        expect(await prepareEngineData({ storage, backups, schema: 22 })).toBe('restored');
        const content = storage.content();
        expect(content.schema_version).toBe('22');
        expect(JSON.parse(content.profile)).toMatchObject({
            auth: { key: 'new-key', user: { _id: 'u1' } },
            settings: { interfaceLanguage: 'fra' },
        });
        expect(JSON.parse(content.profile).settings).not.toHaveProperty('interfaceTheme');
        expect(content).not.toHaveProperty('stream_presets');
        expect(content.auto_pick).toBe('x');
        // A half-written restore must not look like very old data with a version
        expect(storage.order().at(-1)).toBe('schema_version');
        // And the new engine can upgrade it again
        expect(await prepareEngineData({ storage, backups, schema: 31 })).toBe('saved');
    });

    it('goes back to the newest copy the engine can read', async () => {
        const copy = (version) => ({ version, userId: null, savedAt: version, data: { schema_version: String(version), library: `v${version}`, profile: profile(null) } });
        const storage = makeStorage(engineData(35, null));
        await prepareEngineData({ storage, backups: makeBackups([copy(22), copy(31), copy(33)]), schema: 31 });
        expect(storage.getItem('library')).toBe('v31');
    });

    it('deletes the copies of another account', async () => {
        const storage = makeStorage(engineData(31, 'u2', 'k'));
        const backups = makeBackups([
            { version: 22, userId: 'u1', savedAt: 1, data: {} },
            { version: 25, userId: 'u2', savedAt: 2, data: {} },
        ]);
        await prepareEngineData({ storage, backups, schema: 31 });
        expect(backups.versions()).toEqual([25]);
    });

    it('with no copy: asks an account to sign in again, and leaves a guest alone', async () => {
        const signedIn = makeStorage({ ...engineData(31, 'u1', 'k'), auto_pick: 'x' });
        expect(await prepareEngineData({ storage: signedIn, backups: makeBackups(), schema: 22 })).toBe('signed-out');
        expect(signedIn.content()).toEqual({ auto_pick: 'x' });

        const guest = makeStorage(engineData(31, null));
        const before = guest.content();
        expect(await prepareEngineData({ storage: guest, backups: makeBackups(), schema: 22 })).toBe('unreadable');
        expect(guest.content()).toEqual(before);
    });

    it('keeps two copies', async () => {
        const storage = makeStorage(engineData(31, 'u1', 'k'));
        const backups = makeBackups([
            { version: 22, userId: 'u1', savedAt: 1, data: {} },
            { version: 27, userId: 'u1', savedAt: 2, data: {} },
        ]);
        await prepareEngineData({ storage, backups, schema: 33, now: 3 });
        expect(backups.versions()).toEqual([27, 31]);
    });

    it('copies the data as it was when Neo started, however slow the copy is', async () => {
        const storage = makeStorage(engineData(22, 'u1', 'k'));
        const backups = makeBackups();
        const all = backups.all;
        backups.all = async () => {
            // Past the time limit: the engine started and upgraded the data
            storage.setItem('schema_version', '31');
            storage.setItem('library', 'upgraded');
            return all();
        };
        await prepareEngineData({ storage, backups, schema: 31 });
        expect(backups.get(22).data).toMatchObject({ schema_version: '22', library: '{"items":{}}' });
    });
});

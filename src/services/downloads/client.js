// The page's connection to the download engine: what it is doing, kept up to
// date, and the calls that change it. They go through the launcher, which only
// lets Neo's own pages in. Where there is no launcher (a browser, a phone, the
// Mac app) or it is too old, `phase` ends up 'off' and everything about
// downloads stays hidden.

const { levelsOf, isActive } = require('../remaster/text');

const API = 'http://127.0.0.1:12470/_launcher/downloads/';

const ACTIVE = ['downloading', 'queued', 'waiting', 'needs-stream'];
const SLOW_MS = 30000;
// The engine is up seconds after the launcher; after this many tries it is
// not coming, and it is only asked now and then.
const STARTING_TRIES = 40;
// Nothing answers at all: this isn't running inside Neo.
const ABSENT_TRIES = 3;

class DownloadsApiError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

function isSupportedHere() {
    return typeof window !== 'undefined' && typeof navigator !== 'undefined' && /Windows NT/i.test(navigator.userAgent || '');
}

function createClient({ supported = isSupportedHere } = {}) {
    let snapshot = { phase: 'unknown', state: null };
    let lastText = null;
    let timer = null;
    let failures = 0;
    let watchers = 0;
    let started = false;
    const listeners = new Set();

    function emit(next) {
        snapshot = next;
        listeners.forEach((listener) => listener());
    }

    // Unchanged downloads keep their object, so a row only redraws when its
    // own download changed.
    function accept(state) {
        const text = JSON.stringify(state);
        if (snapshot.phase === 'ready' && text === lastText) return;
        lastText = text;
        const before = new Map(((snapshot.state && snapshot.state.items) || []).map((item) => [item.id, item]));
        const items = state.items.map((item) => {
            const old = before.get(item.id);
            return old && JSON.stringify(old) === JSON.stringify(item) ? old : item;
        });
        emit({ phase: 'ready', state: { ...state, items } });
    }

    async function call(method, path, body) {
        let response;
        try {
            response = await fetch(`${API}${path}`, {
                method,
                ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
            });
        } catch {
            throw new DownloadsApiError('no-launcher');
        }
        const answer = await response.json().catch(() => null);
        if (!response.ok) throw new DownloadsApiError((answer && answer.error) || `http-${response.status}`);
        return answer;
    }

    // For calls that answer with the new state.
    async function change(method, path, body) {
        const answer = await call(method, path, body);
        const state = answer && answer.state ? answer.state : answer;
        if (state && Array.isArray(state.items)) accept(state);
        arm();
        return answer;
    }

    function nextDelay() {
        if (snapshot.phase === 'ready') {
            const { remaster } = snapshot.state;
            const active = snapshot.state.items.some((item) => ACTIVE.includes(item.status) || levelsOf(item).some(isActive))
                || Boolean(remaster && (remaster.setup.running || remaster.testing));
            if (active) return watchers > 0 ? 1000 : 4000;
            return watchers > 0 ? 5000 : SLOW_MS;
        }
        return failures > STARTING_TRIES ? 60000 : 3000;
    }

    function arm() {
        clearTimeout(timer);
        if (snapshot.phase === 'off') return;
        timer = setTimeout(refresh, nextDelay());
        // Under Node (tests) a pending look must not keep the process alive.
        if (typeof timer.unref === 'function') timer.unref();
    }

    async function refresh() {
        try {
            accept(await call('GET', 'state'));
            failures = 0;
        } catch (error) {
            failures++;
            const everReady = snapshot.phase === 'ready';
            // 'not-found' and 403: a launcher without downloads, or a page it
            // doesn't know.
            const off = !everReady && (/^http-/.test(error.code) || error.code === 'not-found'
                || (error.code === 'no-launcher' && failures >= ABSENT_TRIES));
            if (off) emit({ phase: 'off', state: null });
        }
        arm();
    }

    return {
        get: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            if (!started) {
                started = true;
                if (supported()) refresh();
                else emit({ phase: 'off', state: null });
            }
            return () => listeners.delete(listener);
        },
        /** While something on screen shows progress, look more often. */
        watch() {
            watchers++;
            if (watchers === 1 && started) arm();
            return () => { watchers--; };
        },
        refresh,
        find: (type, videoId) => (snapshot.state ? snapshot.state.items.find((item) => item.type === type && item.videoId === videoId) || null : null),
        add: (items) => change('POST', 'items', { items }),
        remove: (id) => change('DELETE', `items/${id}`),
        act: (id, action, body) => change('POST', `items/${id}/${action}`, body || {}),
        setSettings: (patch) => change('POST', 'settings', patch),
        chooseFolder: () => change('POST', 'choose-folder', {}),
        /** 'setup', 'setup-stop' or 'setup-remove': the AI of AI Enhance. */
        remaster: (action) => change('POST', `remaster/${action}`, {}),
        saveMeta: (body) => call('POST', 'meta', body),
        setPlaying: (body) => call('POST', 'playing', body),
    };
}

module.exports = { createClient, DownloadsApiError, client: createClient() };

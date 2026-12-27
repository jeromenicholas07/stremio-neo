// Gets copies ready for "4K Enhance" ahead of time. Looking through a copy
// takes a minute or two on a debrid link, so turning it on for a title puts
// the title in a queue: the copies most likely to be played are found and
// studied in the background, one title at a time, and play right from their
// first frame. The Downloads page and the button show how far it is.
//
// Only while nothing plays: the connection is the player's then. What was
// half done is carried on afterwards.

const { isReadable } = require('../skipSegments/neighbours');
const { studyKeyOf, loadStudy, saveStudy, read, write } = require('./settings');

const QUEUE_KEY = 'neo_enhance_queue';
const KEEP_ITEMS = 30;
// The first is what Auto-Pick would play; the others are for picking by hand.
const COPIES = 3;
// Shorter than this it is a notice ("this file was removed"), not the film.
const MIN_SECONDS = 120;
// After the player closes: it may be on its way to the next episode.
const RESUME_AFTER_MS = 5000;
const RETRY_AFTER_MS = 5 * 60 * 1000;
const MAX_TRIES = 3;
// New copies turn up, so an old answer is looked into again when the title is
// opened.
const STALE_MS = 6 * 60 * 60 * 1000;

const idOf = ({ type, videoId }) => `${type}:${videoId}`;
const isStopped = (error) => Boolean(error) && error.name === 'AbortError';

/**
 * @typedef {{ type: string, metaId: string, videoId: string, name?: string,
 *   poster?: string, season?: number, episode?: number, title?: string }} Title
 *
 * An entry of the queue is a Title with
 *   status: 'waiting' | 'finding' | 'reading' | 'ready' | 'later' | 'failed'
 *     - 'later': no copy can be read ahead (`reason` says why); it is studied
 *       while it plays
 *   copies, copy, ready: how many there are, which is being read, how many are done
 *   done, total: the scenes looked at in that copy
 *
 * No addresses are kept: they can hold a private key.
 */

/**
 * @param {{ find: (title: Title, context: object) => Promise<{ streams: object[], reason: string | null }>,
 *   lengthOf: (stream: object, options: { streamingServerUrl: string, signal: AbortSignal }) => Promise<number | null>,
 *   studyCopy: Function, now?: () => number }} parts - `find` answers with the
 *   readable copies, likeliest first, or why there are none ('no-answer' when
 *   it is worth asking again)
 */
function createQueue({ find, lengthOf, studyCopy, now = Date.now }) {
    let context = null;
    let items = read(QUEUE_KEY).filter((item) => item && item.id).map((item) => (['finding', 'reading'].includes(item.status) ? { ...item, status: 'waiting' } : item));
    let holds = 0;
    let job = null; // { id, controller }
    let timer = null;
    let timerAt = Infinity;
    // The stream being played of a title, which goes before the others.
    const played = new Map();
    // Asked for before the page knew its add-ons.
    let asked = false;
    const listeners = new Set();
    let snapshot = { items, held: false };

    function emit() {
        snapshot = { items, held: holds > 0 };
        listeners.forEach((listener) => listener());
    }
    function save() {
        write(QUEUE_KEY, items.slice(0, KEEP_ITEMS));
    }
    function patch(id, change) {
        items = items.map((item) => (item.id === id ? { ...item, ...change } : item));
        emit();
        if (change.status !== undefined) save();
    }

    function runIn(ms) {
        const at = now() + ms;
        if (timer !== null && timerAt <= at) return;
        clearTimeout(timer);
        timerAt = at;
        timer = setTimeout(() => { timer = null; timerAt = Infinity; run(); }, ms);
        // Under Node (tests) a pending look must not keep the process alive.
        if (typeof timer.unref === 'function') timer.unref();
    }

    async function prepare(item, signal) {
        const mustGoOn = () => { if (signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' }); };
        patch(item.id, { status: 'finding' });
        const { streams, reason } = await find(item, context);
        mustGoOn();
        const own = played.get(item.id);
        const byKey = new Map((own && isReadable(own) ? [own] : []).concat(streams).map((stream) => [studyKeyOf(item.metaId, stream), stream]));
        const copies = Array.from(byKey).slice(0, COPIES);
        if (copies.length === 0) {
            if (reason === 'no-answer') throw new Error(reason);
            patch(item.id, { status: 'later', reason, checkedAt: now() });
            return;
        }
        let ready = 0;
        for (let index = 0; index < copies.length; index++) {
            const [key, stream] = copies[index];
            if (loadStudy(key) === null) {
                patch(item.id, { status: 'reading', copies: copies.length, copy: index + 1, ready, done: 0, total: 0 });
                const seconds = await lengthOf(stream, { streamingServerUrl: context.streamingServerUrl, signal }).catch(() => null);
                mustGoOn();
                const result = seconds !== null && seconds >= MIN_SECONDS ?
                    await studyCopy({
                        streamingServerUrl: context.streamingServerUrl, stream, key, seconds, signal,
                        onProgress: (done, total) => { if (!signal.aborted) patch(item.id, { done, total }); },
                    }).catch(() => null)
                    :
                    null;
                mustGoOn();
                if (result === null) continue;
                saveStudy(key, result);
            }
            ready++;
        }
        if (ready === 0) throw new Error('unreadable');
        patch(item.id, { status: 'ready', copies: copies.length, ready, reason: null, tries: 0, checkedAt: now() });
        played.delete(item.id);
    }

    async function run() {
        if (job !== null || holds > 0 || context === null) return;
        const due = items.filter((item) => item.status === 'waiting');
        const next = due.find((item) => !(item.notBefore > now()));
        if (!next) {
            if (due.length > 0) runIn(Math.max(1000, Math.min(...due.map((item) => item.notBefore)) - now()));
            return;
        }
        const controller = new AbortController();
        job = { id: next.id, controller };
        try {
            await prepare(next, controller.signal);
        } catch (error) {
            const item = items.find(({ id }) => id === next.id);
            if (controller.signal.aborted || isStopped(error)) {
                if (item) patch(next.id, { status: 'waiting' });
            } else if (item) {
                const tries = (item.tries || 0) + 1;
                patch(next.id, tries < MAX_TRIES ?
                    { status: 'waiting', reason: error.message, tries, notBefore: now() + RETRY_AFTER_MS }
                    :
                    { status: 'failed', reason: error.message, tries: 0, checkedAt: now() });
            }
        }
        job = null;
        run();
    }

    // Stops what is being read, unless it is `except`.
    function interrupt(except) {
        if (job !== null && job.id !== except) job.controller.abort();
    }

    function put(title, change) {
        const id = idOf(title);
        const old = items.find((item) => item.id === id);
        // The player may not know the name or the picture yet.
        const known = Object.fromEntries(Object.entries(title).filter(([, value]) => value !== undefined && value !== null));
        items = [{ addedAt: now(), ...old, ...known, id, ...change }].concat(items.filter((item) => item.id !== id)).slice(0, KEEP_ITEMS);
        emit();
        save();
    }
    const again = { status: 'waiting', reason: null, tries: 0, notBefore: 0 };

    return {
        get: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        /** What it needs of the page: `{ addons, streamingServerUrl, ... }`, passed on to `find`. */
        setContext(next) {
            context = next;
            if (asked) {
                asked = false;
                run();
            }
        },
        run,
        /** A title 4K Enhance is on for was opened: it is next. */
        want(title) {
            const item = items.find(({ id }) => id === idOf(title));
            const busy = job !== null && job.id === idOf(title);
            const fresh = item && ['ready', 'later', 'failed'].includes(item.status) && now() - (item.checkedAt || 0) < STALE_MS;
            put(title, busy || fresh ? {} : again);
            if (!busy && !fresh) interrupt(null);
            asked = context === null;
            run();
        },
        /** This very stream of it is being played. */
        play(title, stream) {
            if (loadStudy(studyKeyOf(title.metaId, stream)) !== null) {
                if (!items.some(({ id }) => id === idOf(title))) put(title, again);
                return;
            }
            played.set(idOf(title), stream);
            put(title, again);
        },
        retry(id) {
            const item = items.find((entry) => entry.id === id);
            if (item) put(item, again);
            run();
        },
        /** 4K Enhance was turned off for a title. */
        remove(metaId) {
            items.filter((item) => item.metaId === metaId).forEach(({ id }) => {
                played.delete(id);
                if (job !== null && job.id === id) job.controller.abort();
            });
            items = items.filter((item) => item.metaId !== metaId);
            emit();
            save();
        },
        /** While a player is open. Returns how to let go. */
        hold() {
            holds++;
            interrupt(null);
            emit();
            let held = true;
            return () => {
                if (!held) return;
                held = false;
                holds--;
                emit();
                if (holds === 0) runIn(RESUME_AFTER_MS);
            };
        },
    };
}

module.exports = { createQueue, idOf, COPIES };

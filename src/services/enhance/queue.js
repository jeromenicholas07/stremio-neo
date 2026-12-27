// Gets copies ready for "4K Enhance" ahead of time. Looking through a copy
// takes a minute or two on a debrid link, so turning it on for a title puts
// the title in a queue: the copies most likely to be played are found and
// studied in the background, one title at a time, and play right from their
// first frame. The Downloads page and the button show how far it is.
//
// Which copies: by themselves the first in Auto-Pick's order. A label says
// little about a poor copy, so any other can be picked by hand, and then it is
// that one alone.
//
// Only while nothing plays: the connection is the player's then. What was
// half done is carried on afterwards.

const { isReadable } = require('../skipSegments/neighbours');
const { describeCopy } = require('./copies');
const { studyKeyOf, loadStudy, saveStudy, loadChoice, saveChoice, read, write } = require('./settings');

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
 *   chosen: whether the copy was picked by hand
 *   list: the copies, `{ key, name, detail, ready }`, the one to play first
 *   copy: which of them is being read, from 1
 *   done, total: the scenes looked at in that copy
 *
 * No addresses are kept: they can hold a private key.
 */

/**
 * @param {{ find: (title: Title, context: object) => Promise<{ streams: object[], reason: string | null, all?: object[] }>,
 *   lengthOf: (stream: object, options: { streamingServerUrl: string, signal: AbortSignal }) => Promise<number | null>,
 *   studyCopy: Function, now?: () => number }} parts - `find` answers with the
 *   readable copies, likeliest first, or why there are none ('no-answer' when
 *   it is worth asking again)
 */
function createQueue({ find, lengthOf, studyCopy, now = Date.now }) {
    let context = null;
    // One whose findings are gone is got ready again.
    const isLost = ({ status, list }) => status === 'ready' && !(list || []).some(({ key }) => loadStudy(key) !== null);
    let items = read(QUEUE_KEY).filter((item) => item && item.id).map((item) => (['finding', 'reading'].includes(item.status) || isLost(item) ?
        { ...item, status: 'waiting', list: (item.list || []).map((copy) => ({ ...copy, ready: loadStudy(copy.key) !== null })) }
        :
        item));
    let holds = 0;
    let job = null; // { id, controller }
    let timer = null;
    let timerAt = Infinity;
    // The stream being played of a title, which goes before the others, and the
    // one picked by hand.
    const played = new Map();
    const picked = new Map();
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
        const choice = loadChoice(item.id);
        const known = picked.get(item.id) || null;
        patch(item.id, { status: 'finding', chosen: choice !== null });
        const { streams, reason, all = streams } = choice !== null && known !== null ? { streams: [], reason: null, all: [known] } : await find(item, context);
        mustGoOn();
        const own = choice !== null ?
            all.find((stream) => studyKeyOf(item.metaId, stream) === choice.key)
            :
            played.get(item.id);
        if (choice !== null && !own) {
            if (reason === 'no-answer') throw new Error(reason);
            patch(item.id, { status: 'later', reason: 'gone', checkedAt: now() });
            return;
        }
        // One looked at while it played needs no reading.
        const usable = (own && (isReadable(own) || loadStudy(studyKeyOf(item.metaId, own)) !== null) ? [own] : []).concat(choice !== null ? [] : streams);
        const copies = Array.from(new Map(usable.map((stream) => [studyKeyOf(item.metaId, stream), stream]))).slice(0, COPIES);
        const list = copies.map(([key, stream]) => ({ key, ...describeCopy(stream), ready: loadStudy(key) !== null }));
        if (copies.length === 0) {
            if (reason === 'no-answer') throw new Error(reason);
            patch(item.id, { status: 'later', reason: choice !== null ? 'not-ahead' : reason, list: choice !== null ? [{ ...choice, ready: false }] : [], checkedAt: now() });
            return;
        }
        for (let index = 0; index < copies.length; index++) {
            const [key, stream] = copies[index];
            if (list[index].ready) continue;
            patch(item.id, { status: 'reading', copy: index + 1, list: list.map((copy) => ({ ...copy })), done: 0, total: 0 });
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
            list[index].ready = true;
        }
        // One that cannot be read may not play either: the others go first.
        const ready = list.filter((copy) => copy.ready);
        if (ready.length === 0) {
            patch(item.id, { list });
            throw new Error('unreadable');
        }
        patch(item.id, { status: 'ready', list: ready, reason: null, tries: 0, checkedAt: now() });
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
            // Its link may have run out: a new one next time.
            if (!controller.signal.aborted) picked.delete(next.id);
            if (controller.signal.aborted || isStopped(error)) {
                if (item && (item.status === 'finding' || item.status === 'reading')) patch(next.id, { status: 'waiting' });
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
    const readyWith = (copy, chosen) => ({ status: 'ready', chosen, list: [{ ...copy, ready: true }], reason: null, tries: 0, checkedAt: now() });
    // A title that is new here. The copy picked for it before may be ready.
    function begin(title) {
        const choice = loadChoice(idOf(title));
        if (choice === null) return again;
        return loadStudy(choice.key) !== null ? readyWith(choice, true) : { ...again, chosen: true, list: [{ ...choice, ready: false }] };
    }
    // From the start, and first: another copy than the one being read.
    function restart(title, change) {
        interrupt(null);
        put(title, { ...again, ...change });
        asked = context === null;
        run();
    }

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
            // Turned off and on again, the work on it may still be stopping.
            const busy = Boolean(item) && job !== null && job.id === item.id && !job.controller.signal.aborted;
            const fresh = item && Array.isArray(item.list) && ['ready', 'later', 'failed'].includes(item.status) && now() - (item.checkedAt || 0) < STALE_MS;
            const change = busy || fresh ? {} : item ? again : begin(title);
            put(title, change);
            if (change.status === 'waiting') interrupt(null);
            asked = context === null;
            run();
        },
        /** This copy of it, and no other. */
        choose(title, stream) {
            const id = idOf(title);
            const choice = { key: studyKeyOf(title.metaId, stream), ...describeCopy(stream) };
            saveChoice(id, choice);
            picked.set(id, stream);
            restart(title, { chosen: true, list: [{ ...choice, ready: loadStudy(choice.key) !== null }], done: 0, total: 0 });
        },
        /** Back to Auto-Pick's order. */
        unchoose(title) {
            const id = idOf(title);
            const item = items.find((entry) => entry.id === id);
            saveChoice(id, null);
            picked.delete(id);
            if (item) restart(item, { chosen: false, list: [], done: 0, total: 0 });
        },
        /** This very stream of it is being played, or was looked at meanwhile. */
        play(title, stream) {
            const key = studyKeyOf(title.metaId, stream);
            if (loadStudy(key) !== null) {
                const item = items.find(({ id }) => id === idOf(title));
                if (!item) {
                    const start = begin(title);
                    put(title, start.chosen ? start : readyWith({ key, ...describeCopy(stream) }, false));
                    return;
                }
                const { list = [], status } = item;
                const idle = status === 'later' || status === 'failed' || (status === 'waiting' && list.length === 0);
                const listed = list.some((copy) => copy.key === key);
                if (!listed && (item.chosen || !idle)) return;
                patch(item.id, {
                    list: listed ? list.map((copy) => (copy.key === key ? { ...copy, ready: true } : copy)) : [{ key, ...describeCopy(stream), ready: true }],
                    ...(idle ? { status: 'ready', reason: null, checkedAt: now() } : {}),
                });
                return;
            }
            // Another than the one picked: just this once, the pick stays.
            if (loadChoice(idOf(title)) !== null) return;
            played.set(idOf(title), stream);
            put(title, again);
        },
        retry(id) {
            const item = items.find((entry) => entry.id === id);
            if (item) put(item, again);
            run();
        },
        /** 4K Enhance was turned off for a title. The copy picked for it is still
         *  that when it is turned on again, as for comparing in the player. */
        remove(metaId) {
            items.filter((item) => item.metaId === metaId).forEach(({ id }) => {
                played.delete(id);
                picked.delete(id);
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

module.exports = { createQueue, idOf };

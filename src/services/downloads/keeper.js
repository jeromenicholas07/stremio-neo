// The part of downloading that needs the page: it knows the add-ons, the
// engine doesn't. While Neo is open it gives the engine
//   - a fresh link when one expired, or the next stream when one failed,
//   - the details and subtitles for watching with no internet,
//   - the automatic downloads, in the order of Continue Watching.

const { getEffectiveAutoPickSettings } = require('../../common/autoPick');
const { fetchStreams, rankStreams, streamKey, forEngine } = require('./streams');
const { fetchMeta, fetchSubtitles } = require('./details');
const { listWanted, allowedStreams, readHistory, readDismissed } = require('./auto');
const { doubtsAbout } = require('./rightFile');

const MINUTE = 60 * 1000;
const RETRY_MS = 2 * MINUTE;
const DETAILS_RETRY_MS = 5 * MINUTE;
const SUBTITLES_RETRY_MS = 10 * MINUTE;
const AUTO_EVERY_MS = 30 * MINUTE;
const META_KEPT_MS = 6 * 60 * MINUTE;
const NO_STREAM_RETRY_MS = 3 * 60 * MINUTE;
const NO_ANSWER_RETRY_MS = 5 * MINUTE;
const FAILED_RETRY_MS = 6 * 60 * MINUTE;
// Automatic downloads the engine has to do at any time. It takes them in the
// order they were added, so with few there a change in the list counts soon.
// More when they carry on after Neo closes: nobody adds any then.
const QUEUED_AHEAD = 4;
const QUEUED_AHEAD_CLOSING = 20;
// An automatic torrent is given this long to get going. At the speed it has
// then, one that needs more than SLOW_MS is swapped for another, a few times;
// one that needs more than HOPELESS_MS makes way, as torrents are downloaded
// one at a time.
const PACE_MS = 10 * MINUTE;
const SLOW_MS = 12 * 60 * MINUTE;
const HOPELESS_MS = 24 * 60 * MINUTE;
const MAX_SWAPS = 2;
// Between these, whatever else needs the add-ons gets a turn.
const LOOKUPS_IN_A_ROW = 8;
// The same file under a fresh link this often without a byte more: it is the
// file, not the link.
const MAX_SAME_LINK = 3;
const MAX_LOOKUPS = 3;
// No add-on answers at all: more likely the connection than the file, so keep
// trying for an hour.
const MAX_LOOKUPS_NO_ANSWER = 30;

/**
 * The stream a download should go on with.
 *
 * @param {object} item - as the engine describes it
 * @param {Array} streams - what the add-ons have for it now
 * @param {{ settings: object, linkFails: boolean }} options - `linkFails`:
 *   fresh links to the same file didn't help
 * @returns {object|null}
 */
function chooseReplacement(item, streams, { settings, linkFails }) {
    const current = streamKey(item.stream);
    if (item.reason === 'expired' && !linkFails) {
        const same = streams.find((stream) => streamKey(stream) === current);
        if (same) return same;
    }
    // One the person picked by hand is theirs to replace.
    if (!item.auto && !item.batch) return null;
    const tried = item.tried.concat(current);
    if (item.auto) return allowedStreams(streams, item, settings, tried)[0] || null;
    const quality = /^season:(720p|1080p):/.exec(item.batch);
    const ranked = rankStreams(streams, getEffectiveAutoPickSettings(item.type, item.metaId), {
        tried, anySource: true, quality: quality ? quality[1] : undefined,
    });
    const group = item.stream.bingeGroup;
    return (group && ranked.find((stream) => stream.behaviorHints && stream.behaviorHints.bingeGroup === group)) || ranked[0] || null;
}

// The automatic downloads that turning the switch off paused, for when it is
// turned on again.
const PAUSED_KEY = 'neo_downloads_paused';

function readPaused() {
    try {
        const list = JSON.parse(localStorage.getItem(PAUSED_KEY) || '[]');
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function savePaused(ids) {
    try {
        if (ids.length > 0) localStorage.setItem(PAUSED_KEY, JSON.stringify(ids));
        else localStorage.removeItem(PAUSED_KEY);
    } catch { /* they stay paused, with a button to resume */ }
}

const TO_DO = ['queued', 'downloading', 'waiting', 'needs-stream'];
const waitsForRoom = (item) => item.status === 'waiting' && (item.reason === 'limit' || item.reason === 'floor');
// Only in the list so far: nothing is lost by taking it out.
const notStarted = (item) => item.auto && TO_DO.includes(item.status) && item.status !== 'downloading' && !(item.received > 0);

/**
 * @param {{ client: object, now?: () => number, isOnline?: () => boolean,
 *   onAutoStatus?: (status: object) => void }} options - `onAutoStatus` is told
 *   how far the automatic downloads are, for the Downloads page
 */
function createKeeper({ client, now = Date.now, isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false, onAutoStatus = () => { /* nobody looks */ } }) {
    let context = { addons: [], continueWatching: [], subtitleLanguages: [] };
    let running = false;
    let again = false;
    const notBefore = new Map();
    const links = new Map();
    let autoSignature = null;
    let autoPickUsed = null;
    let wasOn = null;
    let wanted = [];
    let leftOut = 0;
    const metas = new Map();
    const withoutStream = new Set();
    const pace = new Map();
    // Watched here. Continue Watching may not have moved on yet when the engine
    // removes one of these to make room.
    const watched = new Set();
    let autoStatus = null;

    const due = (key) => !(notBefore.get(key) > now());
    const wait = (key, ms) => notBefore.set(key, now() + ms);

    async function replaceStreams() {
        for (const { id } of client.get().state.items.filter((item) => item.status === 'needs-stream')) {
            const key = `stream:${id}`;
            const item = client.get().state.items.find((candidate) => candidate.id === id);
            if (!item || item.status !== 'needs-stream' || !due(key)) continue;
            const history = links.get(id) || { received: -1, same: 0, lookups: 0 };
            if (item.received > history.received) Object.assign(history, { received: item.received, same: 0, lookups: 0 });
            links.set(id, history);

            const { streams, asked, failed } = await fetchStreams(context.addons, item.type, item.videoId);
            const stream = chooseReplacement(item, streams, {
                settings: client.get().state.settings,
                linkFails: history.same >= MAX_SAME_LINK,
            });
            if (stream) {
                history.same = streamKey(stream) === streamKey(item.stream) ? history.same + 1 : 0;
                history.lookups = 0;
                await client.act(id, 'source', forEngine(stream));
            } else if ((failed > 0 || streams.length === 0) && ++history.lookups < (failed === asked ? MAX_LOOKUPS_NO_ANSWER : MAX_LOOKUPS)) {
                // An add-on didn't answer, or had nothing at all where there
                // was a stream before: it may well have the file.
                wait(key, RETRY_MS);
            } else {
                await client.act(id, 'give-up', { reason: item.reason });
            }
        }
    }

    // A debrid service can send another file than the add-on named. The name it
    // comes under is known as soon as it starts.
    async function swapWrongFiles() {
        for (const item of client.get().state.items) {
            if (!item.auto || !item.sourceName || !TO_DO.includes(item.status)) continue;
            const { type, season, episode } = item;
            if (doubtsAbout({ behaviorHints: { filename: item.sourceName } }, { type, season, episode }) !== null) continue;
            const key = `wrong:${item.id}:${item.sourceName}`;
            if (!due(key)) continue;
            wait(key, FAILED_RETRY_MS);
            const { streams } = await fetchStreams(context.addons, item.type, item.videoId);
            const stream = chooseReplacement({ ...item, reason: 'removed' }, streams, { settings: client.get().state.settings, linkFails: false });
            if (stream) {
                await client.act(item.id, 'source', forEngine(stream));
            } else {
                await client.remove(item.id);
                withoutStream.add(item.videoId);
                wait(`none:${item.videoId}`, NO_STREAM_RETRY_MS);
            }
        }
    }

    async function swapSlowTorrents() {
        for (const item of client.get().state.items) {
            // Between two tries it is 'queued' with a reason. Waiting for a
            // stream or the internet isn't the torrent's doing.
            const trying = item.status === 'downloading' || (item.status === 'queued' && item.reason && !['streaming', 'offline'].includes(item.reason));
            if (!item.auto || item.kind !== 'torrent' || !trying) {
                pace.delete(item.id);
                continue;
            }
            const file = streamKey(item.stream);
            const since = pace.get(item.id);
            if (!since || since.file !== file || item.received < since.received) {
                pace.set(item.id, { file, at: now(), received: item.received });
                continue;
            }
            const passed = now() - since.at;
            if (passed < PACE_MS) continue;
            pace.set(item.id, { file, at: now(), received: item.received });
            const left = item.size > 0 && item.received > since.received ? (item.size - item.received) / (item.received - since.received) * passed : Infinity;
            if (left <= SLOW_MS) continue;

            let stream = null;
            if (item.tried.length < MAX_SWAPS) {
                const { streams } = await fetchStreams(context.addons, item.type, item.videoId);
                stream = chooseReplacement({ ...item, reason: 'stalled' }, streams, { settings: client.get().state.settings, linkFails: false });
            }
            if (stream) {
                await client.act(item.id, 'source', forEngine(stream));
            } else if (left > HOPELESS_MS) {
                await client.remove(item.id);
                withoutStream.add(item.videoId);
                wait(`none:${item.videoId}`, NO_STREAM_RETRY_MS);
            }
        }
    }

    async function saveDetails() {
        const titles = new Map(client.get().state.items.filter((item) => !item.hasDetails).map((item) => [`meta:${item.type}:${item.metaId}`, item]));
        for (const [key, { type, metaId }] of titles) {
            if (!due(key)) continue;
            wait(key, DETAILS_RETRY_MS);
            const meta = await fetchMeta(context.addons, type, metaId);
            if (meta) await client.saveMeta({ type, id: metaId, meta });
        }
    }

    async function saveSubtitles() {
        const { state } = client.get();
        const languages = state.settings.subtitleLanguages || context.subtitleLanguages;
        for (const item of state.items.filter((entry) => entry.status === 'done' && !entry.missing && !entry.subtitlesChecked)) {
            const key = `subtitles:${item.id}`;
            if (!due(key)) continue;
            wait(key, SUBTITLES_RETRY_MS);
            const subtitles = await fetchSubtitles(context.addons, item, languages.filter((lang) => !item.subtitles.includes(lang)));
            if (subtitles) await client.act(item.id, 'subtitles', { subtitles });
        }
    }

    // Details change rarely, and the whole list needs them each time.
    async function cachedMeta(type, id) {
        const key = `${type}:${id}`;
        const kept = metas.get(key);
        if (kept && now() - kept.at < META_KEPT_MS) return kept.meta;
        const meta = await fetchMeta(context.addons, type, id);
        if (meta) metas.set(key, { at: now(), meta: { name: meta.name, releaseInfo: meta.releaseInfo, runtime: meta.runtime, videos: meta.videos } });
        return meta;
    }

    const isOn = () => client.get().state.settings.autoEnabled;

    function reportAutomatic() {
        const next = !isOn() || (wanted.length === 0 && leftOut === 0) ? null : {
            wanted: wanted.length,
            leftOut,
            videoIds: wanted.map(({ videoId }) => videoId),
            noStream: wanted.filter(({ videoId }) => withoutStream.has(videoId)).length,
        };
        if (JSON.stringify(next) === JSON.stringify(autoStatus)) return;
        autoStatus = next;
        onAutoStatus(next);
    }

    // What there should be, looked at when Continue Watching or the settings
    // change, and now and then for new episodes.
    async function updateWanted() {
        const { settings } = client.get().state;
        const autoPick = JSON.stringify(context.continueWatching.map((item) => getEffectiveAutoPickSettings(item.type, item._id)));
        const signature = JSON.stringify([
            context.continueWatching.map((item) => [item._id, item.deepLinks && item.deepLinks.metaDetailsStreams, item.progress >= 90]),
            settings.autoEpisodes, settings.autoMinSeeders, settings.autoMaxEpisodeBytes, settings.autoMaxMovieBytes, autoPick,
        ]);
        if (signature === autoSignature && !due('auto')) return;
        const dismissed = new Set(readDismissed());
        const { wanted: found, unknown, leftOut: others } = await listWanted({
            items: context.continueWatching, settings, history: readHistory(), fetchMeta: cachedMeta, now: now(),
        });
        leftOut = others;
        // Other settings may allow a stream the last ones didn't.
        if (autoSignature !== null && signature !== autoSignature) withoutStream.forEach((videoId) => notBefore.delete(`none:${videoId}`));
        autoSignature = signature;
        wait('auto', unknown.size > 0 ? NO_ANSWER_RETRY_MS : AUTO_EVERY_MS);
        wanted = found.filter(({ videoId }) => !dismissed.has(videoId));

        // Chosen by other Auto-Pick settings: these are looked up again.
        const chooseAgain = autoPickUsed !== null && autoPick !== autoPickUsed;
        autoPickUsed = autoPick;
        // Watched elsewhere, or no longer in the list. What is on the disk stays.
        const videoIds = new Set(wanted.map(({ videoId }) => videoId));
        for (const item of client.get().state.items.filter(notStarted)) {
            if (chooseAgain || (!videoIds.has(item.videoId) && !unknown.has(item.metaId))) await client.remove(item.id);
        }
    }

    // One lookup for an automatic download. null: none it may use, for now.
    async function findStream(want, tried) {
        const { videoId } = want;
        const { streams, failed } = await fetchStreams(context.addons, want.type, videoId);
        const [stream] = allowedStreams(streams, want, client.get().state.settings, tried);
        if (stream) {
            withoutStream.delete(videoId);
            return stream;
        }
        withoutStream.add(videoId);
        wait(`none:${videoId}`, failed > 0 ? NO_ANSWER_RETRY_MS : NO_STREAM_RETRY_MS);
        return null;
    }

    /**
     * Keeps the engine supplied from the top of the list.
     * @returns {Promise<boolean>} whether there is more to look up right away
     */
    async function fillQueue() {
        const rank = new Map(wanted.map(({ videoId }, index) => [videoId, index]));
        let lookups = 0;
        for (const [index, want] of wanted.entries()) {
            // Turned off while looking.
            if (!isOn()) return false;
            const { state } = client.get();
            const item = state.items.find((candidate) => candidate.type === want.type && candidate.videoId === want.videoId);
            const lower = state.items.filter((candidate) => notStarted(candidate) && rank.get(candidate.videoId) > index);
            if (item) {
                // The space goes to the top of the list, so nothing below this
                // one may take it; unless this one can never fit.
                if (waitsForRoom(item) && !(item.size >= state.settings.limitBytes)) {
                    for (const { id } of lower) await client.remove(id);
                    return false;
                }
                if (item.auto && item.status === 'error' && due(`retry:${item.id}`)) {
                    wait(`retry:${item.id}`, FAILED_RETRY_MS);
                    const { streams } = await fetchStreams(context.addons, item.type, item.videoId);
                    // The same file if only its link was lost.
                    const stream = chooseReplacement(item, streams, { settings: state.settings, linkFails: false });
                    if (stream) await client.act(item.id, 'source', forEngine(stream));
                }
                continue;
            }
            if (watched.has(want.videoId) || !due(`none:${want.videoId}`)) continue;

            const ahead = state.settings.keepRunning ? QUEUED_AHEAD_CLOSING : QUEUED_AHEAD;
            const before = state.items.filter((candidate) => candidate.auto && TO_DO.includes(candidate.status) && !waitsForRoom(candidate) && !lower.includes(candidate));
            if (before.length >= ahead) return false;
            if (++lookups > LOOKUPS_IN_A_ROW) return true;
            const stream = await findStream(want);
            if (!stream) continue;
            // The engine goes by the order they were added in: these get their
            // turn again further down.
            for (const { id } of lower) await client.remove(id);
            await client.add([{ ...want, auto: true, ...forEngine(stream) }]);
        }
        return false;
    }

    // Off means nothing more is downloaded: what was only in the list goes, and
    // what had started waits, with what it has. Only when it is turned off, so
    // one the person then resumes themselves runs.
    async function followSwitch() {
        const on = isOn();
        const before = wasOn;
        wasOn = on;
        if (before === true && !on) {
            const automatic = client.get().state.items.filter((item) => item.auto && TO_DO.includes(item.status));
            savePaused(readPaused().concat(automatic.filter((item) => !notStarted(item)).map(({ id }) => id)));
            for (const item of automatic) {
                if (notStarted(item)) await client.remove(item.id);
                else await client.act(item.id, 'pause');
            }
        } else if (on && before !== true) {
            const paused = readPaused();
            savePaused([]);
            for (const { id } of client.get().state.items.filter((item) => paused.includes(item.id) && item.status === 'paused')) await client.act(id, 'resume');
        }
    }

    async function queueAutomatic() {
        client.get().state.items.filter((item) => item.watchedAt).forEach((item) => watched.add(item.videoId));
        // An empty list says nothing: it is also what there is just after Neo
        // opens, and while signing in.
        if (!isOn() || context.addons.length === 0 || context.continueWatching.length === 0) {
            autoSignature = null;
            wanted = [];
            leftOut = 0;
            reportAutomatic();
            return;
        }
        await updateWanted();
        reportAutomatic();
        const more = await fillQueue();
        reportAutomatic();
        if (more) again = true;
    }

    /** Look at everything once. Called whenever the engine's state changes. */
    async function run() {
        if (client.get().phase !== 'ready' || !isOnline()) return;
        if (running) {
            again = true;
            return;
        }
        running = true;
        try {
            for (const step of [followSwitch, replaceStreams, swapWrongFiles, swapSlowTorrents, saveDetails, saveSubtitles, queueAutomatic]) {
                // One that fails (the launcher went away, say) is due again on
                // the next change; it mustn't hold up the others.
                await step().catch(() => { /* next time */ });
            }
        } finally {
            running = false;
        }
        if (again) {
            again = false;
            await run();
        }
    }

    return {
        run,
        setContext(next) { context = { ...context, ...next }; },
        autoStatus: () => autoStatus,
    };
}

module.exports = { createKeeper, chooseReplacement };

// The part of downloading that needs the page: it knows the add-ons, the
// engine doesn't. While Neo is open it gives the engine
//   - a fresh link when one expired, or the next stream when one failed,
//   - the details and subtitles for watching with no internet,
//   - the automatic downloads.

const { getPlayableAutoPickSettings, getDefaultAutoPickSettings } = require('../../common/autoPick');
const { fetchStreams, rankStreams, streamKey, forEngine } = require('./streams');
const { fetchMeta, fetchSubtitles } = require('./details');
const { findAutoDownloads, allowedStreams } = require('./auto');

const MINUTE = 60 * 1000;
const RETRY_MS = 2 * MINUTE;
const DETAILS_RETRY_MS = 5 * MINUTE;
const SUBTITLES_RETRY_MS = 10 * MINUTE;
const AUTO_EVERY_MS = 30 * MINUTE;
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
    if (item.auto) return allowedStreams(streams, item.metaId, settings, tried)[0] || null;
    const quality = /^season:(720p|1080p):/.exec(item.batch);
    const ranked = rankStreams(streams, getPlayableAutoPickSettings(item.type, item.metaId) || getDefaultAutoPickSettings(), {
        tried, anySource: true, quality: quality ? quality[1] : undefined,
    });
    const group = item.stream.bingeGroup;
    return (group && ranked.find((stream) => stream.behaviorHints && stream.behaviorHints.bingeGroup === group)) || ranked[0] || null;
}

function createKeeper({ client, now = Date.now, isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false }) {
    let context = { addons: [], continueWatching: [], subtitleLanguages: [] };
    let running = false;
    let again = false;
    const notBefore = new Map();
    const links = new Map();
    let autoSignature = null;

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
            } else if ((failed > 0 || asked === 0) && ++history.lookups < (failed === asked ? MAX_LOOKUPS_NO_ANSWER : MAX_LOOKUPS)) {
                // An add-on didn't answer: it may well have the file.
                wait(key, RETRY_MS);
            } else {
                await client.act(id, 'give-up', { reason: item.reason });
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

    async function queueAutomatic() {
        const { state } = client.get();
        if (!state.settings.autoEnabled || context.addons.length === 0) {
            autoSignature = null;
            return;
        }
        const { autoShows, autoEpisodes, autoMaxQuality, autoMinSeeders, autoMaxEpisodeBytes } = state.settings;
        const signature = JSON.stringify([
            context.continueWatching.slice(0, autoShows).map((item) => [item._id, item.deepLinks, item.progress >= 90]),
            autoShows, autoEpisodes, autoMaxQuality, autoMinSeeders, autoMaxEpisodeBytes,
        ]);
        if (signature === autoSignature && !due('auto')) return;
        autoSignature = signature;
        wait('auto', AUTO_EVERY_MS);
        const items = await findAutoDownloads({ items: context.continueWatching, addons: context.addons, state, now: now() });
        // The switch may have been turned off while looking.
        if (items.length > 0 && client.get().state.settings.autoEnabled) await client.add(items);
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
            for (const step of [replaceStreams, saveDetails, saveSubtitles, queueAutomatic]) {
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
    };
}

module.exports = { createKeeper, chooseReplacement };

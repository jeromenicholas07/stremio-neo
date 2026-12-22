// Automatic downloads: the next episodes of the shows at the top of Continue
// Watching, for people who stream over P2P. Anyone whose streams come from a
// debrid service is left alone, because Auto-Pick's best stream for the
// episode is then a direct link.

const { getPlayableAutoPickSettings, getDefaultAutoPickSettings } = require('../../common/autoPick');
const { sortEpisodes, upNext } = require('../../common/nextEpisodes');
const { fetchMeta } = require('./details');
const { fetchStreams, rankStreams, isTorrent, forEngine } = require('./streams');

const DISMISSED_KEY = 'neo_downloads_dismissed';
const MAX_DISMISSED = 300;

function readDismissed() {
    try {
        const list = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]');
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

// An automatic download the person deleted isn't fetched again.
function dismiss(videoId) {
    try {
        localStorage.setItem(DISMISSED_KEY, JSON.stringify(readDismissed().filter((id) => id !== videoId).concat(videoId).slice(-MAX_DISMISSED)));
    } catch { /* storage full: it may come back */ }
}

/** Which stream an automatic download may use; [] when there is none. */
function allowedStreams(streams, metaId, settings, tried) {
    return rankStreams(streams, getPlayableAutoPickSettings('series', metaId) || getDefaultAutoPickSettings(), {
        tried,
        torrentsOnly: true,
        quality: settings.autoMaxQuality,
        minSeeders: settings.autoMinSeeders,
        maxBytes: settings.autoMaxEpisodeBytes,
    });
}

/**
 * What to add now.
 *
 * @param {{ items: Array, addons: Array, state: object, now?: number }} input -
 *   `items`: Continue Watching, top first; `state`: the engine's
 * @returns {Promise<Array>} for the engine's `add`
 */
async function findAutoDownloads({ items, addons, state, now = Date.now() }) {
    const { settings } = state;
    const dismissed = new Set(readDismissed());
    const have = new Set(state.items.map((item) => item.videoId));
    const wanted = [];
    for (const item of items.filter((entry) => entry && entry.type === 'series').slice(0, settings.autoShows)) {
        const meta = await fetchMeta(addons, 'series', item._id);
        if (!meta) continue;
        const episodes = upNext(item, sortEpisodes(meta.videos), settings.autoEpisodes)
            .filter((video) => !(Date.parse(video.released) > now));
        for (const video of episodes) {
            if (have.has(video.id) || dismissed.has(video.id)) continue;
            const { streams } = await fetchStreams(addons, 'series', video.id);
            const autoPick = getPlayableAutoPickSettings('series', item._id) || getDefaultAutoPickSettings();
            const [best] = rankStreams(streams, autoPick);
            // Streams from a debrid service: no need for a copy.
            if (!best || !isTorrent(best)) continue;
            const [stream] = allowedStreams(streams, item._id, settings);
            if (!stream) continue;
            wanted.push({
                type: 'series',
                metaId: item._id,
                videoId: video.id,
                name: meta.name,
                title: video.title,
                season: video.season,
                episode: video.episode,
                auto: true,
                ...forEngine(stream),
            });
        }
    }
    return wanted;
}

module.exports = { findAutoDownloads, allowedStreams, dismiss, readDismissed };

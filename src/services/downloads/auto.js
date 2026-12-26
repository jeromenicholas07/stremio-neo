// Automatic downloads: everything in Continue Watching, from the top of the
// list down, each show with its next episodes. keeper.js hands them to the
// engine in that order, until the space for downloads is used up.
//
// A film or episode with a debrid stream is only ever downloaded from there.
// P2P shows the person's IP address to others, so it is left to people who
// stream that way.

const { getPlayableAutoPickSettings, getDefaultAutoPickSettings } = require('../../common/autoPick');
const { WATCHED_PERCENT, videoIdOf, sortEpisodes, upNext } = require('../../common/nextEpisodes');
const { rankStreams, isTorrent } = require('./streams');
const { yearOf } = require('./format');

const DISMISSED_KEY = 'neo_downloads_dismissed';
const MAX_DISMISSED = 300;
// Titles whose details are looked up at the same time.
const AT_ONCE = 5;

// How add-ons mark a debrid service's streams: [RD+], [AD download], [TB⚡]…
const DEBRID_NAME = /\[(?:rd|ad|pm|dl|tb|oc|ed|putio)\b[^\]]*\]|debrid/i;
// The service has to fetch these first, which can take hours or fail.
const UNCACHED_NAME = /\[[a-z]{2,5}[\s-]?(?:download|dl)\]/i;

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

/** The streams an automatic download may use, best first. */
function allowedStreams(streams, { type, metaId }, settings, tried) {
    const autoPick = getPlayableAutoPickSettings(type, metaId) || getDefaultAutoPickSettings();
    const debrid = rankStreams(streams, autoPick).some((stream) => !isTorrent(stream))
        || streams.some((stream) => !isTorrent(stream) && DEBRID_NAME.test(stream.name || ''));
    const allowed = rankStreams(debrid ? streams.filter((stream) => !isTorrent(stream)) : streams, autoPick, {
        tried,
        quality: settings.autoMaxQuality,
        minSeeders: settings.autoMinSeeders,
        maxBytes: type === 'series' ? settings.autoMaxEpisodeBytes : settings.autoMaxMovieBytes,
    });
    const uncached = (stream) => UNCACHED_NAME.test(stream.name || '');
    return allowed.filter((stream) => !uncached(stream)).concat(allowed.filter(uncached));
}

const isFinished = (item) => typeof item.progress === 'number' && item.progress >= WATCHED_PERCENT;

/**
 * Every film and episode there should be, the most important first: for each
 * title from the top of the list, what the person is on and then what follows.
 *
 * @param {{ items: Array, settings: object, now?: number,
 *   fetchMeta: (type: string, id: string) => Promise<object|null> }} input -
 *   `items`: Continue Watching, top first; `settings`: the engine's
 * @returns {Promise<{ wanted: Array, unknown: Set<string> }>} `unknown`: shows
 *   whose episodes couldn't be looked up
 */
async function listWanted({ items, settings, fetchMeta, now = Date.now() }) {
    const titles = items.filter((item) => item && (item.type === 'movie' ? !isFinished(item) : item.type === 'series' && videoIdOf(item)));
    const wanted = [];
    const unknown = new Set();
    for (let start = 0; start < titles.length; start += AT_ONCE) {
        const some = titles.slice(start, start + AT_ONCE);
        const metas = await Promise.all(some.map((item) => fetchMeta(item.type, item._id)));
        some.forEach((item, index) => {
            const meta = metas[index];
            if (item.type === 'movie') {
                wanted.push({ type: 'movie', metaId: item._id, videoId: item._id, name: (meta && meta.name) || item.name, year: yearOf(meta && meta.releaseInfo) });
                return;
            }
            if (!meta) {
                unknown.add(item._id);
                return;
            }
            const count = settings.autoEpisodes + (isFinished(item) ? 0 : 1);
            upNext(item, sortEpisodes(meta.videos), count)
                .filter((video) => !(Date.parse(video.released) > now))
                .forEach((video) => wanted.push({
                    type: 'series', metaId: item._id, videoId: video.id, name: meta.name, title: video.title, season: video.season, episode: video.episode,
                }));
        });
    }
    return { wanted, unknown };
}

module.exports = { listWanted, allowedStreams, dismiss, readDismissed };

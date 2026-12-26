// Automatic downloads: what the person is watching, from the top of Continue
// Watching down, each show with its next episodes. keeper.js hands them to the
// engine in that order, until the space for downloads is used up.
//
// Continue Watching also keeps whatever was opened for a moment, and shows
// dropped months ago. Those are left out until they are watched again.
//
// A film or episode with a debrid stream is only ever downloaded from there.
// P2P shows the person's IP address to others, so it is left to people who
// stream that way.

const { getEffectiveAutoPickSettings, streamSourceKeys, detectQuality } = require('../../common/autoPick');
const { WATCHED_PERCENT, videoIdOf, sortEpisodes, upNext } = require('../../common/nextEpisodes');
const { rankStreams, isTorrent, seedersOf } = require('./streams');
const { yearOf } = require('./format');
const { doubtsAbout, MAX_DOUBTS } = require('./rightFile');

const DISMISSED_KEY = 'neo_downloads_dismissed';
const MAX_DISMISSED = 300;
const RECENT_DAYS = 30;
const BRIEF_MINUTES = 5;
// This much of an episode watched in all: they have seen one.
const ONE_EPISODE = 0.7;
// Below this many, a torrent is often slow or never finishes.
const HEALTHY_SEEDERS = 20;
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

/**
 * What was watched and when, by title. Stremio's core doesn't tell the page,
 * so this reads the library where the core saves it.
 * @returns {Map<string, { lastWatched: number, watched: number, duration: number, timesWatched: number }>}
 *   times in ms; empty when it can't be read
 */
function readHistory() {
    const history = new Map();
    // The most recent titles are kept apart from the rest.
    for (const key of ['library', 'library_recent']) {
        try {
            const { items } = JSON.parse(localStorage.getItem(key) || '{"items":{}}');
            Object.entries(items).forEach(([id, { state }]) => history.set(id, {
                lastWatched: Date.parse(state.lastWatched), watched: state.overallTimeWatched, duration: state.duration, timesWatched: state.timesWatched,
            }));
        } catch { /* everything counts as being watched then */ }
    }
    return history;
}

/** Whether the person is really watching a title in Continue Watching. */
function isWatching(item, history, now) {
    const past = history.get(item._id);
    if (!past) return true;
    if (past.watched < BRIEF_MINUTES * 60 * 1000) return false;
    // Up to date with the show, and a new episode came out.
    if (item.notifications > 0 && !(item.progress > 0)) return true;
    return !(past.lastWatched < now - RECENT_DAYS * 24 * 60 * 60 * 1000);
}

// While someone is trying out a show, its next episodes may never be watched.
function hasSeenOne(item, history) {
    const past = history.get(item._id);
    return !past || past.timesWatched > 0 || !(past.watched < past.duration * ONE_EPISODE);
}

// "25 min", "1h 20min"
function minutesOf(runtime) {
    const [, hours, minutes] = /(?:(\d+)\s*h\w*)?\s*(\d+)?/.exec(String(runtime || '').trim());
    return Number(hours || 0) * 60 + Number(minutes || 0) || null;
}

// Auto-Pick's sources by debrid service.
const SERVICES = [['rd_plus', 'rd_download'], ['debridlink'], ['alldebrid'], ['premiumize']];

const isOn = (autoPick, key) => autoPick.sources.some((source) => source.key === key && source.enabled);

// A stream of a debrid source that is switched off. It also counts as one of
// the add-on it comes from, and would get in as that.
const isSwitchedOff = (stream, autoPick) => {
    const own = streamSourceKeys(stream).filter((key) => SERVICES.some((service) => service.includes(key)));
    return own.length > 0 && !own.some((key) => isOn(autoPick, key));
};

// A stream from a debrid service the person uses.
const isDebrid = (stream, autoPick) => {
    if (isTorrent(stream) || !DEBRID_NAME.test(stream.name || '')) return false;
    const service = SERVICES.find((keys) => keys.some((key) => streamSourceKeys(stream).includes(key)));
    return !service || service.some((key) => isOn(autoPick, key));
};

// The one of the person's sources a stream counts as, like Auto-Pick has it.
const sourceOf = (stream, autoPick) => {
    const keys = streamSourceKeys(stream);
    const source = autoPick.sources.find(({ key, enabled }) => enabled && (key === 'other' || keys.includes(key)));
    return source ? source.key : null;
};

/**
 * The streams an automatic download may use, best first: the person's
 * Auto-Pick settings for this title decide on sources, qualities, their order
 * and the language, also while Auto-Pick itself is off. On top of that, none
 * that is, or may well be, another film or episode, and among equals (the same
 * source and quality) the surest one instead of the one with most seeders. A
 * torrent with few seeders goes after healthy ones of the next lower quality:
 * nobody is there to pick another when it doesn't get anywhere.
 * `want` is one of listWanted's, or a download; `settings` the engine's, for
 * the sizes and seeders.
 */
function allowedStreams(streams, want, settings, tried) {
    const { type, metaId } = want;
    const autoPick = getEffectiveAutoPickSettings(type, metaId);
    const usable = streams.filter((stream) => !isSwitchedOff(stream, autoPick));
    const debrid = streams.some((stream) => isDebrid(stream, autoPick)) || rankStreams(usable, autoPick).some((stream) => !isTorrent(stream));
    const allowed = rankStreams(debrid ? usable.filter((stream) => !isTorrent(stream)) : usable, autoPick, {
        tried,
        minSeeders: settings.autoMinSeeders,
        maxBytes: type === 'series' ? settings.autoMaxEpisodeBytes : settings.autoMaxMovieBytes,
    });
    const kindOf = (stream) => `${sourceOf(stream, autoPick)} ${detectQuality(stream)}`;
    // Best first, so this is their order of preference.
    const kinds = Array.from(new Set(allowed.map(kindOf)));
    const resolutionOf = (kind) => kind.replace('_hdr', '');
    const placeOf = (stream) => {
        const kind = kinds.indexOf(kindOf(stream));
        const seeders = isTorrent(stream) ? seedersOf(stream) : null;
        if (seeders === null || seeders >= HEALTHY_SEEDERS) return kind;
        const [source] = kinds[kind].split(' ');
        const next = kinds.findIndex((other, index) => index > kind && other.startsWith(`${source} `) && resolutionOf(other) !== resolutionOf(kinds[kind]));
        return (next === -1 ? kinds.length - 1 : next) + 0.5;
    };
    return allowed
        .map((stream) => ({
            stream,
            place: placeOf(stream),
            kind: kinds.indexOf(kindOf(stream)),
            uncached: Number(UNCACHED_NAME.test(stream.name || '')),
            doubts: doubtsAbout(stream, want, { englishOnly: autoPick.englishOnly }),
        }))
        .filter(({ doubts }) => doubts !== null && doubts <= MAX_DOUBTS)
        .sort((a, b) => a.place - b.place || a.kind - b.kind || a.uncached - b.uncached || a.doubts - b.doubts)
        .map(({ stream }) => stream);
}

const isFinished = (item) => typeof item.progress === 'number' && item.progress >= WATCHED_PERCENT;

/**
 * Every film and episode there should be, the most important first: for each
 * title from the top of the list, what the person is on and then what follows.
 *
 * @param {{ items: Array, settings: object, now?: number,
 *   history?: Map, fetchMeta: (type: string, id: string) => Promise<object|null> }} input -
 *   `items`: Continue Watching, top first; `settings`: the engine's; `history`:
 *   from readHistory
 * @returns {Promise<{ wanted: Array, unknown: Set<string>, leftOut: number }>}
 *   `unknown`: shows whose episodes couldn't be looked up; `leftOut`: how many
 *   titles they aren't really watching
 */
async function listWanted({ items, settings, fetchMeta, history = new Map(), now = Date.now() }) {
    const all = items.filter((item) => item && (item.type === 'movie' ? !isFinished(item) : item.type === 'series' && videoIdOf(item)));
    const titles = all.filter((item) => isWatching(item, history, now));
    const wanted = [];
    const unknown = new Set();
    for (let start = 0; start < titles.length; start += AT_ONCE) {
        const some = titles.slice(start, start + AT_ONCE);
        const metas = await Promise.all(some.map((item) => fetchMeta(item.type, item._id)));
        some.forEach((item, index) => {
            const meta = metas[index];
            const about = { type: item.type, metaId: item._id, name: (meta && meta.name) || item.name, year: yearOf(meta && meta.releaseInfo), runtime: minutesOf(meta && meta.runtime) };
            if (item.type === 'movie') {
                wanted.push({ ...about, videoId: item._id });
                return;
            }
            if (!meta) {
                unknown.add(item._id);
                return;
            }
            const ahead = hasSeenOne(item, history) ? settings.autoEpisodes : 0;
            const count = isFinished(item) ? Math.max(1, ahead) : ahead + 1;
            upNext(item, sortEpisodes(meta.videos), count)
                .filter((video) => !(Date.parse(video.released) > now))
                .forEach((video) => wanted.push({ ...about, videoId: video.id, title: video.title, season: video.season, episode: video.episode }));
        });
    }
    return { wanted, unknown, leftOut: all.length - titles.length };
}

module.exports = { listWanted, allowedStreams, readHistory, dismiss, readDismissed, RECENT_DAYS };

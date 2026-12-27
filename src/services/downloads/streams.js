// Finds streams for a download: asks the stream add-ons, and ranks what they
// answer the way Auto-Pick does.
//
// Add-on addresses can contain the person's debrid key (Torrentio's does), so
// they are used here and never handed to the engine; it only gets the add-on's
// name and the chosen stream.

const { getAutoPickCandidates, normalizeSettings } = require('../../common/autoPick');
const { sizeOf } = require('../skipSegments/neighbours');
const streamKey = require('../../../downloads/streamKey');

const TIMEOUT_MS = 20000;
// Below this it is a sample or an error clip.
const MIN_BYTES = 30 * 1024 * 1024;

const QUALITY_ORDER = {
    '720p': ['720p', '480p', 'other'],
    '1080p': ['1080p', '720p', '480p', 'other'],
};

// Whether an add-on answers `resource` for this title.
function serves(addon, resource, type, id) {
    const manifest = addon && addon.manifest;
    if (!manifest || typeof addon.transportUrl !== 'string' || !/^https?:\/\/.*\/manifest\.json/i.test(addon.transportUrl)) return false;
    return (manifest.resources || []).some((entry) => {
        const name = entry && typeof entry === 'object' ? entry.name : entry;
        if (name !== resource) return false;
        const own = entry && typeof entry === 'object' ? entry : {};
        const types = Array.isArray(own.types) ? own.types : manifest.types || [];
        const prefixes = Array.isArray(own.idPrefixes) ? own.idPrefixes : manifest.idPrefixes;
        return types.includes(type) && (!Array.isArray(prefixes) || prefixes.length === 0 || prefixes.some((prefix) => String(id).startsWith(prefix)));
    });
}

// null when the add-on didn't answer, as opposed to having nothing.
async function askAddon(addon, path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(`${addon.transportUrl.replace(/manifest\.json(\?.*)?$/, '')}${path}.json`, { signal: controller.signal });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// The torrent a stream plays from, null when it isn't one, and undefined when
// there is no stream to tell by.
function torrentOf(stream) {
    if (!stream) return undefined;
    if (typeof stream.infoHash === 'string') return stream.infoHash;
    const magnet = /^magnet:.*btih:([a-f0-9]{40})/i.exec(stream.url || '');
    return magnet ? magnet[1] : null;
}

function isDownloadable(stream) {
    if (!stream) return false;
    if (typeof stream.infoHash === 'string') return /^[a-f0-9]{40}$/i.test(stream.infoHash);
    if (typeof stream.url !== 'string') return false;
    if (stream.url.startsWith('magnet:')) return true;
    try {
        const { protocol, hostname, pathname } = new URL(stream.url);
        return /^https?:$/.test(protocol) && !/\.(?:m3u8?|mpd)$/i.test(pathname) && !/^(?:localhost|127\.|10\.|192\.168\.|\[)/i.test(hostname);
    } catch {
        return false;
    }
}

const isTorrent = (stream) => typeof stream.infoHash === 'string' || /^magnet:/.test(stream.url || '');

// Torrentio shows seeders as 👤 12.
function seedersOf(stream) {
    const match = /\u{1F464}\s*(\d+)/u.exec(stream.description || '');
    return match ? Number(match[1]) : null;
}

// What the engine gets: the stream itself, and who offered it by name.
function forEngine(stream) {
    const hints = stream.behaviorHints || {};
    return {
        stream: {
            name: stream.name,
            description: stream.description,
            url: stream.url,
            infoHash: stream.infoHash,
            fileIdx: stream.fileIdx,
            sources: stream.sources || stream.announce,
            behaviorHints: { filename: hints.filename, videoSize: hints.videoSize, bingeGroup: hints.bingeGroup, proxyHeaders: hints.proxyHeaders },
        },
        addon: stream.addon || { id: null, name: stream.addonName || null },
    };
}

/**
 * Every downloadable stream the add-ons have for one film or episode, or
 * every one `accepts` lets through.
 * @returns {Promise<{ streams: Array, asked: number, failed: number }>} `failed`:
 *   how many of the add-ons asked didn't answer
 */
async function fetchStreams(addons, type, videoId, { accepts = isDownloadable } = {}) {
    const asked = (addons || []).filter((addon) => serves(addon, 'stream', type, videoId));
    const answers = await Promise.all(asked.map((addon) => askAddon(addon, `stream/${encodeURIComponent(type)}/${encodeURIComponent(videoId)}`)));
    const streams = answers.flatMap((answer, index) => {
        const { manifest } = asked[index];
        return ((answer && Array.isArray(answer.streams) && answer.streams) || []).map((stream) => ({
            ...stream,
            // Auto-Pick reads these two; add-ons still send the older `title`.
            name: stream.name || manifest.name,
            description: stream.description || stream.title || '',
            addonName: manifest.name,
            addon: { id: manifest.id, name: manifest.name },
        }));
    }).filter(accepts);
    return { streams, asked: asked.length, failed: answers.filter((answer) => answer === null).length };
}

// Auto-Pick's settings with the qualities up to `quality`, best first. null
// keeps Auto-Pick's own order.
function upTo(settings, quality) {
    const order = QUALITY_ORDER[quality];
    if (!order) return settings;
    return { ...settings, qualities: order.map((key) => ({ key, enabled: true })).concat(['4k', '4k_hdr'].map((key) => ({ key, enabled: false }))) };
}

/**
 * Streams worth downloading, best first.
 *
 * @param {Array} streams - from fetchStreams
 * @param {object} settings - Auto-Pick's
 * @param {{ quality?: string, tried?: string[], minSeeders?: number,
 *   maxBytes?: number, anySource?: boolean }} [options] `minSeeders`: torrents
 *   only, a debrid service has the file whatever their number
 *   `anySource`: when Auto-Pick's sources offer nothing, look at the rest too
 */
function rankStreams(streams, settings, options = {}) {
    const tried = new Set(options.tried || []);
    const usable = (streams || []).filter((stream) => {
        if (tried.has(streamKey(stream))) return false;
        const size = sizeOf(stream);
        if (size !== null && (size < MIN_BYTES || size > (options.maxBytes || Infinity))) return false;
        return !(options.minSeeders && isTorrent(stream) && seedersOf(stream) !== null && seedersOf(stream) < options.minSeeders);
    });
    const wanted = upTo(settings, options.quality);
    const ranked = getAutoPickCandidates(usable, wanted);
    if (ranked.length > 0 || !options.anySource) return ranked;
    return getAutoPickCandidates(usable, { ...wanted, sources: normalizeSettings(settings).sources.map((source) => ({ ...source, enabled: true })) });
}

module.exports = { serves, askAddon, isDownloadable, torrentOf, isTorrent, seedersOf, forEngine, fetchStreams, rankStreams, streamKey, sizeOf };

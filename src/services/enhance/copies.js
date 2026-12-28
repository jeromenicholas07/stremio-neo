// The copies of a title that are likely to be played, for getting them ready
// ahead of time (queue.js).

const { getEffectiveAutoPickSettings } = require('../../common/autoPick');
const { fetchStreams, rankStreams } = require('../downloads/streams');
const { formatBytes } = require('../downloads/format');
const { isReadable, sizeOf } = require('../skipSegments/neighbours');

// Not "HDRip", which is an ordinary picture and often a poor one.
const HDR = /\bhdr(?:10\+?)?\b|\bdolby\s*vision\b|\bdv\b/i;
const isHdr = (stream) => HDR.test(`${stream.name || ''} ${stream.description || ''} ${(stream.behaviorHints || {}).filename || ''}`);

/**
 * @param {{ type: string, metaId: string, videoId: string }} title
 * @param {{ addons: object[], downloadOf?: (type: string, videoId: string) => object | null }} context
 * @returns {Promise<{ streams: object[], reason: string | null, all: object[] }>}
 *   `streams`: those that can be read without playing them, likeliest first:
 *   the downloaded one, then in Auto-Pick's order. `reason`, when there are
 *   none: 'no-answer' from the add-ons, 'none' found, 'hdr' only, or
 *   'not-ahead': torrents, and files the debrid service would first have to
 *   fetch. `all`: everything there is.
 */
async function findCopies({ type, metaId, videoId }, { addons, downloadOf = () => null }) {
    const download = downloadOf(type, videoId);
    // The film as it was downloaded, not what was made of it.
    const own = download && download.play ? [download.playOriginal || download.play] : [];
    const { streams, asked, failed } = await fetchStreams(addons, type, videoId, { accepts: (stream) => Boolean(stream) });
    const ranked = rankStreams(streams, getEffectiveAutoPickSettings(type, metaId), { anySource: true });
    const plain = (list) => list.filter((stream) => isReadable(stream) && !isHdr(stream));
    const wanted = plain(ranked);
    const found = own.concat(wanted.length > 0 ? wanted : plain(streams));
    const all = own.concat(streams);
    if (found.length > 0) return { streams: found, reason: null, all };
    if (streams.length === 0) return { streams: [], reason: asked > 0 && failed === asked ? 'no-answer' : 'none', all };
    return { streams: [], reason: streams.some((stream) => isReadable(stream)) ? 'hdr' : 'not-ahead', all };
}

// Whether a stream in the list is something this can be used on at all.
const canEnhance = (stream) => (typeof stream.infoHash === 'string' || /^(?:https?|magnet):/i.test(stream.url || '')) && !isHdr(stream);

/**
 * A copy in words: who has it, and which file it is.
 * @returns {{ name: string, detail: string }}
 */
function describeCopy(stream) {
    const tidy = (text) => String(text || '').replace(/\s+/g, ' ').trim();
    const size = sizeOf(stream);
    const file = (stream.behaviorHints || {}).filename || String(stream.description || stream.title || '').split('\n')[0];
    return { name: tidy(stream.name) || 'Copy', detail: [tidy(file), size !== null ? formatBytes(size) : null].filter(Boolean).join(' · ') };
}

module.exports = { findCopies, isHdr, canEnhance, describeCopy };

// The copies of a title that are likely to be played, for getting them ready
// ahead of time (queue.js).

const { getEffectiveAutoPickSettings } = require('../../common/autoPick');
const { fetchStreams, rankStreams } = require('../downloads/streams');
const { isReadable } = require('../skipSegments/neighbours');

// Not "HDRip", which is an ordinary picture and often a poor one.
const HDR = /\bhdr(?:10\+?)?\b|\bdolby\s*vision\b|\bdv\b/i;
const isHdr = (stream) => HDR.test(`${stream.name || ''} ${stream.description || ''} ${(stream.behaviorHints || {}).filename || ''}`);

/**
 * @param {{ type: string, metaId: string, videoId: string }} title
 * @param {{ addons: object[], downloadOf?: (type: string, videoId: string) => object | null }} context
 * @returns {Promise<{ streams: object[], reason: string | null }>} those that
 *   can be read without playing them, likeliest first: the downloaded one, then
 *   in Auto-Pick's order. `reason`, when there are none: 'no-answer' from the
 *   add-ons, 'none' found, 'hdr' only, or 'not-ahead': torrents, and files the
 *   debrid service would first have to fetch.
 */
async function findCopies({ type, metaId, videoId }, { addons, downloadOf = () => null }) {
    const download = downloadOf(type, videoId);
    const own = download && download.play ? [download.play] : [];
    const { streams, asked, failed } = await fetchStreams(addons, type, videoId, { accepts: (stream) => Boolean(stream) });
    const ranked = rankStreams(streams, getEffectiveAutoPickSettings(type, metaId), { anySource: true });
    const plain = (list) => list.filter((stream) => isReadable(stream) && !isHdr(stream));
    const wanted = plain(ranked);
    const found = own.concat(wanted.length > 0 ? wanted : plain(streams));
    if (found.length > 0) return { streams: found, reason: null };
    if (streams.length === 0) return { streams: [], reason: asked > 0 && failed === asked ? 'no-answer' : 'none' };
    return { streams: [], reason: streams.some((stream) => isReadable(stream)) ? 'hdr' : 'not-ahead' };
}

module.exports = { findCopies, isHdr };

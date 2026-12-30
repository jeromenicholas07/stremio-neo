// The copies of a film that AI Enhance can be used on, for the person to
// choose from.

const { MIN_BYTES, isDownloadable, rankStreams, streamKey, sizeOf } = require('../downloads/streams');
const { formatBytes } = require('../downloads/format');

// Not "HDRip", which is an ordinary picture and often a poor one.
const HDR = /\bhdr(?:10\+?)?\b|\bdolby\s*vision\b|\bdv\b/i;
const isHdr = (stream) => HDR.test(`${stream.name || ''} ${stream.description || ''} ${(stream.behaviorHints || {}).filename || ''}`);

/**
 * @param {Array} streams - as the add-ons give them
 * @param {object} settings - Auto-Pick's
 * @returns {Array} each file once, in Auto-Pick's order, then what it would never pick
 */
function copiesOf(streams, settings) {
    const usable = streams.filter((stream) => isDownloadable(stream) && !isHdr(stream) && !(sizeOf(stream) < MIN_BYTES && sizeOf(stream) !== null));
    const ranked = rankStreams(usable, settings, { anySource: true });
    const seen = new Set();
    return ranked.concat(usable.filter((stream) => !ranked.includes(stream))).filter((stream) => {
        const key = streamKey(stream);
        return !seen.has(key) && Boolean(seen.add(key));
    });
}

const tidy = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** A copy in words: which file it is, how big, and who has it. */
function describeCopy(stream) {
    const size = sizeOf(stream);
    const from = tidy(stream.name) || tidy(stream.addonName);
    const file = tidy((stream.behaviorHints || {}).filename || String(stream.description || stream.title || '').split('\n')[0]);
    return { file: file || from || 'Copy', size, from: [from, size !== null ? formatBytes(size) : null].filter(Boolean).join(', ') };
}

module.exports = { copiesOf, describeCopy, keyOf: streamKey, isHdr };

// The copies of a film that AI Enhance can be used on, for the person to
// choose from.

const { MIN_BYTES, isDownloadable, rankStreams, streamKey, sizeOf } = require('../downloads/streams');
const { formatBytes } = require('../downloads/format');
const { fromCinema } = require('../downloads/rightFile');
const { detectQuality } = require('../../common/autoPick');
const { UPSCALE } = require('./text');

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

// ─── What suits it ───────────────────────────────────────────────────────

// Two things can be done with a film: a poor copy is redrawn, a clean one made
// larger. Which it is to be is a guess until the person says so.
const REDRAW = 'redraw';
const LARGER = 'larger';

const textOf = (stream) => [stream.name, stream.description || stream.title, (stream.behaviorHints || {}).filename].filter(Boolean).join('\n');
// ".ts" at the end is a kind of file, ".TS" a recording from a cinema.
const isCam = (stream, title) => fromCinema(textOf(stream).replace(/\.(?:m2)?ts$/gm, ''), title);
const is4k = (stream) => detectQuality(stream).startsWith('4k');

/** What suits a film that isn't here yet. Where most copies are from a cinema there is hardly a clean one, whatever the others are called. */
function taskOf(copies, title) {
    if (copies.length === 0) return REDRAW;
    const cams = copies.filter((stream) => isCam(stream, title));
    return cams.includes(copies[0]) || cams.length * 2 > copies.length ? REDRAW : LARGER;
}

/** What suits one that is here. */
function taskOfFile(file, levels, title) {
    if (levels.length > 0) return levels.some(({ level }) => level === UPSCALE) ? LARGER : REDRAW;
    return isCam({ behaviorHints: { filename: file } }, title) ? REDRAW : LARGER;
}

/** The copies to do it with. To be made larger a copy must not be 4K already, and what was filmed in a cinema comes last. */
function copiesFor(task, copies, title) {
    if (task !== LARGER) return copies;
    const small = copies.filter((stream) => !is4k(stream));
    const cams = small.filter((stream) => isCam(stream, title));
    return small.filter((stream) => !cams.includes(stream)).concat(cams);
}

module.exports = { copiesOf, describeCopy, keyOf: streamKey, isHdr, is4k, taskOf, taskOfFile, copiesFor, REDRAW, LARGER };

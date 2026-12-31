// The versions of a film on this PC, while one of them plays: the player gets
// them all as pictures of one film. So it can go from one to the other at once,
// at the same place, and the sound goes on.
//
// mpv puts them together (its "EDL"). Of the others it takes only the picture,
// and opens them no sooner than they are asked for.

const { levelsOf, levelName, isPlayable } = require('./text');
const { levelIn } = require('./making');

// A few kinds of file don't begin at zero: such a picture would be off by that.
const FROM_ZERO = /\.(mkv|mp4|m4v|mov|webm|avi)$/i;

/**
 * @param {object | null} item - the download that plays
 * @param {object | null} stream - what of it plays
 * @returns {Array<{ id: string, name: string, url: string }>} the one that plays
 *   first, then the film as downloaded and its finished levels; empty when there
 *   is nothing to compare, or no enhanced one plays
 */
function versionsOf(item, stream) {
    if (!item || !stream || typeof stream.url !== 'string') return [];
    const original = item.playOriginal || item.play;
    const all = [
        ...(original ? [{ id: 'original', name: 'Original', url: original.url }] : []),
        ...levelsOf(item).filter(isPlayable).map(({ level, play }) => ({ id: level, name: levelName(level), url: play.url })),
    ];
    const making = levelIn(stream);
    const own = making !== null ? { id: making, name: levelName(making), url: stream.url } : all.find(({ url }) => url === stream.url);
    if (!own || own.id === 'original') return [];
    const others = all.filter(({ id, url }) => id !== own.id && FROM_ZERO.test(decodeURIComponent(url)));
    return others.length > 0 ? [own, ...others] : [];
}

const quoted = (url) => `%${new TextEncoder().encode(url).length}%${url}`;

/** What mpv is asked to play for them. The first one's picture is number 1, and so on. */
const addressOf = ([own, ...others]) => ['edl://!no_chapters;!no_clip', quoted(own.url)]
    // The codec is only there to be told before the file is opened.
    .concat(others.flatMap(({ url }) => ['!new_stream;!no_chapters;!no_clip;!delay_open,media_type=video,codec=h264', quoted(url)])).join(';');

/** In the order they are offered in: the film as downloaded, from quick to ultra, then in 4K. */
const inOrder = (versions) => ['original', 'quick', 'standard', 'best', 'ultra', 'uhd'].flatMap((id) => versions.filter((version) => version.id === id));

const fullName = ({ id, name }) => (id === 'original' ? name : `Enhanced, ${name}`);

module.exports = { versionsOf, addressOf, inOrder, fullName };

// Which episode a show in Continue Watching is up to, and the ones after it.
// Shared by Skip Intro's background preparation and automatic downloads.

// Watched this far (core gives progress in percent), the show is up to the
// next episode.
const WATCHED_PERCENT = 90;

// The episode a Continue Watching item opens: its streams deep link ends in it.
function videoIdOf(item) {
    const link = item && item.deepLinks && (item.deepLinks.metaDetailsStreams || item.deepLinks.player);
    if (typeof link !== 'string') return null;
    const match = link.match(/#\/detail\/series\/[^/]+\/([^/?]+)/);
    return match ? decodeURIComponent(match[1]) : null;
}

// An add-on's episodes in viewing order. Cinemeta calls the number `episode`
// for some shows and `number` for others.
function sortEpisodes(videos) {
    return (Array.isArray(videos) ? videos : [])
        .map((video) => ({
            id: video.id,
            season: video.season,
            episode: video.episode !== undefined ? video.episode : video.number,
            title: video.title || video.name || null,
            released: video.released || null,
        }))
        .filter((video) => typeof video.season === 'number' && typeof video.episode === 'number')
        .sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/**
 * The episode to watch next for a Continue Watching item, and those after it.
 *
 * @param {object} item - a Continue Watching item
 * @param {Array} episodes - from sortEpisodes
 * @param {number} count
 */
function upNext(item, episodes, count) {
    const index = episodes.findIndex((video) => video.id === videoIdOf(item));
    if (index < 0) return [];
    const start = typeof item.progress === 'number' && item.progress >= WATCHED_PERCENT ? index + 1 : index;
    return episodes.slice(start, start + count);
}

module.exports = { WATCHED_PERCENT, videoIdOf, sortEpisodes, upNext };

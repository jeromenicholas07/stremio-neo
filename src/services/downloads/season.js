// Plans a whole season: which stream to use for each episode, preferring one
// release throughout, and what it comes to.

const { describeStream } = require('../../common/autoPick');
const { fetchStreams, rankStreams, sizeOf } = require('./streams');

const AT_ONCE = 3;

/** Asks the add-ons about each episode, a few at a time. */
async function findSeason({ addons, type, videos, onProgress, isCancelled }) {
    const found = new Array(videos.length);
    let next = 0;
    let done = 0;
    const work = async () => {
        while (next < videos.length && !(isCancelled && isCancelled())) {
            const index = next++;
            found[index] = { video: videos[index], ...(await fetchStreams(addons, type, videos[index].id)) };
            done++;
            if (onProgress) onProgress(done, videos.length);
        }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    return found.filter(Boolean);
}

// What makes two episodes' files the same release: the same torrent (a season
// pack), or what add-ons mark as belonging together.
function releasesOf(stream) {
    const keys = [];
    if (typeof stream.infoHash === 'string') keys.push(`1:${stream.infoHash.toLowerCase()}`);
    const group = stream.behaviorHints && stream.behaviorHints.bingeGroup;
    if (group) keys.push(`2:${group}`);
    return keys;
}

/**
 * @param {Array} found - from findSeason
 * @param {object} settings - Auto-Pick's
 * @param {{ quality?: string }} options
 * @returns {{ episodes: Array<{ video, stream, bytes }>, missing: Array, bytes: number, unknownSizes: number }}
 */
function planSeason(found, settings, { quality } = {}) {
    // Only streams as good as the episode's best count for the shared release:
    // the same one throughout is nice to have, a worse picture isn't.
    const entries = found.map(({ video, streams, failed }) => {
        const ranked = rankStreams(streams, settings, { quality, anySource: true });
        const kind = (stream) => {
            const { qualityKey, sourceKey } = describeStream(stream, settings);
            return `${qualityKey}|${sourceKey}`;
        };
        return { video, failed, equal: ranked.filter((stream) => kind(stream) === kind(ranked[0])) };
    });

    const releases = new Map();
    entries.forEach(({ equal }) => {
        const seen = new Set();
        equal.forEach((stream, rank) => releasesOf(stream).forEach((key) => {
            if (seen.has(key)) return;
            seen.add(key);
            const entry = releases.get(key) || { episodes: 0, rank: 0 };
            releases.set(key, { episodes: entry.episodes + 1, rank: entry.rank + rank });
        }));
    });
    // Most episodes first; then a season pack; then the better placed one.
    const order = Array.from(releases.entries())
        .filter(([, { episodes }]) => episodes > 1)
        .sort(([a, x], [b, y]) => y.episodes - x.episodes || Number(a[0]) - Number(b[0]) || x.rank - y.rank)
        .map(([key]) => key);

    const plan = { episodes: [], missing: [], bytes: 0, unknownSizes: 0 };
    entries.forEach(({ video, failed, equal }) => {
        if (equal.length === 0) {
            plan.missing.push({ video, failed: failed > 0 });
            return;
        }
        const shared = order.map((key) => equal.find((stream) => releasesOf(stream).includes(key))).find(Boolean);
        const stream = shared || equal[0];
        const bytes = sizeOf(stream);
        plan.episodes.push({ video, stream, bytes });
        plan.bytes += bytes || 0;
        if (bytes === null) plan.unknownSizes++;
    });
    return plan;
}

module.exports = { findSeason, planSeason };

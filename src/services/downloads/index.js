const { client } = require('./client');
const hooks = require('./useDownloads');
const { playerLink, isDownloadedCopy, failureKey, neighboursUrl } = require('./play');
const { dismiss } = require('./auto');
const { isDownloadable, torrentOf, forEngine, sizeOf, fetchStreams, rankStreams, streamKey } = require('./streams');
const { findSeason, planSeason } = require('./season');
const format = require('./format');

module.exports = {
    downloads: client,
    ...hooks,
    ...format,
    playerLink,
    isDownloadedCopy,
    failureKey,
    neighboursUrl,
    isDownloadable,
    torrentOf,
    forEngine,
    sizeOf,
    fetchStreams,
    rankStreams,
    streamKey,
    findSeason,
    planSeason,
    /** Delete a download; an automatic one stays away afterwards. */
    async removeDownload(item) {
        await client.remove(item.id);
        if (item.auto) dismiss(item.videoId);
    },
};

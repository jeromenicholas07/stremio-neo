// Opens a finished download in the player.

const encodeStreamForCore = require('../../common/encodeStreamForCore');

// The details saved with the downloads, which Stremio's core reads like an
// add-on. A player link made here carries this address, and that is how a
// player knows it has a downloaded copy.
const OFFLINE_ADDON = /^http:\/\/127\.0\.0\.1:12472\/offline\//;

/**
 * The player link of a finished download. The show and episode are in it, so
 * watch progress is kept as for any stream. Its details come from the disk,
 * where they are saved, so it opens with no internet.
 */
async function playerLink(item, offlineUrl) {
    const encoded = await encodeStreamForCore(item.play);
    const parts = [encoded, offlineUrl, offlineUrl, item.type, item.metaId, item.videoId];
    return `#/player/${parts.map(encodeURIComponent).join('/')}`;
}

/** Whether a player address (its route's parameters) is a downloaded copy. */
const isDownloadedCopy = (urlParams) => OFFLINE_ADDON.test((urlParams && urlParams.streamTransportUrl) || '');

// How a downloaded copy that failed is remembered, next to the streams
// Auto-Pick skips.
const failureKey = (item) => `download|${item.id}`;

/**
 * Where Skip Intro looks for the other episodes of a downloaded one: among the
 * downloads when the season has more of them, otherwise at the add-on it came
 * from, if that is still installed.
 */
function neighboursUrl(item, state, addons) {
    const others = state.items.some((other) => other.play !== null && other.id !== item.id
        && other.type === item.type && other.metaId === item.metaId && other.season === item.season);
    if (others) return state.offlineUrl;
    const addon = (addons || []).find(({ manifest }) => manifest && manifest.id === item.addon.id);
    return addon ? addon.transportUrl : state.offlineUrl;
}

module.exports = { playerLink, isDownloadedCopy, failureKey, neighboursUrl };

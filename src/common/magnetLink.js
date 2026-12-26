// Copyright (C) 2017-2026 Smart code 203358507

// The magnet link of the torrent a stream comes from.
//
// The engine has one too (deepLinks.externalPlayer.magnet), but only for plain
// torrents, and with the trackers as add-ons write them ('tracker:udp://…'),
// which torrent apps can't read.

const INFO_HASH = /^[a-f0-9]{40}$/i;

// Torrentio's debrid links: /resolve/<service>/<key>/<torrent>/… Only this
// shape, because the key of some services looks just like a torrent's hash.
const DEBRID_PATH = /^\/resolve\/[^/]+\/[^/]+\/([a-f0-9]{40})\//i;

// For torrents that come without any, as debrid links do: with a tracker, a
// torrent app finds peers sooner.
const PUBLIC_TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://exodus.desync.com:6969/announce',
];

const infoHashOf = ({ infoHash, url }) => {
    if (typeof infoHash === 'string') return INFO_HASH.test(infoHash) ? infoHash : null;
    try {
        const match = DEBRID_PATH.exec(new URL(url).pathname);
        return match !== null ? match[1] : null;
    } catch {
        return null;
    }
};

const trackersOf = ({ announce, sources }) => {
    const trackers = (announce || sources || [])
        .map((source) => source.replace(/^tracker:/, ''))
        .filter((source) => /^(?:udp|https?|wss?):\/\//i.test(source));
    return trackers.length > 0 ? trackers : PUBLIC_TRACKERS;
};

// Only what the torrent app shows until it has the torrent's own name.
const nameOf = ({ behaviorHints, description }) =>
    (behaviorHints && behaviorHints.filename) || (description || '').split('\n')[0].trim();

/**
 * @param {object} [stream] - as the engine gives it to the player
 * @returns {string|null} null when the stream isn't from a torrent, or doesn't
 *   say which. Never contains the debrid key.
 */
const magnetLink = (stream) => {
    if (!stream) return null;
    if (typeof stream.url === 'string' && stream.url.startsWith('magnet:')) return stream.url;
    const infoHash = infoHashOf(stream);
    if (infoHash === null) return null;
    const name = nameOf(stream);
    return [
        `magnet:?xt=urn:btih:${infoHash.toLowerCase()}`,
        ...(name ? [`dn=${encodeURIComponent(name)}`] : []),
        ...trackersOf(stream).map((tracker) => `tr=${encodeURIComponent(tracker)}`),
    ].join('&');
};

module.exports = magnetLink;

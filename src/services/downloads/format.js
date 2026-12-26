// Sizes, times and reasons in words.

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes >= 100 * GB) return `${Math.round(bytes / GB)} GB`;
    if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace(/\.0$/, '')} GB`;
    return `${Math.round(bytes / MB)} MB`;
}

function formatTimeLeft(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 60) return 'less than a minute left';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min left`;
    const hours = Math.floor(minutes / 60);
    return `${hours} h ${minutes % 60} min left`;
}

const pad = (number) => String(number).padStart(2, '0');

function episodeLabel(item) {
    return Number.isInteger(item.season) && Number.isInteger(item.episode) ? `S${pad(item.season)}E${pad(item.episode)}` : '';
}

// "2008-2013" → "2008"
function yearOf(releaseInfo) {
    const year = /\d{4}/.exec(releaseInfo || '');
    return year ? year[0] : null;
}

function percentOf(item) {
    return item.size > 0 ? Math.min(100, Math.floor(item.received / item.size * 100)) : 0;
}

const REASONS = {
    expired: 'The link expired',
    removed: 'The file was removed from the debrid service',
    'not-video': 'The link isn’t a video file',
    'no-size': 'The source doesn’t say how big the file is',
    'bad-address': 'The link doesn’t work',
    'not-public': 'The link isn’t a public address',
    redirects: 'The link doesn’t work',
    'no-file': 'The torrent has no video for this title',
    'too-big': 'The file is bigger than allowed for automatic downloads',
    stalled: 'No data for 30 minutes',
    'no-stream': 'No other stream found',
    disk: 'The file couldn’t be saved',
    'drive-missing': 'The drive isn’t connected',
    'server-changed': 'This version of Stremio can’t hand over torrents',
    // Answers to a request
    'bad-stream': 'This stream can’t be downloaded',
    playlist: 'Live and playlist streams can’t be downloaded',
    playing: 'It is playing now',
    'in-use': 'Another program is using the file',
    'bad-folder': 'Neo can’t save files in that folder',
    'too-many': 'The list of downloads is full',
    'no-launcher': 'Neo’s launcher isn’t answering',
    starting: 'Downloads are still starting',
};

const reasonText = (code) => REASONS[code] || 'Something went wrong';

// One line on what a download is doing.
function statusText(item) {
    switch (item.status) {
        case 'done':
            if (item.missing === 'drive') return 'The drive it’s on isn’t connected';
            if (item.missing) return 'The file was moved or deleted';
            return item.offline ? 'Ready offline' : 'Downloaded';
        case 'downloading':
            if (item.speed > 0) return `${formatBytes(item.speed)}/s · ${formatTimeLeft((item.size - item.received) / item.speed)}`;
            return item.kind === 'torrent' ? 'Looking for peers' : 'Connecting';
        case 'waiting':
            if (item.reason === 'limit') return `Waiting for space: ${formatBytes(item.missingBytes)} over your limit`;
            if (item.reason === 'floor') return 'Waiting: the drive is nearly full';
            if (item.reason === 'preparing') return 'The debrid service is preparing the file';
            return 'Waiting';
        case 'queued':
            if (item.reason === 'offline') return 'Waiting for the internet';
            if (item.reason === 'streaming') return 'Waiting while you stream';
            if (item.reason === 'drive-missing' || item.reason === 'disk' || item.reason === 'server-changed') return `${reasonText(item.reason)}, trying again`;
            return item.reason ? 'Connection lost, trying again' : 'In the queue';
        case 'needs-stream': return item.reason === 'expired' ? 'Getting a fresh link' : 'Looking for another stream';
        case 'paused': return 'Paused';
        case 'error': return reasonText(item.reason);
        default: return '';
    }
}

/**
 * How far the automatic downloads are, in one line.
 * @param {{ videoIds: string[], wanted: number, noStream: number, leftOut: number }|null} status - from useAutoStatus
 * @param {Array} items - every download
 */
function autoStatusText(status, items) {
    if (status === null) return 'Starts about a minute after Neo opens, with whatever is in Continue Watching.';
    const wanted = new Set(status.videoIds);
    const here = items.filter((item) => wanted.has(item.videoId));
    const ready = here.filter((item) => item.status === 'done' && !item.missing).length;
    const full = here.find((item) => item.status === 'waiting' && (item.reason === 'limit' || item.reason === 'floor'));
    const coming = here.filter((item) => ['downloading', 'queued', 'needs-stream'].includes(item.status) || (item.status === 'waiting' && item.reason === 'preparing'));
    const held = coming.some((item) => item.reason === 'streaming');
    const next = coming.find((item) => item.status === 'downloading') || coming[0];
    return [
        `${ready} of ${status.wanted} ready`,
        next ? `${held ? 'waiting while you stream' : 'now'}: ${[next.name, episodeLabel(next)].filter(Boolean).join(' ')}` : null,
        full ? (full.reason === 'limit' ? 'the space for downloads is used up' : 'the drive is nearly full') : null,
        status.noStream > 0 ? `${status.noStream} without a stream that fits` : null,
    ].filter(Boolean).join(' · ');
}

module.exports = { autoStatusText, GB, MB, formatBytes, formatTimeLeft, episodeLabel, yearOf, percentOf, reasonText, statusText };

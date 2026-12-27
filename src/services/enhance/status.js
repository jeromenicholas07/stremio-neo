// The queue's entries in words, for the Downloads page and the button.

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// How much of the copy being read has been looked at, 0 to 100.
const percentOf = (item) => (item.status === 'reading' && item.total > 0 ? Math.round(item.done / item.total * 100) : 0);

const LATER = {
    hdr: 'Only HDR copies so far. HDR is left as it is.',
    none: 'No copies found yet. Open the title again later to look for new ones.',
    'not-ahead': 'These copies can’t be read ahead of time. It adjusts in the first minutes of playing.',
};

/**
 * One line on where a title is.
 * @param {object} item - of the queue
 * @param {boolean} held - something is playing
 */
function statusText(item, held) {
    switch (item.status) {
        case 'waiting':
            if (held) return 'Waiting until you stop watching';
            if (item.reason === 'no-answer') return 'Your add-ons aren’t answering. Trying again in a few minutes.';
            if (item.reason) return 'The copies couldn’t be read. Trying again in a few minutes.';
            return 'In the queue';
        case 'finding':
            return 'Looking for copies';
        case 'reading': {
            const scenes = item.total > 0 ? `${item.done} of ${item.total} scenes checked` : 'opening it';
            const copy = item.copies > 1 ? `Copy ${item.copy} of ${item.copies}` : 'The copy';
            return `${item.ready > 0 ? 'Ready to play. ' : ''}${copy}: ${scenes}`;
        }
        case 'ready':
            return `Ready. ${plural(item.ready, 'copy').replace('copys', 'copies')} prepared, enhanced from the first second.`;
        case 'later':
            return LATER[item.reason] || LATER['not-ahead'];
        default:
            return 'The copies couldn’t be read ahead of time. It adjusts in the first minutes of playing.';
    }
}

/** The button's few letters, for a title 4K Enhance is on for. */
function shortStatus(item) {
    if (!item) return 'ON';
    if (item.status === 'ready' || (item.status === 'reading' && item.ready > 0)) return 'READY';
    if (item.status === 'reading') return `PREPARING ${percentOf(item)}%`;
    if (item.status === 'finding') return 'PREPARING';
    return item.status === 'waiting' ? 'QUEUED' : 'ON';
}

module.exports = { statusText, shortStatus, percentOf };

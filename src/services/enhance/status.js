// The queue's entries in words, for the pages that show them.

/** The copy that Play starts: the first that is ready, or the first there is. */
function currentCopy(item) {
    const list = (item && item.list) || [];
    return list.find(({ ready }) => ready) || list[0] || null;
}

const isReady = (item) => Boolean(item) && item.status !== 'later' && ((item.list || []).some(({ ready }) => ready) || item.status === 'ready');

// How much of the copy being read has been looked at, 0 to 100.
const percentOf = (item) => (item && item.status === 'reading' && item.total > 0 ? Math.round(item.done / item.total * 100) : 0);

/** How one copy is doing: null when it is not among the title's. */
function copyState(item, key) {
    const list = (item && item.list) || [];
    const index = list.findIndex((copy) => copy.key === key);
    if (index < 0) return null;
    const reading = item.status === 'reading' && item.copy === index + 1;
    return { current: currentCopy(item).key === key, ready: Boolean(list[index].ready), percent: reading ? percentOf(item) : null };
}

const LATER = {
    hdr: 'Only HDR copies so far, and HDR is left as it is.',
    none: 'No copies found yet.',
    gone: 'The copy you picked isn’t offered any more. Pick another one.',
    'not-ahead': 'Can’t be prepared before it plays. Press Play: it adjusts in the first minutes.',
};

/**
 * One line on where a title is.
 * @param {object | null} item - of the queue
 * @param {boolean} held - something is playing
 */
function statusText(item, held) {
    if (!item) return 'Looking for copies';
    switch (item.status) {
        case 'waiting':
            if (isReady(item)) return 'Ready to play';
            if (held) return 'Waiting until you stop watching';
            if (item.reason === 'no-answer') return 'Your add-ons aren’t answering. Trying again in a few minutes.';
            if (item.reason) return 'Couldn’t be read. Trying again in a few minutes.';
            return 'In the queue';
        case 'finding':
            return isReady(item) ? 'Ready to play' : 'Looking for copies';
        case 'reading':
            if (isReady(item)) return `Ready to play. Preparing another copy too, in case you want it (${percentOf(item)}%).`;
            return item.total > 0 ? `Preparing: ${item.done} of ${item.total} scenes checked` : 'Preparing: opening the file';
        case 'ready':
            return 'Ready to play';
        case 'later':
            return LATER[item.reason] || LATER['not-ahead'];
        default:
            return 'Couldn’t be read ahead of time. If it plays, it adjusts in the first minutes.';
    }
}

/** The same in a word or two, for a title 4K Enhance is on for. */
function shortStatus(item) {
    if (isReady(item)) return 'READY';
    if (item && item.status === 'reading') return `${percentOf(item)}%`;
    return item && (item.status === 'later' || item.status === 'failed') ? '' : 'PREPARING';
}

module.exports = { statusText, shortStatus, percentOf, currentCopy, copyState, isReady };

// Keeps a filter chain on the Shell's player, but only while a video runs:
// a graphics card that cannot do it (no Vulkan) then goes on with the plain
// picture, while a file that loads with the filters in place shows nothing
// at all. The Shell empties `vf` itself whenever it works out how to show a
// video (its height becomes known, the window moves to another screen), so
// an emptied one is put back.

// More often than this in a row and the player is refusing it, not the Shell
// clearing it: the video goes on plain.
const MOST_RETRIES = 5;
const RETRIES_WITHIN_MS = 10000;

// HDR pictures have colors of their own; the corrections are for plain ones.
const isHdr = (videoParams) => ['pq', 'hlg'].includes(videoParams.gamma);

// The player outlives the page: one reloaded during a film cannot tell what
// that film left on the player, so the first file here clears it.
let leftovers = true;

/**
 * Made before the video is loaded.
 *
 * @param {{ send: Function, on: Function, off: Function }} transport - the Shell's
 * @param {(listener: () => void) => () => void} onBeforeFile - calls back just
 *   before the player is given another file; returns how to stop that
 */
function createEnhancer(transport, onBeforeFile) {
    let wanted = '';
    let running = false;
    let given = leftovers; // the player may have filters of ours
    leftovers = false;
    let observing = false;
    let retries = [];

    const apply = () => {
        if (!observing) {
            observing = true;
            transport.send('mpv-observe-prop', 'vf');
        }
        given = true;
        transport.send('mpv-set-prop', ['vf', wanted]);
    };
    const clear = () => {
        if (!given) return;
        given = false;
        transport.send('mpv-set-prop', ['vf', '']);
    };
    const onChange = (args) => {
        if (!args) return;
        // What the picture is: the first of it has been decoded. Its size alone
        // comes earlier, before it is known to be HDR or not.
        if (args.name === 'video-params' && args.data && args.data.gamma && !running && !isHdr(args.data)) {
            running = true;
            retries = [];
            if (wanted !== '') apply();
            return;
        }
        if (args.name !== 'vf' || args.data !== '' || wanted === '' || !running) return;
        const now = Date.now();
        retries = retries.filter((at) => now - at < RETRIES_WITHIN_MS);
        if (retries.length >= MOST_RETRIES) return;
        retries.push(now);
        apply();
    };
    transport.on('mpv-prop-change', onChange);
    const stopWatchingFiles = onBeforeFile(() => {
        running = false;
        clear();
    });

    return {
        set(filter) {
            if (filter === wanted) return;
            wanted = filter;
            retries = [];
            if (wanted === '') clear();
            else if (running) apply();
        },
        // `vf` outlives the file: the next video must not get this one's.
        dispose() {
            transport.off('mpv-prop-change', onChange);
            stopWatchingFiles();
            wanted = '';
            clear();
        },
    };
}

module.exports = createEnhancer;
module.exports.isHdr = isHdr;

// Keeps a filter chain on the Shell's player. The Shell empties `vf` itself
// whenever it works out how to show a video (its height becomes known, the
// window moves to another screen), so an emptied one is put back.

// More often than this in a row and the player is refusing it, not the Shell
// clearing it: the video goes on plain.
const MOST_RETRIES = 5;
const RETRIES_WITHIN_MS = 10000;

/**
 * @param {{ send: Function, on: Function, off: Function }} transport - the Shell's
 */
function createEnhancer(transport) {
    let wanted = '';
    let observing = false;
    let retries = [];

    const apply = () => transport.send('mpv-set-prop', ['vf', wanted]);
    const onChange = (args) => {
        if (!args || args.name !== 'vf' || args.data !== '' || wanted === '') return;
        const now = Date.now();
        retries = retries.filter((at) => now - at < RETRIES_WITHIN_MS);
        if (retries.length >= MOST_RETRIES) return;
        retries.push(now);
        apply();
    };

    return {
        set(filter) {
            if (filter === wanted) return;
            if (!observing) {
                observing = true;
                transport.on('mpv-prop-change', onChange);
                transport.send('mpv-observe-prop', 'vf');
            }
            wanted = filter;
            retries = [];
            apply();
        },
        // `vf` outlives the file: the next video must not get this one's.
        dispose() {
            if (!observing) return;
            transport.off('mpv-prop-change', onChange);
            observing = false;
            if (wanted !== '') {
                wanted = '';
                apply();
            }
        },
    };
}

module.exports = createEnhancer;

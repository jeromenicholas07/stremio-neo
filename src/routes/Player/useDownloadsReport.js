// Tells the download engine what is playing: it never deletes the file being
// watched, holds automatic downloads back while something streams, and knows
// which downloads were watched.

const React = require('react');
const { downloads, useDownloadsReady, isDownloadedCopy } = require('stremio/services/downloads');

const EVERY_MS = 30000;
const WATCHED_SHARE = 0.9;

const useDownloadsReport = ({ urlParams, time, duration, paused }) => {
    const ready = useDownloadsReady();
    const { type, videoId } = urlParams;
    const local = isDownloadedCopy(urlParams);
    const playing = typeof time === 'number' && time > 0;

    React.useEffect(() => {
        if (!ready || !playing) return undefined;
        const report = () => {
            const item = local ? downloads.find(type, videoId) : null;
            downloads.setPlaying({ id: item !== null ? item.id : null, streaming: !local && !paused }).catch(() => { /* it expires by itself */ });
        };
        report();
        const timer = setInterval(report, EVERY_MS);
        return () => clearInterval(timer);
    }, [ready, playing, local, paused, type, videoId]);

    // Closing the player frees the file at once.
    React.useEffect(() => () => {
        if (downloads.get().phase === 'ready') downloads.setPlaying({ id: null, streaming: false }).catch(() => { /* it expires by itself */ });
    }, []);

    // However it was watched, from the disk or as a stream.
    const watched = playing && typeof duration === 'number' && duration > 0 && time / duration >= WATCHED_SHARE;
    React.useEffect(() => {
        const item = ready && watched ? downloads.find(type, videoId) : null;
        if (item !== null && !item.watchedAt) downloads.act(item.id, 'watched', { watched: true }).catch(() => { /* asked again next time */ });
    }, [ready, watched, type, videoId]);
};

module.exports = useDownloadsReport;

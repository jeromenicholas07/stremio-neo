// Tells the download engine what is playing: it never deletes the file being
// watched, holds downloads back while something streams, and knows which
// downloads were watched.

const React = require('react');
const { downloads, useDownloadsReady, isDownloadedCopy, torrentOf } = require('stremio/services/downloads');

const EVERY_MS = 30000;
// Paused, or stuck, for this long: downloads may use the connection again.
const IDLE_MS = 5 * 60 * 1000;
// ... and for this long: a remaster may go on, though the player is still open.
const STILL_MS = 2 * 60 * 1000;
const WATCHED_SHARE = 0.9;

const useDownloadsReport = ({ urlParams, stream, time, duration, paused }) => {
    const ready = useDownloadsReady();
    const { type, videoId } = urlParams;
    const local = isDownloadedCopy(urlParams);
    const playing = typeof time === 'number' && time > 0;
    const infoHash = torrentOf(stream);
    const movedAt = React.useRef(0);

    React.useEffect(() => { movedAt.current = Date.now(); }, [time, paused, urlParams.stream]);

    // From the moment the player opens: loading needs the connection most.
    React.useEffect(() => {
        if (!ready) return undefined;
        const report = () => {
            const item = local ? downloads.find(type, videoId) : null;
            const idle = Date.now() - movedAt.current;
            const streaming = !local && idle < IDLE_MS;
            downloads.setPlaying({ id: item !== null ? item.id : null, streaming, infoHash, still: idle >= STILL_MS }).catch(() => { /* it expires by itself */ });
        };
        report();
        const timer = setInterval(report, EVERY_MS);
        return () => clearInterval(timer);
    }, [ready, local, paused, type, videoId, urlParams.stream, infoHash]);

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

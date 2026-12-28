// "AI Enhance" for the video being played: the player's filter chain, fitted
// to the copy. Usually that was got ready ahead of time (services/enhance/queue);
// otherwise it is done once the film has played a little.

const React = require('react');
const { onBeforeFile } = require('stremio/services/Shell/playerShellTransport');
const createEnhancer = require('stremio/services/enhance/enhancer');
const { buildFilter } = require('stremio/services/enhance/shader');
const { enhanceQueue } = require('stremio/services/enhance');
const { studyCopy } = require('stremio/services/enhance/sampler');
const { isRemasteredStream } = require('stremio/services/remaster/text');
const { CHANGE_EVENT, STUDY_EVENT, isEnhanced, setEnhanced, studyKeyOf, loadStudy, saveStudy } = require('stremio/services/enhance/settings');

// Played this long before the film is sampled: the start needs the connection.
const SETTLE_SECONDS = 8;

/**
 * @param {{ title: object | null }} options - `title`: what is playing, as the
 *   queue wants it (services/enhance/queue), with `metaId` as soon as it is known
 */
const useEnhance = ({ shell, windows, title, stream, streamingServerUrl, time, duration, onReady }) => {
    const titleId = title !== null ? title.metaId : null;
    // A remastered copy has all of it done already, and better.
    const supported = Boolean(shell && shell.active && windows) && !isRemasteredStream(stream);
    const [enabled, setEnabled] = React.useState(() => isEnhanced(titleId));
    React.useEffect(() => {
        const update = () => setEnabled(isEnhanced(titleId));
        update();
        window.addEventListener(CHANGE_EVENT, update);
        return () => window.removeEventListener(CHANGE_EVENT, update);
    }, [titleId]);

    // Its button stays there for comparing, once it was on.
    const [used, setUsed] = React.useState(enabled);
    React.useEffect(() => {
        if (enabled) setUsed(true);
    }, [enabled]);

    const [hdr, setHdr] = React.useState(false);
    const enhancer = React.useRef(null);
    React.useEffect(() => {
        if (!supported) return undefined;
        const transport = shell.transport;
        const own = createEnhancer(transport, onBeforeFile);
        enhancer.current = own;
        const onChange = (args) => {
            if (args && args.name === 'video-params' && args.data) setHdr(createEnhancer.isHdr(args.data));
        };
        transport.on('mpv-prop-change', onChange);
        return () => {
            transport.off('mpv-prop-change', onChange);
            own.dispose();
            enhancer.current = null;
        };
    }, [supported, shell]);

    const fileKey = stream ? studyKeyOf(titleId, stream) : null;
    const active = supported && enabled && !hdr && fileKey !== null;
    const [found, setFound] = React.useState(null);
    React.useEffect(() => {
        const load = () => setFound(fileKey !== null ? loadStudy(fileKey) : null);
        load();
        window.addEventListener(STUDY_EVENT, load);
        return () => window.removeEventListener(STUDY_EVENT, load);
    }, [fileKey]);
    // The connection is the player's. What is played comes first afterwards.
    React.useEffect(() => enhanceQueue.hold(), []);
    const latest = React.useRef(null);
    latest.current = { title, stream, duration, onReady };
    React.useEffect(() => {
        if (active && typeof title.videoId === 'string') enhanceQueue.play(latest.current.title, latest.current.stream);
    }, [active, fileKey, title && title.videoId, title && title.name]);
    React.useEffect(() => {
        if (enhancer.current !== null) enhancer.current.set(active ? buildFilter(found && found.grade, found && found.look) : '');
    }, [active, found, supported]);

    // Once per file, when it has played a while.
    const settled = active && found === null && typeof time === 'number' && time > 0 && typeof duration === 'number' && duration >= 120000;
    const [played, setPlayed] = React.useState(false);
    const start = React.useRef(null);
    React.useEffect(() => {
        start.current = null;
        setPlayed(false);
    }, [fileKey, active]);
    React.useEffect(() => {
        if (!settled || played) return;
        if (start.current === null || time < start.current) start.current = time;
        if (time - start.current >= SETTLE_SECONDS * 1000) setPlayed(true);
    }, [settled, played, time]);
    const [progress, setProgress] = React.useState(0);
    React.useEffect(() => {
        if (!settled || !played) return undefined;
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            const result = await studyCopy({
                streamingServerUrl, stream: latest.current.stream, key: fileKey, seconds: latest.current.duration / 1000, signal, playing: true,
                onProgress: (done, total) => { if (!signal.aborted) setProgress(Math.round(done / total * 100)); },
            });
            if (signal.aborted || result === null) return;
            saveStudy(fileKey, result);
            if (latest.current.title && typeof latest.current.title.videoId === 'string') enhanceQueue.play(latest.current.title, latest.current.stream);
            latest.current.onReady();
        })().catch((error) => {
            console.warn('[Enhance] could not sample the film:', error && error.message ? error.message : error);
        });
        return () => controller.abort();
    }, [settled, played, fileKey, streamingServerUrl]);

    const toggle = React.useCallback(() => setEnhanced(titleId, !isEnhanced(titleId)), [titleId]);
    return { supported: supported && Boolean(titleId) && !hdr, enabled, used, adjusting: active && found === null ? progress : null, toggle };
};

module.exports = useEnhance;

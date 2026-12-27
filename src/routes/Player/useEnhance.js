// "4K Enhance" for the video being played: the player's filter chain, fitted
// to the copy once enough of the film has been looked at.

const React = require('react');
const { onBeforeFile } = require('stremio/services/Shell/playerShellTransport');
const createEnhancer = require('stremio/services/enhance/enhancer');
const { buildFilter } = require('stremio/services/enhance/shader');
const { sampleFilm, pictureReader, study } = require('stremio/services/enhance/sampler');
const { CHANGE_EVENT, isEnhanced, setEnhanced, studyKeyOf, loadStudy, saveStudy } = require('stremio/services/enhance/settings');
const { sizeOf } = require('stremio/services/skipSegments/neighbours');

// Played this long before the film is sampled: the start needs the connection.
const SETTLE_SECONDS = 8;
// Newer codecs make as good a picture of fewer bits.
const NEWER_CODEC = /x265|h\.?265|hevc|av1/i;
const NEWER_CODEC_WORTH = 1.6;

function bitrateOf(stream, seconds) {
    const size = sizeOf(stream);
    const hints = stream.behaviorHints || {};
    return size ? size * 8 / seconds * (NEWER_CODEC.test(`${hints.filename || ''} ${stream.name || ''}`) ? NEWER_CODEC_WORTH : 1) : null;
}

const useEnhance = ({ shell, windows, titleId, stream, streamingServerUrl, time, duration, onReady }) => {
    const supported = Boolean(shell && shell.active && windows);
    const [enabled, setEnabled] = React.useState(() => isEnhanced(titleId));
    React.useEffect(() => {
        const update = () => setEnabled(isEnhanced(titleId));
        update();
        window.addEventListener(CHANGE_EVENT, update);
        return () => window.removeEventListener(CHANGE_EVENT, update);
    }, [titleId]);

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
        setFound(fileKey !== null ? loadStudy(fileKey) : null);
    }, [fileKey]);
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
    const latest = React.useRef(null);
    latest.current = { stream, duration, onReady };
    React.useEffect(() => {
        if (!settled || !played) return undefined;
        const token = { cancelled: false };
        (async () => {
            const seconds = latest.current.duration / 1000;
            const read = await pictureReader(streamingServerUrl, latest.current.stream);
            const result = study(await sampleFilm(seconds, read, token), bitrateOf(latest.current.stream, seconds));
            if (token.cancelled || result === null) return;
            saveStudy(fileKey, result);
            setFound(result);
            latest.current.onReady();
        })().catch((error) => {
            console.warn('[Enhance] could not sample the film:', error && error.message ? error.message : error);
        });
        return () => { token.cancelled = true; };
    }, [settled, played, fileKey, streamingServerUrl]);

    const toggle = React.useCallback(() => setEnhanced(titleId, !isEnhanced(titleId)), [titleId]);
    return { supported: supported && Boolean(titleId) && !hdr, enabled, toggle };
};

module.exports = useEnhance;

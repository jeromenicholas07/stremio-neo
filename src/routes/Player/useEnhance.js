// "4K Enhance" for the video being played: the player's filter chain, and
// the film's color correction once enough of the film has been looked at.

const React = require('react');
const createEnhancer = require('stremio/services/enhance/enhancer');
const { buildFilter } = require('stremio/services/enhance/shader');
const { fitGrade } = require('stremio/services/enhance/grade');
const { sampleFilm, pictureReader } = require('stremio/services/enhance/sampler');
const { CHANGE_EVENT, isEnhanced, setEnhanced, loadGrade, saveGrade } = require('stremio/services/enhance/settings');
const { fileKeyOf } = require('stremio/services/skipSegments/neighbours');

// Played this long before the film is sampled: the start needs the connection.
const SETTLE_SECONDS = 8;
// HDR pictures have colors of their own; these corrections are for plain ones.
const HDR = ['pq', 'hlg'];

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
        const own = createEnhancer(transport);
        enhancer.current = own;
        const onChange = (args) => {
            if (args && args.name === 'video-params' && args.data) setHdr(HDR.includes(args.data.gamma));
        };
        transport.on('mpv-prop-change', onChange);
        return () => {
            transport.off('mpv-prop-change', onChange);
            own.dispose();
            enhancer.current = null;
        };
    }, [supported, shell]);

    const fileKey = stream ? fileKeyOf(stream) : null;
    const active = supported && enabled && !hdr && fileKey !== null;
    const [grade, setGrade] = React.useState(null);
    React.useEffect(() => {
        setGrade(fileKey !== null ? loadGrade(fileKey) : null);
    }, [fileKey]);
    React.useEffect(() => {
        if (enhancer.current !== null) enhancer.current.set(active ? buildFilter(grade) : '');
    }, [active, grade, supported]);

    // Once per file, when it has played a while.
    const settled = active && grade === null && typeof time === 'number' && time > 0 && typeof duration === 'number' && duration >= 120000;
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
            const read = await pictureReader(streamingServerUrl, latest.current.stream);
            const found = fitGrade(await sampleFilm(latest.current.duration / 1000, read, token));
            if (token.cancelled || found === null) return;
            saveGrade(fileKey, found);
            setGrade(found);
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

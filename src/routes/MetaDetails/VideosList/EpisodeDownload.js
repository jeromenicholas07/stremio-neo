const React = require('react');
const PropTypes = require('prop-types');
const DownloadButton = require('stremio/components/DownloadButton');
const { useDownload } = require('stremio/services/downloads');

// The download button on one episode's row.
const EpisodeDownload = ({ type, video, onDownload }) => {
    const item = useDownload(type, video.id);
    const [busy, setBusy] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const start = React.useCallback(async () => {
        setBusy(true);
        await onDownload(video);
        if (mounted.current) setBusy(false);
    }, [video, onDownload]);
    return <DownloadButton item={item} busy={busy && item === null} onDownload={start} />;
};

EpisodeDownload.propTypes = {
    type: PropTypes.string,
    video: PropTypes.object,
    onDownload: PropTypes.func,
};

module.exports = EpisodeDownload;

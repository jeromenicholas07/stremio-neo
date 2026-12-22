const React = require('react');
const PropTypes = require('prop-types');
const DownloadButton = require('stremio/components/DownloadButton');
const { useDownload, streamKey } = require('stremio/services/downloads');

// The download button on a stream's row. Only the stream being downloaded
// shows progress; the others can still be asked for.
const StreamDownload = ({ type, videoId, stream, onDownload }) => {
    const item = useDownload(type, videoId);
    const isThis = item !== null && streamKey(item.stream) === streamKey(stream);
    return <DownloadButton item={isThis ? item : null} onDownload={onDownload} />;
};

StreamDownload.propTypes = {
    type: PropTypes.string,
    videoId: PropTypes.string,
    stream: PropTypes.object,
    onDownload: PropTypes.func,
};

module.exports = StreamDownload;

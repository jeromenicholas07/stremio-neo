// The top of a title's list of streams: what is on this PC, or being made on it.
// One line for every quality level of AI Enhance, then the film as downloaded.

const React = require('react');
const PropTypes = require('prop-types');
const { useRouteFocused } = require('stremio-router');
const EnhancedRow = require('stremio/components/EnhancedRow');
const MediaRow = require('stremio/components/MediaRow');
const { downloads, useDownload, playerLink, formatBytes } = require('stremio/services/downloads');
const { useRemasterEngine, levelsOf } = require('stremio/services/remaster');
const styles = require('./styles');

// The player links of what can be played, by the stream's address.
function useLinks(download) {
    const plays = download === null ? [] : [download.playOriginal || download.play].concat(levelsOf(download).map(({ play }) => play)).filter(Boolean);
    const known = JSON.stringify(plays);
    const [links, setLinks] = React.useState({});
    React.useEffect(() => {
        let current = true;
        Promise.all(plays.map(async (play) => [play.url, await playerLink({ ...download, play }, downloads.get().state.offlineUrl)])).then((entries) => {
            if (current) setLinks(Object.fromEntries(entries));
        }, () => { /* the streams below still work */ });
        return () => { current = false; };
    }, [known]);
    return (play) => (play ? links[play.url] : undefined);
}

const OwnCopies = ({ type, videoId, onPlay }) => {
    const download = useDownload(type, videoId);
    // The page stays loaded under the player.
    const routeFocused = useRouteFocused();
    const engine = useRemasterEngine({ watch: routeFocused && levelsOf(download).length > 0 });
    const linkOf = useLinks(download);
    if (download === null) return null;
    const levels = engine !== null ? levelsOf(download) : [];
    const original = download.playOriginal || download.play;
    if (levels.length === 0 && !original) return null;
    return (
        <div className={styles['own-copies']}>
            {levels.map((level) => <EnhancedRow key={level.level} className={styles['row']} item={download} level={level} engine={engine} href={linkOf(level.play)} onPlay={onPlay} />)}
            {
                original ?
                    <MediaRow
                        className={styles['row']}
                        label={'Downloaded'}
                        title={download.sourceName || download.stream.filename || download.fileName}
                        status={'On this PC'}
                        aside={formatBytes(download.size)}
                        playTitle={'Play the downloaded copy'}
                        href={linkOf(original)}
                        onPlay={onPlay}
                    />
                    :
                    null
            }
        </div>
    );
};

OwnCopies.propTypes = {
    type: PropTypes.string,
    videoId: PropTypes.string,
    // Told when one of them is started; the link itself opens the player.
    onPlay: PropTypes.func,
};

module.exports = OwnCopies;

// The card "AI Enhance" opens above the streams of a title: which copy, which
// quality, and Start. What was started is a line of its own in the list below.

const React = require('react');
const PropTypes = require('prop-types');
const { useRouteFocused } = require('stremio-router');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { default: Button } = require('stremio/components/Button');
const EnhanceForm = require('stremio/components/EnhanceForm');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { useDownload } = require('stremio/services/downloads');
const { useRemasterEngine, useRemasterActions, levelsOf } = require('stremio/services/remaster');
const { copiesOf, describeCopy, keyOf } = require('stremio/services/remaster/copies');
const styles = require('./styles');

/**
 * `streams`: of every add-on so far, `searching`: whether some still look for
 * more, `settings`: Auto-Pick's, which put them in order.
 * `onDownload` downloads one and gives the download's id, or null.
 */
const EnhanceCard = ({ type, videoId, seconds, streams, searching, settings, onDownload, onClose }) => {
    const engine = useRemasterEngine({ watch: useRouteFocused() });
    const download = useDownload(type, videoId);
    const { start } = useRemasterActions();
    const copies = React.useMemo(() => copiesOf(streams, settings), [streams, settings]);
    const [own, setOwn] = React.useState(null);
    const card = React.useRef(null);
    React.useEffect(() => {
        card.current.scrollIntoView({ block: 'nearest' });
    }, []);
    // The streams may have been loaded again since it was chosen.
    const stream = copies.find((copy) => own !== null && keyOf(copy) === own) || copies[0] || null;
    const copy = download !== null ?
        { file: download.sourceName || download.stream.filename || download.fileName, size: download.size, from: null, here: download.status === 'done', stream: null }
        :
        stream !== null ? { ...describeCopy(stream), here: false, stream } : null;
    const onStart = async (level, sound) => {
        const id = download !== null ? download.id : await onDownload(stream);
        if (id === null || !await start(id, level, sound)) return false;
        onClose();
        return true;
    };
    if (engine === null) return null;
    return (
        <section ref={card} className={styles['enhance-card']} aria-label={'AI Enhance'}>
            <div className={styles['header']}>
                <EnhanceIcon className={styles['wand']} />
                <span className={styles['heading']}>AI Enhance</span>
                <Button className={styles['close']} title={'Close'} aria-label={'Close'} onClick={onClose}>
                    <Icon className={styles['icon']} name={'close'} />
                </Button>
            </div>
            <EnhanceForm
                type={type}
                seconds={seconds}
                engine={engine}
                levels={levelsOf(download)}
                copy={copy}
                copies={download !== null ? null : copies}
                searching={searching}
                onCopy={(chosen) => setOwn(keyOf(chosen))}
                onStart={onStart}
            />
        </section>
    );
};

EnhanceCard.propTypes = {
    type: PropTypes.string,
    videoId: PropTypes.string,
    seconds: PropTypes.number,
    streams: PropTypes.array.isRequired,
    searching: PropTypes.bool,
    settings: PropTypes.object,
    onDownload: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
};

module.exports = EnhanceCard;

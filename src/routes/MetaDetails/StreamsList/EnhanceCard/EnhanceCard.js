// Above the streams of a title AI Enhance is on for: which copy it is about,
// how far that is, and the button that plays it. Below that, Remaster: the
// same copy, redrawn by an AI ahead of time.

const React = require('react');
const PropTypes = require('prop-types');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { enhanceQueue, useEnhanceItem, playRequest } = require('stremio/services/enhance');
const { setEnhanced } = require('stremio/services/enhance/settings');
const { statusText, currentCopy, percentOf, isReady } = require('stremio/services/enhance/status');
const { isRemastered } = require('stremio/services/remaster');
const RemasterPart = require('./RemasterPart');
const styles = require('./styles');

// `missing`: Play was pressed and the copy is not among the streams.
const EnhanceCard = ({ title, starting, missing, seconds, download, onRemaster }) => {
    const remastered = isRemastered(download);
    const item = useEnhanceItem(title.type, title.videoId);
    const copy = currentCopy(item);
    const chosen = item !== null && item.chosen === true;
    const gone = chosen && (missing || item.reason === 'gone');
    const ready = isReady(item) && !missing;
    const working = item !== null && item.status === 'reading' && !ready;
    const status = starting ? 'Starting' : gone ? statusText({ ...item, status: 'later', reason: 'gone' }, false) : missing ? 'There’s no copy to play yet.' : statusText(item, false);
    return (
        <div className={styles['enhance-card']}>
            <div className={styles['header']}>
                <EnhanceIcon className={styles['wand']} />
                <span className={styles['heading']}>AI Enhance</span>
                <Button className={styles['link']} title={'Turn AI Enhance off for this title'} onClick={() => setEnhanced(title.metaId, false)}>Turn off</Button>
            </div>
            {
                copy !== null ?
                    <div className={styles['copy']} title={`${copy.name}\n${copy.detail}`}>
                        <div className={styles['file']}>{copy.detail || copy.name}</div>
                        <div className={styles['origin']}>
                            {chosen ? 'Chosen by you' : 'Chosen automatically'}
                            {
                                chosen ?
                                    <Button className={styles['link']} title={'Let Neo choose, in Auto-Pick’s order'} onClick={() => enhanceQueue.unchoose(title)}>Choose automatically</Button>
                                    :
                                    null
                            }
                        </div>
                    </div>
                    :
                    null
            }
            {
                working ?
                    <div className={styles['bar']}>
                        <div className={styles['fill']} style={{ width: `${percentOf(item)}%` }} />
                    </div>
                    :
                    null
            }
            {remastered ? null : <div className={styles['footer']}>
                <div className={styles['status']} data-ready={ready}>{status}</div>
                {
                    gone ?
                        null
                        :
                        <Button className={styles['play']} title={ready ? 'Play this copy enhanced' : 'Play it now. It adjusts in the first minutes.'} onClick={() => playRequest.ask(title)}>
                            <Icon className={styles['play-icon']} name={'play'} />
                            <span>{ready ? 'Play' : 'Play now'}</span>
                        </Button>
                }
            </div>}
            <RemasterPart title={title} seconds={seconds} download={download} copyName={download !== null ? download.sourceName || download.stream.filename : copy !== null ? copy.detail || copy.name : null} onRemaster={onRemaster} onPlay={() => playRequest.ask(title)} />
            <div className={styles['hint']}>To use another copy, press <EnhanceIcon className={styles['hint-icon']} /> next to it.</div>
        </div>
    );
};

EnhanceCard.propTypes = {
    title: PropTypes.object.isRequired,
    starting: PropTypes.bool,
    missing: PropTypes.bool,
    seconds: PropTypes.number,
    download: PropTypes.object,
    onRemaster: PropTypes.func,
};

module.exports = EnhanceCard;

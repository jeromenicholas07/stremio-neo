// Above the streams of a title 4K Enhance is on for: which copy it is about,
// how far that is, and the button that plays it.

const React = require('react');
const PropTypes = require('prop-types');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { enhanceQueue, playRequest } = require('stremio/services/enhance');
const { setEnhanced } = require('stremio/services/enhance/settings');
const { statusText, currentCopy, percentOf, isReady } = require('stremio/services/enhance/status');
const styles = require('./styles');

// `missing`: Play was pressed and the copy is not among the streams.
const EnhanceCard = ({ title, item, starting, missing }) => {
    const copy = currentCopy(item);
    const ready = isReady(item);
    const chosen = item !== null && item.chosen === true;
    const gone = chosen && (missing || item.reason === 'gone');
    const status = starting ? 'Starting it…' : gone ? statusText({ ...item, status: 'later', reason: 'gone' }, false) : missing ? 'There’s no copy to play yet.' : statusText(item, false);
    const unchoose = () => enhanceQueue.unchoose(item.id);
    const working = item !== null && item.status === 'reading' && !ready;
    return (
        <div className={styles['enhance-card']}>
            <div className={styles['header']}>
                <EnhanceIcon className={styles['sparkle']} />
                <span className={styles['heading']}>4K Enhance</span>
                <span className={styles['origin']}>{chosen ? 'Your pick' : 'Picked for you'}</span>
                <Button className={styles['off']} title={'Turn 4K Enhance off for this title'} aria-label={'Turn 4K Enhance off for this title'} onClick={() => setEnhanced(title.metaId, false)}>
                    <Icon className={styles['off-icon']} name={'close'} />
                </Button>
            </div>
            <div className={styles['body']}>
                <div className={styles['text']}>
                    {
                        copy !== null ?
                            <div className={styles['copy']} title={`${copy.name}\n${copy.detail}`}>
                                <span className={styles['copy-name']}>{copy.name}</span>
                                <span className={styles['copy-detail']}>{copy.detail}</span>
                            </div>
                            :
                            null
                    }
                    <div className={styles['status']} data-ready={ready && !gone && !missing}>{status}</div>
                </div>
                {
                    gone ?
                        <Button className={styles['play']} title={'Let Neo pick, in Auto-Pick’s order'} onClick={unchoose}>
                            <span>Pick for me</span>
                        </Button>
                        :
                        <Button className={styles['play']} title={ready ? 'Play this copy in 4K Enhance' : 'Play it now. It adjusts while it plays.'} onClick={() => playRequest.ask(title)}>
                            <Icon className={styles['play-icon']} name={'play'} />
                            <span>{ready ? 'Play' : 'Play now'}</span>
                        </Button>
                }
            </div>
            {
                working ?
                    <div className={styles['bar']}>
                        <div className={styles['fill']} style={{ width: `${percentOf(item)}%` }} />
                    </div>
                    :
                    null
            }
            <div className={styles['hint']}>
                <span>Another copy? Press <EnhanceIcon className={styles['hint-icon']} /> next to it.</span>
                {chosen && !gone ? <Button className={styles['link']} title={'Let Neo pick, in Auto-Pick’s order'} onClick={unchoose}>Pick for me</Button> : null}
            </div>
        </div>
    );
};

EnhanceCard.propTypes = {
    title: PropTypes.object.isRequired,
    item: PropTypes.object,
    starting: PropTypes.bool,
    missing: PropTypes.bool,
};

module.exports = EnhanceCard;

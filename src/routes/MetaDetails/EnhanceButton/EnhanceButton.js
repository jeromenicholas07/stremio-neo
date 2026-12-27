// "4K Enhance" on a title's page. Off, it turns it on, and a copy is got ready
// in the background right away. On, it plays that copy; turning it off is a
// button of its own, so nobody turns off what they wanted to watch.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { enhanceQueue, useEnhanceItem, useEnhanced, playRequest } = require('stremio/services/enhance');
const { isEnhanced, setEnhanced } = require('stremio/services/enhance/settings');
const { shortStatus, statusText } = require('stremio/services/enhance/status');
const styles = require('./styles');

const EnhanceButton = ({ className, title }) => {
    const { metaId } = title;
    const on = useEnhanced(metaId);
    const item = useEnhanceItem(title.type, title.videoId);
    // Turned on here, or opened again with it on (another episode, say).
    React.useEffect(() => {
        if (on && isEnhanced(metaId)) enhanceQueue.want(title);
    }, [on, metaId, title.type, title.videoId]);
    const onClick = React.useCallback(() => {
        if (on) playRequest.ask(title);
        else setEnhanced(metaId, true);
    }, [on, title]);
    const turnOff = React.useCallback(() => setEnhanced(metaId, false), [metaId]);
    const state = on ? shortStatus(item) : 'OFF';
    return (
        <div className={classnames(className, styles['enhance'])}>
            <Button
                className={classnames(styles['enhance-button'], { 'on': on })}
                title={on ? `Play in 4K Enhance. ${statusText(item, false)}` : 'Clean up a poor copy while it plays: less noise, corrected colors, 4K. Uses your graphics card.'}
                onClick={onClick}
            >
                {on ? <Icon className={styles['icon']} name={'play'} /> : <EnhanceIcon className={styles['icon']} />}
                <span className={styles['label']}>{on ? 'Play in 4K' : '4K Enhance'}</span>
                {state !== '' ? <span className={styles['state']}>{state}</span> : null}
            </Button>
            {
                on ?
                    <Button className={styles['off-button']} title={'Turn 4K Enhance off for this title'} aria-label={'Turn 4K Enhance off for this title'} onClick={turnOff}>
                        <Icon className={styles['off-icon']} name={'close'} />
                    </Button>
                    :
                    null
            }
        </div>
    );
};

EnhanceButton.propTypes = {
    className: PropTypes.string,
    title: PropTypes.shape({
        type: PropTypes.string,
        metaId: PropTypes.string,
        videoId: PropTypes.string,
        name: PropTypes.string,
        poster: PropTypes.string,
        season: PropTypes.number,
        episode: PropTypes.number,
        title: PropTypes.string,
    }).isRequired,
};

module.exports = EnhanceButton;

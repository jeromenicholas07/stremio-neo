// "4K Enhance" on a title's page: streams of this title are cleaned, color
// corrected and scaled to 4K while they play. Turned on, its copies are looked
// at in the background right away, so they are ready when one is picked.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { Button } = require('stremio/components');
const { enhanceQueue, useEnhanceItem } = require('stremio/services/enhance');
const { CHANGE_EVENT, isEnhanced, setEnhanced } = require('stremio/services/enhance/settings');
const { shortStatus, statusText } = require('stremio/services/enhance/status');
const styles = require('./styles');

const EnhanceButton = ({ className, title }) => {
    const { metaId } = title;
    const [on, setOn] = React.useState(() => isEnhanced(metaId));
    const item = useEnhanceItem(title.type, title.videoId);
    React.useEffect(() => {
        const update = () => setOn(isEnhanced(metaId));
        update();
        window.addEventListener(CHANGE_EVENT, update);
        return () => window.removeEventListener(CHANGE_EVENT, update);
    }, [metaId]);
    // Turned on here, or opened again with it on (another episode, say).
    React.useEffect(() => {
        if (on && isEnhanced(metaId)) enhanceQueue.want(title);
    }, [on, metaId, title.type, title.videoId]);
    const onClick = React.useCallback(() => setEnhanced(metaId, !isEnhanced(metaId)), [metaId]);
    return (
        <Button
            className={classnames(className, styles['enhance-button'], { 'on': on })}
            title={on ? `On${item !== null ? `: ${statusText(item, false)}` : ''} See Downloads for all titles. Click to turn off.` : 'Clean up a poor copy while it plays: less noise, corrected colors, 4K. Uses your graphics card. It gets the copies ready in the background.'}
            onClick={onClick}
        >
            <svg className={styles['icon']} viewBox={'0 0 24 24'} aria-hidden={true}>
                <path d={'M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9z'} />
                <path d={'M18.5 13l.95 2.55L22 16.5l-2.55.95L18.5 20l-.95-2.55L15 16.5l2.55-.95z'} />
            </svg>
            <span className={styles['label']}>{'4K Enhance'}</span>
            <span className={styles['state']}>{on ? shortStatus(item) : 'OFF'}</span>
        </Button>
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

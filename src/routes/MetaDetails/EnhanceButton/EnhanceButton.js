// "4K Enhance" on a title's page: streams of this title are cleaned, color
// corrected and scaled to 4K while they play.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { Button } = require('stremio/components');
const { CHANGE_EVENT, isEnhanced, setEnhanced } = require('stremio/services/enhance/settings');
const styles = require('./styles');

const EnhanceButton = ({ className, titleId }) => {
    const [on, setOn] = React.useState(() => isEnhanced(titleId));
    React.useEffect(() => {
        const update = () => setOn(isEnhanced(titleId));
        update();
        window.addEventListener(CHANGE_EVENT, update);
        return () => window.removeEventListener(CHANGE_EVENT, update);
    }, [titleId]);
    const onClick = React.useCallback(() => setEnhanced(titleId, !isEnhanced(titleId)), [titleId]);
    return (
        <Button
            className={classnames(className, styles['enhance-button'], { 'on': on })}
            title={on ? 'On: the stream you pick plays cleaned up, color corrected and in 4K. Click to turn off.' : 'Clean up a poor copy while it plays: less noise, corrected colors, 4K. Uses your graphics card.'}
            onClick={onClick}
        >
            <svg className={styles['icon']} viewBox={'0 0 24 24'} aria-hidden={true}>
                <path d={'M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9z'} />
                <path d={'M18.5 13l.95 2.55L22 16.5l-2.55.95L18.5 20l-.95-2.55L15 16.5l2.55-.95z'} />
            </svg>
            <span className={styles['label']}>{'4K Enhance'}</span>
            <span className={styles['state']}>{on ? 'ON' : 'OFF'}</span>
        </Button>
    );
};

EnhanceButton.propTypes = {
    className: PropTypes.string,
    titleId: PropTypes.string,
};

module.exports = EnhanceButton;

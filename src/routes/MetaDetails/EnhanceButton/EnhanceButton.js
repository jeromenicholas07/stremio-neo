// "4K Enhance" on a title's page. Off, it turns it on, and a copy is got ready
// in the background right away. On, it plays that copy. It is turned off in the
// card above the streams, so nobody turns off what they wanted to watch.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { enhanceQueue, useEnhanceItem, useEnhanced, playRequest } = require('stremio/services/enhance');
const { isEnhanced, setEnhanced } = require('stremio/services/enhance/settings');
const { isReady, percentOf, statusText } = require('stremio/services/enhance/status');
const { useDownload } = require('stremio/services/downloads');
const { isRemastered, isActive, statusText: remasterText } = require('stremio/services/remaster');
const styles = require('./styles');

const EnhanceButton = ({ className, title }) => {
    const { metaId } = title;
    const on = useEnhanced(metaId);
    const item = useEnhanceItem(title.type, title.videoId);
    const download = useDownload(title.type, title.videoId);
    const remastered = isRemastered(download);
    // Turned on here, or opened again with it on (another episode, say).
    React.useEffect(() => {
        if (on && isEnhanced(metaId)) enhanceQueue.want(title);
    }, [on, metaId, title.type, title.videoId]);
    const onClick = React.useCallback(() => {
        if (on) playRequest.ask(title);
        else setEnhanced(metaId, true);
    }, [on, title]);
    const working = on && !remastered && item !== null && item.status === 'reading' && !isReady(item);
    return (
        <Button
            className={classnames(className, styles['enhance-button'], { 'on': on })}
            title={on ? (remastered || isActive(download) ? remasterText(download, null) : statusText(item, false)) : 'Cleans up a poor copy while it plays: less noise, corrected colors, sharp in 4K'}
            onClick={onClick}
        >
            {on ? <Icon className={styles['icon']} name={'play'} /> : <EnhanceIcon className={styles['icon']} />}
            <span className={styles['name']}>{on ? (remastered ? 'Play remastered' : 'Play enhanced') : '4K Enhance'}</span>
            {working ? <span className={styles['percent']}>{`${percentOf(item)}%`}</span> : null}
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

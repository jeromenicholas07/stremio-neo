// A round button that starts a download and then shows how it is doing. It
// sits inside rows that are links themselves, so it keeps its clicks.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { default: Button } = require('stremio/components/Button');
const ProgressRing = require('stremio/components/ProgressRing');
const { percentOf, statusText } = require('stremio/services/downloads/format');
const styles = require('./styles');

const DownloadButton = ({ className, item = null, busy = false, onDownload }) => {
    const lost = item !== null && item.status === 'done' && item.missing !== null;
    const done = item !== null && item.status === 'done' && !lost;
    const failed = item !== null && (item.status === 'error' || lost || (item.status === 'waiting' && item.reason !== 'preparing'));
    const percent = item !== null ? percentOf(item) : 0;
    const label = busy ? 'Finding a stream' : item === null ? 'Download' : `${statusText(item)}${done || failed || percent === 0 ? '' : ` (${percent}%)`}`;

    const onClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        if (item === null) onDownload();
        else window.location = '#/downloads';
    }, [busy, item, onDownload]);
    // The row's own Enter and right-click menu are not for this button.
    const onKeyDown = React.useCallback((event) => {
        event.stopPropagation();
    }, []);

    return (
        <Button
            className={classnames(className, styles['download-button'], { [styles['done']]: done, [styles['failed']]: failed })}
            title={label}
            aria-label={label}
            onClick={onClick}
            onKeyDown={onKeyDown}
        >
            {
                busy || (item !== null && !done && !failed) ?
                    <ProgressRing percent={busy || percent === 0 ? null : percent} />
                    :
                    null
            }
            {
                failed ?
                    <span className={styles['mark']}>!</span>
                    :
                    <Icon className={styles['icon']} name={done ? 'checkmark' : 'download'} />
            }
        </Button>
    );
};

DownloadButton.propTypes = {
    className: PropTypes.string,
    item: PropTypes.object,
    busy: PropTypes.bool,
    onDownload: PropTypes.func,
};

module.exports = DownloadButton;

// The sparkle on a stream's row: use 4K Enhance on this copy. On the title's
// copies it shows how far they are.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { useEnhanceItem, enhanceQueue } = require('stremio/services/enhance');
const { studyKeyOf, loadStudy } = require('stremio/services/enhance/settings');
const { copyState } = require('stremio/services/enhance/status');
const styles = require('./styles');

const StreamEnhance = ({ title, stream, onEnhance }) => {
    const item = useEnhanceItem(title.type, title.videoId);
    const key = React.useMemo(() => studyKeyOf(title.metaId, stream), [title.metaId, stream]);
    const state = copyState(item, key);
    // Got ready earlier, before another was picked: it plays as well as then.
    const known = React.useMemo(() => item !== null && loadStudy(key) !== null, [item, key]);
    const picked = state !== null && state.current && item.chosen === true;
    const text = known || (state !== null && state.ready) ? 'Ready' : state === null ? null : state.percent !== null ? `${state.percent}%` : picked ? 'Picked' : null;
    const label = picked ? 'Your pick for 4K Enhance. Press to let Neo pick instead.' : 'Use 4K Enhance on this copy';
    const onClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        if (picked) enhanceQueue.unchoose(item.id);
        else onEnhance(stream);
    }, [picked, item, stream, onEnhance]);
    // The row's own Enter and right-click menu are not for this button.
    const onKeyDown = React.useCallback((event) => {
        event.stopPropagation();
    }, []);
    return (
        <Button
            className={classnames(styles['stream-enhance'], { [styles['active']]: text !== null, [styles['current']]: state !== null && state.current })}
            title={label}
            aria-label={label}
            onClick={onClick}
            onKeyDown={onKeyDown}
        >
            <EnhanceIcon className={styles['sparkle']} />
            {text !== null ? <span className={styles['text']}>{text}</span> : null}
        </Button>
    );
};

StreamEnhance.propTypes = {
    title: PropTypes.object,
    stream: PropTypes.object,
    onEnhance: PropTypes.func,
};

module.exports = StreamEnhance;

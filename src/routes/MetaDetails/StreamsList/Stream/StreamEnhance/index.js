// The wand on a stream's row, for a title AI Enhance is on for: use it on this
// copy. On the title's copies a ring shows how far they are, like on the
// download button beside it, and a line under the file says it in words.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const ProgressRing = require('stremio/components/ProgressRing');
const { useEnhanceCopy, enhanceQueue } = require('stremio/services/enhance');
const { studyKeyOf } = require('stremio/services/enhance/settings');
const styles = require('./styles');

function useCopy(title, stream) {
    const key = React.useMemo(() => studyKeyOf(title.metaId, stream), [title.metaId, stream]);
    return useEnhanceCopy(title, key);
}

const StreamEnhance = ({ title, stream, onEnhance }) => {
    const { current, ready, percent, chosen } = useCopy(title, stream);
    const label = chosen ? 'Your choice for AI Enhance. Press to let Neo choose instead.' : 'Use this copy for AI Enhance';
    const onClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        if (chosen) enhanceQueue.unchoose(title);
        else onEnhance(stream);
    }, [chosen, title, stream, onEnhance]);
    // The row's own Enter and right-click menu are not for this button.
    const onKeyDown = React.useCallback((event) => {
        event.stopPropagation();
    }, []);
    return (
        <Button
            className={classnames(styles['stream-enhance'], { [styles['current']]: current })}
            title={label}
            aria-label={label}
            aria-pressed={current}
            onClick={onClick}
            onKeyDown={onKeyDown}
        >
            {!ready && percent !== null ? <ProgressRing percent={percent > 0 ? percent : null} /> : null}
            <EnhanceIcon className={styles['wand']} />
        </Button>
    );
};

StreamEnhance.propTypes = {
    title: PropTypes.object,
    stream: PropTypes.object,
    onEnhance: PropTypes.func,
};

const StreamEnhanceNote = ({ title, stream }) => {
    const { ready, percent, chosen } = useCopy(title, stream);
    const text = ready ? 'Ready to play enhanced' : percent !== null ? `Preparing, ${percent}%` : chosen ? 'Chosen for AI Enhance' : null;
    return text !== null ? <div className={classnames(styles['note'], { [styles['ready']]: ready })}>{text}</div> : null;
};

StreamEnhanceNote.propTypes = { title: PropTypes.object, stream: PropTypes.object };

module.exports = { StreamEnhance, StreamEnhanceNote };

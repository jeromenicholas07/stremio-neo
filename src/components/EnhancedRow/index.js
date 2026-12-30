// One quality level of a film: a line of its own that shows how far it is, and
// plays the film: once its first minutes are made, and from then on.

const React = require('react');
const PropTypes = require('prop-types');
const ActionButton = require('stremio/components/ActionButton');
const ConfirmDialog = require('stremio/components/ConfirmDialog');
const MediaRow = require('stremio/components/MediaRow');
const { formatBytes } = require('stremio/services/downloads/format');
const { useRemasterActions, levelName, statusText, progressOf, isPlayable, hasWork, setupFailed, isActive, playText, asideText } = require('stremio/services/remaster');

// `item`: the download it is made from. `level`: one of its levels.
const EnhancedRow = ({ className, item, level, engine, href, onPlay }) => {
    const { start, pause, resume, remove, setUp } = useRemasterActions();
    const [asking, setAsking] = React.useState(false);
    const { status, ready, percent } = level;
    const name = levelName(level.level);
    const done = status === 'done';
    // Finished, and only its sound is being changed: the film stays.
    const onlySound = ready && !done;
    const forget = () => {
        setAsking(false);
        remove(item.id, level.level);
    };
    return (
        <React.Fragment>
            <MediaRow
                className={className}
                accent={true}
                label={'Enhanced'}
                sublabel={name}
                status={statusText(level, item, engine)}
                tone={done && isPlayable(level) ? 'ready' : done || status === 'error' ? 'problem' : undefined}
                aside={done ? formatBytes(level.size) : asideText(level)}
                percent={done || status === 'error' ? undefined : progressOf(level, item, engine)}
                playTitle={playText(level)}
                playWait={level.early && status !== 'error' ? playText(level) : undefined}
                href={level.play ? href : undefined}
                onPlay={level.play ? onPlay : undefined}
            >
                {setupFailed(level, engine) ? <ActionButton title={'Install the AI again'} icon={'reset'} onClick={setUp} /> : null}
                {isActive(level) ? <ActionButton title={`Pause ${name}`} icon={'pause'} onClick={() => pause(item.id, level.level)} /> : null}
                {status === 'paused' ? <ActionButton title={`Resume ${name}`} icon={'play'} onClick={() => resume(item.id, level.level)} /> : null}
                {status === 'error' ? <ActionButton title={`Try ${name} again`} icon={'reset'} onClick={() => resume(item.id, level.level)} /> : null}
                {level.newerSound ? <ActionButton title={'Clean the sound again: Neo now makes it even in volume. Takes minutes, the film can be played meanwhile'} icon={'audio-tracks'} onClick={() => start(item.id, level.level, true)} /> : null}
                {
                    done ?
                        <ActionButton title={`Delete ${name}`} icon={'bin'} onClick={() => setAsking(true)} />
                        :
                        <ActionButton title={onlySound ? 'Leave the sound as it was' : `Cancel ${name}`} icon={'close'} onClick={() => (hasWork(level) ? setAsking(true) : forget())} />
                }
            </MediaRow>
            {
                asking ?
                    <ConfirmDialog
                        title={done ? `Delete the ${name} version?` : `Cancel the ${name} version?`}
                        confirm={done ? 'Delete' : 'Cancel it'}
                        keep={done ? 'Keep it' : 'Keep going'}
                        onConfirm={forget}
                        onClose={() => setAsking(false)}
                    >
                        {done ?
                            `This frees ${formatBytes(level.size)}. The downloaded film and its other versions stay. Making this one again takes as long as the first time.`
                            :
                            `The ${percent}% done so far is lost. If you only need the PC for a while, pause it instead. It then goes on from there.`}
                    </ConfirmDialog>
                    :
                    null
            }
        </React.Fragment>
    );
};

EnhancedRow.propTypes = {
    className: PropTypes.string,
    item: PropTypes.object.isRequired,
    level: PropTypes.object.isRequired,
    engine: PropTypes.object.isRequired,
    href: PropTypes.string,
    onPlay: PropTypes.func,
};

module.exports = EnhancedRow;

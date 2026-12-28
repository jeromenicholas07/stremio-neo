// Picks how a film is remastered: four levels, each with what it gives and how
// long it takes on this PC. The first time it also says what is downloaded.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const ModalDialog = require('stremio/components/ModalDialog');
const { formatBytes } = require('stremio/services/downloads/format');
const { LEVELS, DEFAULT_LEVEL, estimate, aboutText, unfitText } = require('stremio/services/remaster/text');
const styles = require('./styles');

const RemasterDialog = ({ name, type, seconds, engine, current, downloaded, onStart, onClose }) => {
    const [level, setLevel] = React.useState(current || DEFAULT_LEVEL);
    const [starting, setStarting] = React.useState(false);
    const unfit = unfitText(engine.unfit);
    const known = engine.speeds !== null;
    const start = React.useCallback(async () => {
        setStarting(true);
        if (await onStart(level) === false) setStarting(false);
    }, [level, onStart]);
    // Up and down go through the levels, as in any list of choices.
    const onKeyDown = React.useCallback((event) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        setLevel((chosen) => LEVELS[Math.min(LEVELS.length - 1, Math.max(0, LEVELS.findIndex(({ id }) => id === chosen) + step))].id);
    }, []);
    return (
        <ModalDialog
            className={styles['remaster-dialog']}
            title={`Remaster ${name}`}
            buttons={unfit !== null ?
                [{ label: 'Close', className: styles['cancel'], props: { onClick: onClose } }]
                :
                [
                    { label: 'Cancel', className: styles['cancel'], props: { onClick: onClose } },
                    { label: starting ? 'Starting' : 'Start', props: { onClick: start, disabled: starting || level === current } },
                ]}
            onCloseRequest={onClose}
        >
            {
                unfit !== null ?
                    <div className={styles['content']}>
                        <p>{unfit}</p>
                        <p className={styles['note']}>4K Enhance still cleans the picture up while it plays.</p>
                    </div>
                    :
                    <div className={styles['content']}>
                        <p>An AI redraws the whole film ahead of time, clean and in much finer detail. When it’s ready, Play uses it by itself.</p>
                        <div className={styles['levels']} role={'radiogroup'} aria-label={'Level'} onKeyDown={onKeyDown}>
                            {LEVELS.map(({ id, name: title, gives }) => (
                                <Button
                                    key={id}
                                    className={classnames(styles['level'], { [styles['chosen']]: level === id })}
                                    role={'radio'}
                                    aria-checked={level === id}
                                    title={`${title}: ${gives}`}
                                    onClick={() => setLevel(id)}
                                >
                                    <span className={styles['dot']} />
                                    <span className={styles['words']}>
                                        <span className={styles['level-name']}>
                                            {title}
                                            {id === current ? <span className={styles['tag']}>Current level</span> : id === DEFAULT_LEVEL ? <span className={styles['tag']}>Recommended</span> : null}
                                        </span>
                                        <span className={styles['gives']}>{gives}</span>
                                    </span>
                                    <span className={styles['time']}>{aboutText(estimate(id, { seconds, type }, engine.speeds))}</span>
                                </Button>
                            ))}
                        </div>
                        <ul className={styles['facts']}>
                            {downloaded ? null : <li>The film is downloaded to this PC first.</li>}
                            {
                                !engine.setup.installed ?
                                    <li>{`The first time, Neo also downloads its AI: ${formatBytes(engine.setup.size)}, once.`}</li>
                                    :
                                    null
                            }
                            <li>{`Times are ${known ? 'for your graphics card' : 'estimates until Neo has tried your graphics card'}${seconds ? '' : ', for a two-hour film'}.`}</li>
                            <li>You can go on using the PC. It pauses while you watch or play a game, and carries on by itself, also after a restart.</li>
                            <li>What the copy barely shows, the AI has to guess.</li>
                        </ul>
                    </div>
            }
        </ModalDialog>
    );
};

RemasterDialog.propTypes = {
    name: PropTypes.string,
    type: PropTypes.string,
    seconds: PropTypes.number,
    engine: PropTypes.object.isRequired,
    current: PropTypes.string,
    downloaded: PropTypes.bool,
    onStart: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
};

module.exports = RemasterDialog;

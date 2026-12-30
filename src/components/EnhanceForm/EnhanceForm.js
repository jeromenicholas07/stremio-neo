// What AI Enhance is to do with a film: from which copy, how good, and whether
// its sound is cleaned, too. In the card on a title's page and in the dialog on
// the Downloads page.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const { default: Toggle } = require('stremio/components/Toggle');
const { formatBytes } = require('stremio/services/downloads/format');
const { LEVELS, DEFAULT_LEVEL, levelName, mustRestart, usual, estimate, estimateSound, aboutText, unfitText, hasWork } = require('stremio/services/remaster/text');
const { describeCopy } = require('stremio/services/remaster/copies');
const styles = require('./styles');

const SHORT = { done: 'Ready', paused: 'Paused', error: 'Stopped' };
const atWhat = (level) => SHORT[level.status] || (hasWork(level) ? `${level.percent}%` : level.status === 'working' ? 'Started' : 'Waiting');
const time = (seconds) => aboutText(seconds).replace('about ', '');

// Up and down go through a list of choices, as everywhere.
const stepOf = (event) => ({ ArrowDown: 1, ArrowUp: -1 }[event.key] || 0);

/**
 * `levels`: the ones the film has been asked for at already.
 * `copy`: the one it is made from, `{ file, from, size, here }`, or null while
 * none is found. `copies`: streams to choose another from, if that is possible.
 * `searching`: more of them may come.
 */
const EnhanceForm = ({ type, seconds, engine, levels, copy, copies, searching, onCopy, onStart }) => {
    const free = [DEFAULT_LEVEL, 'best', 'ultra', 'quick'].find((id) => !levels.some(({ level }) => level === id));
    const [chosen, setChosen] = React.useState(free || DEFAULT_LEVEL);
    const [ownSound, setOwnSound] = React.useState(null);
    const [picking, setPicking] = React.useState(false);
    const [starting, setStarting] = React.useState(false);
    // What there was when it was started is no answer to what is asked now.
    const existing = levels.find(({ level }) => level === chosen) || null;
    // On, unless this quality was made without: the film's own sound stays there to choose.
    const sound = ownSound !== null ? ownSound : existing === null || existing.sound;
    const failed = existing !== null && existing.status === 'error';
    const newerSound = existing !== null && existing.newerSound === true && sound;
    const onlySound = existing !== null && !failed && (sound !== existing.sound || newerSound);
    const tooOld = mustRestart(engine, levels) && existing === null;
    const possible = copy !== null && !tooOld && (existing === null || failed || onlySound);
    const start = async () => {
        // The keyboard reaches a button that is switched off, too.
        if (!possible || starting) return;
        setStarting(true);
        if (await onStart(chosen, sound) === false) setStarting(false);
    };
    const onKeyDown = (event) => {
        const step = stepOf(event);
        if (step === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const next = LEVELS[Math.min(LEVELS.length - 1, Math.max(0, LEVELS.findIndex(({ id }) => id === chosen) + step))].id;
        choose(next);
        const option = event.currentTarget.querySelector(`[data-level="${next}"]`);
        if (option) option.focus();
    };
    const choose = (id) => {
        setChosen(id);
        setOwnSound(null);
    };

    if (engine.unfit !== null) return <div className={styles['enhance-form']}><p>{unfitText(engine.unfit) || 'Neo is still looking at your graphics card.'}</p></div>;

    if (picking && copies !== null) {
        return (
            <div className={styles['enhance-form']}>
                <div className={styles['heading']}>
                    <span>Which copy?</span>
                    <Button className={styles['link']} title={'Back without changing the copy'} onClick={() => setPicking(false)}>Back</Button>
                </div>
                <div className={styles['copies']} role={'radiogroup'} aria-label={'Copy'}>
                    {copies.map((stream, index) => {
                        const { file, from } = describeCopy(stream);
                        const current = copy !== null && copy.stream === stream;
                        return (
                            <Button
                                key={index}
                                className={classnames(styles['option'], { [styles['chosen']]: current })}
                                role={'radio'}
                                aria-checked={current}
                                title={file}
                                onClick={() => { onCopy(stream); setPicking(false); }}
                            >
                                <span className={styles['dot']} />
                                <span className={styles['words']}>
                                    <span className={styles['file']}>{file}</span>
                                    <span className={styles['small']}>{from}</span>
                                </span>
                            </Button>
                        );
                    })}
                </div>
            </div>
        );
    }

    const needed = engine.setup.needs[chosen] || 0;
    const first = existing !== null ? [] : [
        copy !== null && !copy.here ? `the film${copy.size ? ` (${formatBytes(copy.size)})` : ''}` : null,
        needed > 0 ? `the AI for this quality (${formatBytes(needed)}, once)` : null,
    ].filter(Boolean);
    const notes = [
        first.length > 0 ? `Neo downloads ${first.join(' and ')} first.` : null,
        newerSound ? 'Neo cleans the sound better by now: voices and noise are even in volume.' : null,
        onlySound && existing.ready ? 'Only the sound is changed. That takes minutes, and the film can be played meanwhile.' : null,
        chosen === 'best' || chosen === 'ultra' ? 'What the copy barely shows, the AI has to guess: a small or blurry face can come out a little different.' : null,
        `Times are ${engine.speeds !== null ? 'for your graphics card' : 'rough until Neo has tried your graphics card'}${seconds ? '' : `, for ${usual(type).name}`}.`,
    ].filter(Boolean);
    return (
        <div className={styles['enhance-form']}>
            <p className={styles['intro']}>An AI redraws the film in finer detail. It runs in the background, also while you watch something, and pauses for games.</p>
            <div>
                <div className={styles['heading']}>
                    <span>Copy</span>
                    {copies !== null && copies.length > 1 ? <Button className={styles['link']} title={'Use another copy'} onClick={() => setPicking(true)}>Change</Button> : null}
                </div>
                {
                    copy !== null ?
                        <div className={styles['copy']}>
                            <div className={styles['file']} title={copy.file}>{copy.file}</div>
                            <div className={styles['small']}>{copy.here ? 'Already downloaded. To use another copy, delete this one in Downloads.' : copy.from}</div>
                        </div>
                        :
                        <div className={styles['small']}>{searching ? 'Looking for copies' : 'No copy found that can be enhanced'}</div>
                }
            </div>
            <div>
                <div className={styles['heading']}>
                    <span>Quality</span>
                    <span className={styles['small']}>Takes about</span>
                </div>
                <div className={styles['options']} role={'radiogroup'} aria-label={'Quality'} onKeyDown={onKeyDown}>
                    {LEVELS.map(({ id, name, gives }) => {
                        const there = levels.find(({ level }) => level === id);
                        return (
                            <Button
                                key={id}
                                className={classnames(styles['option'], { [styles['chosen']]: chosen === id })}
                                role={'radio'}
                                aria-checked={chosen === id}
                                title={`${name}: ${gives}`}
                                data-level={id}
                                onClick={() => choose(id)}
                            >
                                <span className={styles['dot']} />
                                <span className={styles['words']}>
                                    <span className={styles['line']}>
                                        <span className={styles['option-name']}>{name}</span>
                                        {id === DEFAULT_LEVEL && !there ? <span className={styles['small']}>Recommended</span> : null}
                                        <span className={there ? styles['there'] : styles['time']}>{there ? atWhat(there) : time(estimate(id, { seconds, type }, engine.speeds))}</span>
                                    </span>
                                    <span className={styles['small']}>{gives}</span>
                                </span>
                            </Button>
                        );
                    })}
                </div>
            </div>
            <Toggle className={styles['sound']} checked={sound} title={'Clean up the sound'} onClick={() => setOwnSound(!sound)}>
                <span className={styles['words']}>
                    <span className={styles['line']}>
                        <span className={styles['option-name']}>Clean up the sound</span>
                        <span className={styles['time']}>{`+ ${time(estimateSound({ seconds, type }, engine.speeds))}`}</span>
                    </span>
                    <span className={styles['small']}>Less echo and audience, clearer voices, even volume. The original stays as a second track.</span>
                </span>
            </Toggle>
            <p className={styles['small']}>{notes.join(' ')}</p>
            {
                tooOld ?
                    <p>Neo was updated. Quit it and open it again, then this film can be made at more than one quality.</p>
                    :
                    <Button className={classnames(styles['start'], { 'disabled': !possible || starting })} title={newerSound ? 'Clean the sound again' : onlySound ? 'Change the sound' : `Enhance it at the ${levelName(chosen)} level`} disabled={!possible || starting} onClick={start}>
                        {starting ? 'Starting' : newerSound ? 'Clean the sound again' : onlySound ? 'Change the sound' : failed ? 'Try again' : existing !== null ? `${levelName(chosen)} is already in the list` : `Start ${levelName(chosen)}`}
                    </Button>
            }
        </div>
    );
};

EnhanceForm.propTypes = {
    type: PropTypes.string,
    seconds: PropTypes.number,
    engine: PropTypes.object.isRequired,
    levels: PropTypes.array.isRequired,
    copy: PropTypes.shape({ file: PropTypes.string, from: PropTypes.string, size: PropTypes.number, here: PropTypes.bool, stream: PropTypes.object }),
    copies: PropTypes.array,
    searching: PropTypes.bool,
    onCopy: PropTypes.func,
    // Gives false when it couldn't be started.
    onStart: PropTypes.func.isRequired,
};

module.exports = EnhanceForm;

// What AI Enhance is to do with a film: redraw a poor copy or make a clean one
// larger, from which copy, how good, and whether its sound is cleaned, too. In the card on a title's page and in the dialog on
// the Downloads page.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const { default: Toggle } = require('stremio/components/Toggle');
const { formatBytes } = require('stremio/services/downloads/format');
const { LEVELS, DEFAULT_LEVEL, UPSCALE, levelName, mustRestart, canUpscale, usual, estimate, estimateSound, upscaledBytes, aboutText, unfitText, hasWork } = require('stremio/services/remaster/text');
const { describeCopy, is4k, REDRAW, LARGER } = require('stremio/services/remaster/copies');
const styles = require('./styles');

const SHORT = { done: 'Ready', paused: 'Paused', error: 'Stopped' };
const atWhat = (level) => SHORT[level.status] || (hasWork(level) ? `${level.percent}%` : level.status === 'working' ? 'Started' : 'Waiting');
const time = (seconds) => aboutText(seconds).replace('about ', '');

const TASKS = [
    { id: REDRAW, name: 'Redraw it', suits: 'For a cam or poor copy' },
    { id: LARGER, name: 'Upscale to 4K', suits: 'For a clean film' },
];
const LICENSE = 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-software-license-agreement/';

// Up and down go through a list of choices, as everywhere, left and right through those in a row.
const stepOf = (event) => ({ ArrowDown: 1, ArrowUp: -1 }[event.key] || 0);
const sideOf = (event) => ({ ArrowRight: 1, ArrowLeft: -1 }[event.key] || 0);

// The arrow keys choose among these, and the chosen one has the focus.
const chooseWith = (stepIn, choices, chosen, onChoose) => (event) => {
    const step = stepIn(event);
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = choices[Math.min(choices.length - 1, Math.max(0, choices.findIndex(({ id }) => id === chosen) + step))].id;
    onChoose(next);
    const option = event.currentTarget.querySelector(`[data-choice="${next}"]`);
    if (option) option.focus();
};

// What a clean film in 4K takes.
const Facts = ({ takes, bytes }) => (
    <div className={styles['facts']}>
        <div className={styles['line']}>
            <span className={styles['option-name']}>Takes</span>
            <span className={styles['time']}>{takes === null ? 'less than the film lasts' : aboutText(takes)}</span>
        </div>
        <div className={styles['line']}>
            <span className={styles['option-name']}>File size</span>
            <span className={styles['time']}>{`about ${Math.max(1, Math.round(bytes / 1024 ** 3))} GB, more with much grain`}</span>
        </div>
    </div>
);

Facts.propTypes = { takes: PropTypes.number, bytes: PropTypes.number.isRequired };

// How good a poor copy is redrawn. `takes`: how long that is for each, in seconds.
const Qualities = ({ chosen, levels, takes, onChoose }) => (
    <div>
        <div className={styles['heading']}>
            <span>Quality</span>
            <span className={styles['small']}>Takes about</span>
        </div>
        <div className={styles['options']} role={'radiogroup'} aria-label={'Quality'} onKeyDown={chooseWith(stepOf, LEVELS, chosen, onChoose)}>
            {LEVELS.map(({ id, name, gives }) => {
                const there = levels.find(({ level }) => level === id);
                return (
                    <Button
                        key={id}
                        className={classnames(styles['option'], { [styles['chosen']]: chosen === id })}
                        role={'radio'}
                        aria-checked={chosen === id}
                        title={`${name}: ${gives}`}
                        data-choice={id}
                        onClick={() => onChoose(id)}
                    >
                        <span className={styles['dot']} />
                        <span className={styles['words']}>
                            <span className={styles['line']}>
                                <span className={styles['option-name']}>{name}</span>
                                {id === DEFAULT_LEVEL && !there ? <span className={styles['small']}>Recommended</span> : null}
                                <span className={there ? styles['there'] : styles['time']}>{there ? atWhat(there) : time(takes(id))}</span>
                            </span>
                            <span className={styles['small']}>{gives}</span>
                        </span>
                    </Button>
                );
            })}
        </div>
    </div>
);

Qualities.propTypes = { chosen: PropTypes.string.isRequired, levels: PropTypes.array.isRequired, takes: PropTypes.func.isRequired, onChoose: PropTypes.func.isRequired };

/**
 * `levels`: the ones the film has been asked for at already.
 * `task`: what is to be done with it (copies.js), `onTask` changes that.
 * `sharper`: whether there are streams in real 4K.
 * `copy`: the one it is made from, `{ file, from, size, here }`, or null while
 * none is found. `copies`: streams to choose another from, if that is possible.
 * `searching`: more of them may come.
 */
const EnhanceForm = ({ type, seconds, engine, levels, task, onTask, copy, copies, searching, sharper, onCopy, onStart }) => {
    const larger = task === LARGER;
    const free = [DEFAULT_LEVEL, 'best', 'ultra', 'quick'].find((id) => !levels.some(({ level }) => level === id));
    const [quality, setQuality] = React.useState(free || DEFAULT_LEVEL);
    const chosen = larger ? UPSCALE : quality;
    const [ownSound, setOwnSound] = React.useState(null);
    const [picking, setPicking] = React.useState(false);
    const [starting, setStarting] = React.useState(false);
    // What there was when it was started is no answer to what is asked now.
    const existing = levels.find(({ level }) => level === chosen) || null;
    // On, unless this quality was made without: the film's own sound stays there to choose.
    // A clean film's is as good as its picture.
    const sound = larger ? false : ownSound !== null ? ownSound : existing === null || existing.sound;
    const failed = existing !== null && existing.status === 'error';
    const newerSound = existing !== null && existing.newerSound === true && sound;
    const onlySound = existing !== null && !failed && (sound !== existing.sound || newerSound);
    const tooOld = existing === null && (mustRestart(engine, levels) || (larger && !canUpscale(engine)));
    // A stream isn't offered for it in the first place.
    const already = larger && copy !== null && is4k({ description: copy.file });
    const possible = copy !== null && !tooOld && !already && (existing === null || failed || onlySound);
    const start = async () => {
        // The keyboard reaches a button that is switched off, too.
        if (!possible || starting) return;
        setStarting(true);
        if (await onStart(chosen, sound) === false) setStarting(false);
    };
    const choose = (id) => {
        setQuality(id);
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
        needed > 0 ? `${larger ? 'NVIDIA’s upscaler' : 'the AI for this quality'} (${formatBytes(needed)}, once)` : null,
    ].filter(Boolean);
    const takes = (id) => estimate(id, { seconds, type }, engine.speeds);
    const notes = [
        first.length > 0 ? `Neo downloads ${first.join(' and ')} first.` : null,
        newerSound ? 'Neo cleans the sound better by now: voices and noise are even in volume.' : null,
        onlySound && existing.ready ? 'Only the sound is changed. That takes minutes, and the film can be played meanwhile.' : null,
        chosen === 'best' || chosen === 'ultra' ? 'What the copy barely shows, the AI has to guess: a small or blurry face can come out a little different.' : null,
        larger && takes(chosen) === null ? 'Neo measures the exact time on your graphics card first.' :
            `${larger ? 'The time is' : 'Times are'} ${engine.speeds !== null ? 'for your graphics card' : 'rough until Neo has tried your graphics card'}${seconds ? '' : `, for ${usual(type).name}`}.`,
    ].filter(Boolean);
    return (
        <div className={styles['enhance-form']}>
            <div className={styles['tasks']} role={'radiogroup'} aria-label={'What to do'} onKeyDown={chooseWith(sideOf, TASKS, task, onTask)}>
                {TASKS.map(({ id, name, suits }) => (
                    <Button key={id} className={classnames(styles['task'], { [styles['chosen']]: task === id })} role={'radio'} aria-checked={task === id} title={`${name}. ${suits}`} data-choice={id} onClick={() => onTask(id)}>
                        <span className={styles['option-name']}>{name}</span>
                        <span className={styles['small']}>{suits}</span>
                    </Button>
                ))}
            </div>
            <p className={styles['intro']}>
                {larger ?
                    'An AI makes edges and fine detail crisper on a 4K screen and stays true to the film.'
                    :
                    'An AI redraws the film in finer detail.'}
                {' It runs in the background, also while you watch something, and pauses for games.'}
            </p>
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
                        <div className={styles['small']}>{searching ? 'Looking for copies' : larger ? 'No copy found that can be upscaled' : 'No copy found that can be enhanced'}</div>
                }
                {already ? <p className={styles['hint']}>This copy is 4K already.</p> : null}
                {larger && sharper ? <p className={styles['hint']}>There is a real 4K copy in the list of streams. It shows more than any upscaling.</p> : null}
            </div>
            {
                larger ?
                    <Facts takes={takes(chosen)} bytes={upscaledBytes({ seconds, type })} />
                    :
                    <React.Fragment>
                        <Qualities chosen={chosen} levels={levels} takes={takes} onChoose={choose} />
                        <Toggle className={styles['sound']} checked={sound} title={'Clean up the sound'} onClick={() => setOwnSound(!sound)}>
                            <span className={styles['words']}>
                                <span className={styles['line']}>
                                    <span className={styles['option-name']}>Clean up the sound</span>
                                    <span className={styles['time']}>{`+ ${time(estimateSound({ seconds, type }, engine.speeds))}`}</span>
                                </span>
                                <span className={styles['small']}>Less echo and audience, clearer voices, even volume. The original stays as a second track.</span>
                            </span>
                        </Toggle>
                    </React.Fragment>
            }
            <p className={styles['small']}>
                {notes.join(' ')}
                {larger && needed > 0 ? <React.Fragment>{' The upscaler is used under '}<Button className={styles['inside']} title={'NVIDIA’s license agreement'} href={LICENSE} target={'_blank'}>NVIDIA’s license</Button>.</React.Fragment> : null}
            </p>
            {
                tooOld ?
                    <p>{`Neo was updated. Quit it and open it again, then ${larger ? 'it can upscale to 4K' : 'this film can be made at more than one quality'}.`}</p>
                    :
                    <Button className={classnames(styles['start'], { 'disabled': !possible || starting })} title={newerSound ? 'Clean the sound again' : onlySound ? 'Change the sound' : larger ? 'Upscale it to 4K' : `Enhance it at the ${levelName(chosen)} level`} disabled={!possible || starting} onClick={start}>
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
    task: PropTypes.string.isRequired,
    onTask: PropTypes.func.isRequired,
    sharper: PropTypes.bool,
    copy: PropTypes.shape({ file: PropTypes.string, from: PropTypes.string, size: PropTypes.number, here: PropTypes.bool, stream: PropTypes.object }),
    copies: PropTypes.array,
    searching: PropTypes.bool,
    onCopy: PropTypes.func,
    // Gives false when it couldn't be started.
    onStart: PropTypes.func.isRequired,
};

module.exports = EnhanceForm;

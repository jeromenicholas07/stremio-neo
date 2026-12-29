// Picks how a film is remastered: four levels, each with what it gives and how
// long it takes on this PC, and whether its sound is cleaned, too. The first
// time it also says what is downloaded.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Button } = require('stremio/components/Button');
const { default: Toggle } = require('stremio/components/Toggle');
const ModalDialog = require('stremio/components/ModalDialog');
const { formatBytes } = require('stremio/services/downloads/format');
const { LEVELS, DEFAULT_LEVEL, levelName, usual, estimate, estimateSound, aboutText, unfitText } = require('stremio/services/remaster/text');
const styles = require('./styles');

// `remaster`: the one there is, finished or not. `cinema`: the copy's name says
// it was recorded in one, so its sound was, too.
const RemasterDialog = ({ name, type, seconds, engine, remaster, cinema, downloaded, onStart, onClose }) => {
    // As it was when this opened: it may go on meanwhile.
    const [{ level: current, sound: currentSound }] = React.useState(remaster || { level: null, sound: null });
    const [level, setLevel] = React.useState(current || DEFAULT_LEVEL);
    const [sound, setSound] = React.useState(currentSound !== null ? currentSound : cinema === true);
    const [starting, setStarting] = React.useState(false);
    const unfit = unfitText(engine.unfit);
    const known = engine.speeds !== null;
    // Another level begins from the start; of a finished film, the sound can be changed alone.
    const effect = !remaster ? null : level === current ? (remaster.ready && sound !== currentSound ? 'Only the sound is changed. That takes a few minutes, and the film can be played meanwhile.' : null) : remaster.ready ?
        `This replaces the film remastered at ${levelName(current)}. Until it’s done, Play uses the copy as it was.`
        :
        remaster.percent > 0 ? `This starts over: the ${remaster.percent}% done at ${levelName(current)} are lost.` : null;
    const start = React.useCallback(async () => {
        setStarting(true);
        if (await onStart(level, sound) === false) setStarting(false);
    }, [level, sound, onStart]);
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
                    { label: starting ? 'Starting' : 'Start', props: { onClick: start, disabled: starting || level === current && sound === currentSound } },
                ]}
            onCloseRequest={onClose}
        >
            {
                unfit !== null ?
                    <div className={styles['content']}>
                        <p>{unfit}</p>
                        <p className={styles['note']}>AI Enhance still cleans the picture up while it plays.</p>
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
                        <Toggle className={styles['sound']} checked={sound} title={'Clean up the sound'} onClick={() => setSound((on) => !on)}>
                            <span className={styles['words']}>
                                <span className={styles['level-name']}>Clean up the sound</span>
                                <span className={styles['gives']}>For a cinema recording: less echo, hiss and audience, clearer voices. The original stays as a second track.</span>
                            </span>
                            <span className={styles['time']}>{`+ ${aboutText(estimateSound({ seconds, type }, engine.speeds)).replace('about ', '')}`}</span>
                        </Toggle>
                        <ul className={styles['facts']}>
                            {effect !== null ? <li className={styles['effect']}>{effect}</li> : null}
                            {downloaded ? null : <li>The film is downloaded to this PC first.</li>}
                            {
                                engine.setup.needs[level] > 0 ?
                                    <li>{`Neo first downloads the AI for this level: ${formatBytes(engine.setup.needs[level])}, once.`}</li>
                                    :
                                    null
                            }
                            <li>{`Times are ${known ? 'for your graphics card' : 'estimates until Neo has tried your graphics card'}${seconds ? '' : `, for ${usual(type).name}`}.`}</li>
                            <li>You can go on using the PC. It pauses while you watch or play a game, and carries on by itself, also after a restart.</li>
                            <li>What the copy barely shows, the AI has to guess{level === 'best' || level === 'ultra' ? ': a small or blurry face can come out a little different' : ''}.</li>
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
    remaster: PropTypes.object,
    cinema: PropTypes.bool,
    downloaded: PropTypes.bool,
    onStart: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
};

module.exports = RemasterDialog;

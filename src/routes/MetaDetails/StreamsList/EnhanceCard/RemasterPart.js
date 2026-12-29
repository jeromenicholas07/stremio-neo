// The lower half of the AI Enhance card: having the AI redraw the film ahead of
// time, from offering it to playing what came out.

const React = require('react');
const PropTypes = require('prop-types');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const { RemasterDialog, CancelRemasterDialog } = require('stremio/components/RemasterDialog');
const { fromCinema } = require('stremio/services/downloads/rightFile');
const { useRemasterEngine, useRemasterActions, estimate, aboutText, statusText, levelName, isActive, isRemastered, progressOf, hasWork, setupFailed } = require('stremio/services/remaster');
const styles = require('./styles');

// `copyName`: of the file it is about, downloaded or not.
const RemasterPart = ({ title, seconds, download, copyName, onRemaster, onPlay }) => {
    const engine = useRemasterEngine({ watch: true });
    const { pause, resume, remove, setUp } = useRemasterActions();
    const [choosing, setChoosing] = React.useState(false);
    const [cancelling, setCancelling] = React.useState(false);
    const onStart = React.useCallback(async (level, sound) => {
        const started = await onRemaster(level, sound);
        if (started) setChoosing(false);
        return started;
    }, [onRemaster]);
    if (engine === null || engine.unfit === 'no-card') return null;
    const item = download !== null && download.remaster !== null && download.remaster !== undefined ? download : null;
    const film = { seconds, type: title.type };
    const status = item !== null ? item.remaster.status : null;
    // Finished: it plays, also while its sound is being changed.
    const ready = isRemastered(item);
    const downloading = item !== null && item.status !== 'done' && item.size > 0;
    const progress = item === null ? 0 : downloading ? item.received / item.size * 100 : progressOf(item.remaster, engine);
    const cancel = () => {
        setCancelling(false);
        remove(item.id);
    };
    return (
        <div className={styles['remaster']}>
            <div className={styles['remaster-row']}>
                <div className={styles['remaster-words']}>
                    <div className={styles['remaster-name']}>{ready ? 'Remastered' : 'Remaster'}</div>
                    <div className={styles['remaster-status']} data-ready={status === 'done'}>
                        {item === null ?
                            `Better than live: an AI redraws the film ahead of time. Ready in ${aboutText(estimate('standard', film, engine.speeds))}.`
                            :
                            status === 'done' ? `${levelName(item.remaster.level)}. Play uses it by itself.` : statusText(item, engine)}
                    </div>
                </div>
                {
                    ready ?
                        <Button className={styles['play']} title={'Play the remastered film'} onClick={onPlay}>
                            <Icon className={styles['play-icon']} name={'play'} />
                            <span>Play</span>
                        </Button>
                        :
                        item === null ?
                            <Button className={styles['remaster-start']} title={'Choose how good, and see how long it takes'} onClick={() => setChoosing(true)}>Remaster</Button>
                            :
                            null
                }
            </div>
            {
                isActive(item) || status === 'paused' ?
                    <div className={styles['bar']}>
                        <div className={styles['fill']} style={{ width: `${Math.min(100, progress)}%` }} />
                    </div>
                    :
                    null
            }
            {
                item !== null ?
                    <div className={styles['remaster-links']}>
                        {setupFailed(engine) && status === 'waiting' ? <Button className={styles['link']} title={'Install the AI again'} onClick={setUp}>Try again</Button> : null}
                        {isActive(item) ? <Button className={styles['link']} title={'Pause the remaster'} onClick={() => pause(item.id)}>Pause</Button> : null}
                        {status === 'paused' ? <Button className={styles['link']} title={'Go on with the remaster'} onClick={() => resume(item.id)}>Resume</Button> : null}
                        {status === 'error' ? <Button className={styles['link']} title={'Try the remaster again'} onClick={() => resume(item.id)}>Try again</Button> : null}
                        <Button className={styles['link']} title={'Another level, or its sound'} onClick={() => setChoosing(true)}>Change</Button>
                        {status !== 'done' ? <Button className={styles['link']} title={ready ? 'Leave the sound as it was' : 'Stop it. The downloaded film stays.'} onClick={() => (hasWork(item.remaster) ? setCancelling(true) : cancel())}>Cancel</Button> : null}
                    </div>
                    :
                    null
            }
            {
                choosing ?
                    <RemasterDialog
                        name={title.name || 'this film'}
                        type={title.type}
                        seconds={seconds}
                        engine={engine}
                        remaster={item !== null ? item.remaster : null}
                        cinema={fromCinema(copyName)}
                        downloaded={download !== null && download.status === 'done'}
                        onStart={onStart}
                        onClose={() => setChoosing(false)}
                    />
                    :
                    null
            }
            {cancelling && item !== null ? <CancelRemasterDialog percent={item.remaster.percent} onCancel={cancel} onClose={() => setCancelling(false)} /> : null}
        </div>
    );
};

RemasterPart.propTypes = {
    title: PropTypes.object.isRequired,
    seconds: PropTypes.number,
    download: PropTypes.object,
    copyName: PropTypes.string,
    onRemaster: PropTypes.func.isRequired,
    onPlay: PropTypes.func.isRequired,
};

module.exports = RemasterPart;

// Everything downloaded of one title: a line for each film or episode, and
// below it one for each quality level of AI Enhance.

const React = require('react');
const PropTypes = require('prop-types');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button, Image } = require('stremio/components');
const ActionButton = require('stremio/components/ActionButton');
const EnhancedRow = require('stremio/components/EnhancedRow');
const MediaRow = require('stremio/components/MediaRow');
const { formatBytes, episodeLabel, percentOf, statusText } = require('stremio/services/downloads');
const { levelsOf } = require('stremio/services/remaster');
const bytesOf = require('./bytesOf');
const styles = require('./styles');

const RUNNING = ['downloading', 'queued', 'waiting', 'needs-stream'];

const DownloadRows = React.memo(({ item, engine, onPlay, onAct, onDelete, onEnhance }) => {
    const done = item.status === 'done' && !item.missing;
    const lost = item.status === 'done' && item.missing === 'file';
    const label = episodeLabel(item);
    const size = item.size || item.stream.videoSize;
    return (
        <React.Fragment>
            <MediaRow
                className={styles['row']}
                label={label || 'Original'}
                title={label ? item.title || item.name : item.sourceName || item.stream.filename || item.fileName}
                tags={[item.watchedAt ? 'Watched' : null, item.auto ? 'Automatic' : null].filter(Boolean)}
                status={statusText(item)}
                tone={done ? 'ready' : item.status === 'error' || item.status === 'waiting' || item.missing ? 'problem' : undefined}
                aside={!size ? undefined : item.status === 'done' ? formatBytes(size) : `${formatBytes(item.received)} of ${formatBytes(size)}`}
                percent={item.status !== 'done' && !(item.status === 'error' && item.received === 0) ? percentOf(item) : undefined}
                playTitle={label ? `Play ${label}` : 'Play the original'}
                onPlay={done ? () => onPlay(item, item.playOriginal || item.play) : undefined}
            >
                {done && engine !== null && engine.unfit === null ? <ActionButton title={'AI Enhance'} icon={'enhance'} onClick={() => onEnhance(item)} /> : null}
                {RUNNING.includes(item.status) ? <ActionButton title={'Pause'} icon={'pause'} onClick={() => onAct([item], 'pause')} /> : null}
                {item.status === 'paused' ? <ActionButton title={'Resume'} icon={'play'} onClick={() => onAct([item], 'resume')} /> : null}
                {item.status === 'error' || lost ? <ActionButton title={lost ? 'Download again' : 'Try again'} icon={'reset'} onClick={() => onAct([item], 'resume')} /> : null}
                {done ? <ActionButton title={'Show in folder'} icon={'folder'} onClick={() => onAct([item], 'open')} /> : null}
                <ActionButton title={'Delete'} icon={'bin'} onClick={() => onDelete([item])} />
            </MediaRow>
            {engine !== null ? levelsOf(item).map((level) => <EnhancedRow key={level.level} className={styles['row']} item={item} level={level} engine={engine} onPlay={() => onPlay(item, level.play)} />) : null}
        </React.Fragment>
    );
});

DownloadRows.displayName = 'DownloadRows';
DownloadRows.propTypes = { item: PropTypes.object, engine: PropTypes.object, onPlay: PropTypes.func, onAct: PropTypes.func, onDelete: PropTypes.func, onEnhance: PropTypes.func };

const DownloadGroup = ({ entries, engine, onPlay, onAct, onDelete, onEnhance }) => {
    const [first] = entries;
    const ready = entries.filter((item) => item.status === 'done' && !item.missing).length;
    const running = entries.filter((item) => RUNNING.includes(item.status));
    const paused = entries.filter((item) => item.status === 'paused');
    const bytes = entries.reduce((total, item) => total + bytesOf(item), 0);
    const title = `#/detail/${encodeURIComponent(first.type)}/${encodeURIComponent(first.metaId)}`;
    // `info`: the list of streams, without Auto-Pick starting one.
    const page = first.type === 'movie' ? `${title}/${encodeURIComponent(first.videoId)}?info=1` : title;
    return (
        <section className={styles['group']}>
            <Button className={styles['poster']} title={`Open ${first.name}`} tabIndex={-1} href={page}>
                <Image
                    className={styles['poster-image']}
                    src={first.poster || ''}
                    alt={' '}
                    renderFallback={() => <Icon className={styles['poster-fallback']} name={'download'} />}
                />
            </Button>
            <div className={styles['group-content']}>
                <div className={styles['group-header']}>
                    <Button className={styles['group-name']} title={`Open ${first.name}`} href={page}>{first.name}</Button>
                    <div className={styles['group-info']}>
                        {[entries.length > 1 ? `${ready} of ${entries.length} ready` : null, bytes > 0 ? formatBytes(bytes) : null].filter(Boolean).join(', ')}
                    </div>
                    {
                        entries.length > 1 ?
                            <div className={styles['group-actions']}>
                                {
                                    running.length > 0 ?
                                        <Button className={styles['link']} title={'Pause all'} onClick={() => onAct(running, 'pause')}>Pause all</Button>
                                        :
                                        paused.length > 0 ?
                                            <Button className={styles['link']} title={'Resume all'} onClick={() => onAct(paused, 'resume')}>Resume all</Button>
                                            :
                                            null
                                }
                                <Button className={styles['link']} title={'Delete all'} onClick={() => onDelete(entries)}>Delete all</Button>
                            </div>
                            :
                            null
                    }
                </div>
                {entries.map((item) => <DownloadRows key={item.id} item={item} engine={engine} onPlay={onPlay} onAct={onAct} onDelete={onDelete} onEnhance={onEnhance} />)}
            </div>
        </section>
    );
};

DownloadGroup.propTypes = { entries: PropTypes.array.isRequired, engine: PropTypes.object, onPlay: PropTypes.func.isRequired, onAct: PropTypes.func.isRequired, onDelete: PropTypes.func.isRequired, onEnhance: PropTypes.func.isRequired };

module.exports = DownloadGroup;

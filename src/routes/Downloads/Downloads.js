// The Downloads page: what is on this PC and on its way, grouped by show.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { useToast } = require('stremio/common');
const { useServices } = require('stremio/services');
const { useRouteFocused } = require('stremio-router');
const { Button, Image, MainNavBars, ModalDialog } = require('stremio/components');
const {
    downloads, useDownloads, useAutoStatus, removeDownload, playerLink, formatBytes, episodeLabel, percentOf, statusText, autoStatusText, reasonText, GB,
} = require('stremio/services/downloads');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { enhanceQueue, useEnhanceQueue, playRequest } = require('stremio/services/enhance');
const { setEnhanced } = require('stremio/services/enhance/settings');
const { statusText: enhanceText, percentOf: enhancePercent, currentCopy, isReady } = require('stremio/services/enhance/status');
const { RemasterDialog, CancelRemasterDialog } = require('stremio/components/RemasterDialog');
const { fromCinema } = require('stremio/services/downloads/rightFile');
const { useRemasterEngine, useRemasterActions, statusText: remasterText, levelName, progressOf, hasWork, setupFailed, isRemastered, isActive } = require('stremio/services/remaster');
const styles = require('./styles');

const LIMITS_GB = [10, 25, 50, 100, 200, 500, 1000, 2000];
const RUNNING = ['downloading', 'queued', 'waiting', 'needs-stream'];

// The icon set has no pause or folder.
const PauseIcon = () => (
    <svg className={styles['icon']} viewBox={'0 0 24 24'}>
        <path fill={'currentColor'} d={'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z'} />
    </svg>
);
const FolderIcon = () => (
    <svg className={styles['icon']} viewBox={'0 0 24 24'}>
        <path fill={'currentColor'} d={'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z'} />
    </svg>
);

const Action = ({ title, icon, onClick, children }) => (
    <Button className={styles['action']} title={title} aria-label={title} onClick={onClick}>
        {icon ? <Icon className={styles['icon']} name={icon} /> : children}
    </Button>
);

Action.propTypes = { title: PropTypes.string, icon: PropTypes.string, onClick: PropTypes.func, children: PropTypes.node };

// How far the AI is with one film, below its row.
const RemasterLine = ({ item, engine, onAct }) => {
    const { setUp } = useRemasterActions();
    const [cancelling, setCancelling] = React.useState(false);
    const { status, percent, ready } = item.remaster;
    const text = remasterText(item, engine);
    const cancel = () => {
        setCancelling(false);
        onAct(item, 'remaster-remove');
    };
    return (
        <div className={classnames(styles['row'], styles['remaster'])}>
            <EnhanceIcon className={styles['remaster-wand']} />
            <div className={styles['remaster-main']}>
                <div className={classnames(styles['row-status'], { [styles['problem']]: status === 'error' })}>{text}</div>
                <div className={styles['bar']}>
                    <div className={styles['fill']} style={{ width: `${progressOf(item.remaster, engine)}%` }} />
                </div>
            </div>
            <div className={styles['actions']}>
                {setupFailed(engine) && status === 'waiting' ? <Action title={'Install the AI again'} icon={'reset'} onClick={setUp} /> : null}
                {isActive(item) ? <Action title={'Pause the remaster'} onClick={() => onAct(item, 'remaster-pause')}><PauseIcon /></Action> : null}
                {status === 'paused' ? <Action title={'Go on with the remaster'} icon={'play'} onClick={() => onAct(item, 'remaster-resume')} /> : null}
                {status === 'error' ? <Action title={'Try the remaster again'} icon={'reset'} onClick={() => onAct(item, 'remaster-resume')} /> : null}
                <Action title={ready ? 'Leave the sound as it was' : 'Cancel the remaster. The film stays.'} icon={'close'} onClick={() => (hasWork(item.remaster) ? setCancelling(true) : cancel())} />
            </div>
            {cancelling ? <CancelRemasterDialog percent={percent} onCancel={cancel} onClose={() => setCancelling(false)} /> : null}
        </div>
    );
};

RemasterLine.propTypes = { item: PropTypes.object, engine: PropTypes.object, onAct: PropTypes.func };

// What a finished one takes on this PC, with what was remastered beside it.
const takes = (item) => (item.size || item.stream.videoSize || 0) + (isRemastered(item) ? item.remaster.size : 0);

const DownloadRow = React.memo(({ item, engine, onPlay, onAct, onDelete, onRemaster }) => {
    const done = item.status === 'done' && !item.missing;
    const remastered = isRemastered(item);
    const lost = item.status === 'done' && item.missing === 'file';
    const label = episodeLabel(item);
    const name = [label, item.title || (label ? null : item.name)].filter(Boolean).join(' · ');
    const size = item.size || item.stream.videoSize;
    const problem = item.status === 'error' || item.status === 'waiting' || Boolean(item.missing);
    const row = (
        <div className={styles['row']}>
            <Button
                className={classnames(styles['row-main'], { [styles['playable']]: done })}
                title={done ? `Play ${name}` : name}
                tabIndex={done ? 0 : -1}
                onClick={done ? () => onPlay(item) : undefined}
            >
                <div className={styles['row-title']}>
                    <span className={styles['row-name']}>{name}</span>
                    {item.watchedAt ? <span className={styles['tag']}>Watched</span> : null}
                    {item.auto ? <span className={styles['tag']}>Automatic</span> : null}
                    {remastered ? <span className={classnames(styles['tag'], styles['remastered'])}>{`Remastered, ${levelName(item.remaster.level)}`}</span> : null}
                </div>
                <div className={classnames(styles['row-status'], { [styles['ready']]: done, [styles['problem']]: problem })}>
                    {statusText(item)}
                    {
                        size ?
                            <span className={styles['row-size']}>
                                {item.status === 'done' ? formatBytes(takes(item)) : `${formatBytes(item.received)} of ${formatBytes(size)}`}
                            </span>
                            :
                            null
                    }
                </div>
                {
                    item.status !== 'done' ?
                        <div className={styles['bar']}>
                            <div className={styles['fill']} style={{ width: `${percentOf(item)}%` }} />
                        </div>
                        :
                        null
                }
            </Button>
            <div className={styles['actions']}>
                {done ? <Action title={remastered ? 'Play the remastered film' : 'Play'} icon={'play'} onClick={() => onPlay(item)} /> : null}
                {remastered ? <Button className={styles['link']} title={'Play the film as it was downloaded'} onClick={() => onPlay(item, true)}>Original</Button> : null}
                {done && engine !== null && engine.unfit === null && (!item.remaster || item.remaster.status === 'done') ? <Action title={remastered ? 'Remaster it at another level, or change its sound' : 'Remaster: have an AI redraw it, in real detail'} onClick={() => onRemaster(item)}><EnhanceIcon className={styles['icon']} /></Action> : null}
                {RUNNING.includes(item.status) ? <Action title={'Pause'} onClick={() => onAct(item, 'pause')}><PauseIcon /></Action> : null}
                {item.status === 'paused' ? <Action title={'Resume'} icon={'download'} onClick={() => onAct(item, 'resume')} /> : null}
                {item.status === 'error' || lost ? <Action title={lost ? 'Download again' : 'Try again'} icon={'reset'} onClick={() => onAct(item, 'resume')} /> : null}
                {done ? <Action title={'Show in folder'} onClick={() => onAct(item, 'open')}><FolderIcon /></Action> : null}
                <Action title={'Delete'} icon={'bin'} onClick={() => onDelete([item])} />
            </div>
        </div>
    );
    if (!item.remaster || item.remaster.status === 'done' || engine === null) return row;
    return (
        <React.Fragment>
            {row}
            <RemasterLine item={item} engine={engine} onAct={onAct} />
        </React.Fragment>
    );
});

DownloadRow.displayName = 'DownloadRow';
DownloadRow.propTypes = { item: PropTypes.object, engine: PropTypes.object, onPlay: PropTypes.func, onAct: PropTypes.func, onDelete: PropTypes.func, onRemaster: PropTypes.func };

// Everything downloaded of one title.
const DownloadGroup = ({ entries, engine, onPlay, onAct, onActAll, onDelete, onRemaster }) => {
    const [first] = entries;
    const ready = entries.filter((item) => item.status === 'done' && !item.missing).length;
    const running = entries.filter((item) => RUNNING.includes(item.status));
    const paused = entries.filter((item) => item.status === 'paused');
    const bytes = entries.reduce((total, item) => total + takes(item), 0);
    const page = `#/detail/${encodeURIComponent(first.type)}/${encodeURIComponent(first.metaId)}`;
    return (
        <div className={styles['group']}>
            <Button className={styles['poster']} title={first.name} href={first.type === 'movie' ? `${page}/${encodeURIComponent(first.videoId)}?info=1` : page}>
                <Image
                    className={styles['poster-image']}
                    src={first.poster || ''}
                    alt={' '}
                    renderFallback={() => <Icon className={styles['poster-fallback']} name={'download'} />}
                />
            </Button>
            <div className={styles['group-content']}>
                <div className={styles['group-header']}>
                    <div className={styles['group-name']}>{first.name}</div>
                    <div className={styles['group-info']}>
                        {[entries.length > 1 ? `${ready} of ${entries.length} ready` : null, bytes > 0 ? formatBytes(bytes) : null].filter(Boolean).join(' · ')}
                    </div>
                    {
                        entries.length > 1 ?
                            <div className={styles['group-actions']}>
                                {
                                    running.length > 0 ?
                                        <Button className={styles['link']} title={'Pause all'} onClick={() => onActAll(running, 'pause')}>Pause all</Button>
                                        :
                                        paused.length > 0 ?
                                            <Button className={styles['link']} title={'Resume all'} onClick={() => onActAll(paused, 'resume')}>Resume all</Button>
                                            :
                                            null
                                }
                                <Button className={styles['link']} title={'Delete all'} onClick={() => onDelete(entries)}>Delete all</Button>
                            </div>
                            :
                            null
                    }
                </div>
                {entries.map((item) => <DownloadRow key={item.id} item={item} engine={engine} onPlay={onPlay} onAct={onAct} onDelete={onDelete} onRemaster={onRemaster} />)}
            </div>
        </div>
    );
};

DownloadGroup.propTypes = { entries: PropTypes.array, engine: PropTypes.object, onRemaster: PropTypes.func, onPlay: PropTypes.func, onAct: PropTypes.func, onActAll: PropTypes.func, onDelete: PropTypes.func };

const Storage = ({ state, attempt }) => {
    const { removeAi } = useRemasterActions();
    const [removing, setRemoving] = React.useState(false);
    const ai = state.remaster && state.remaster.setup.takes > 0 && !state.remaster.setup.running ? state.remaster.setup : null;
    const { limitBytes } = state.settings;
    const limits = Array.from(new Set(LIMITS_GB.map((size) => size * GB).concat(limitBytes))).sort((a, b) => a - b);
    const setLimit = (event) => {
        const value = Number(event.target.value);
        attempt(() => downloads.setSettings({ limitBytes: value }));
    };
    const share = (bytes) => ({ width: `${limitBytes > 0 ? Math.min(100, bytes / limitBytes * 100) : 100}%` });
    return (
        <div className={styles['storage']}>
            <div className={styles['storage-text']}>
                <span>{`${formatBytes(state.usedBytes)} used of`}</span>
                <select className={styles['select']} title={'Space downloads may use'} value={limitBytes} onChange={setLimit}>
                    {limits.map((bytes) => <option key={bytes} value={bytes}>{formatBytes(bytes)}</option>)}
                </select>
                <span className={styles['storage-free']}>
                    {state.freeBytes !== null ? `${formatBytes(state.freeBytes)} free on the drive` : 'The drive isn’t connected'}
                </span>
            </div>
            <div className={styles['meter']}>
                <div className={styles['reserved']} style={share(state.committedBytes)} />
                <div className={styles['used']} style={share(state.usedBytes)} />
            </div>
            <div className={styles['folder']}>
                <span className={styles['folder-path']} title={state.folder}>{state.folder}</span>
                <Button className={styles['link']} title={'Choose where new downloads go'} onClick={() => attempt(() => downloads.chooseFolder())}>Change folder</Button>
            </div>
            {
                ai !== null ?
                    <div className={styles['folder']}>
                        <span className={styles['folder-path']}>{`Remaster’s AI takes about ${formatBytes(ai.takes)} more, on the Windows drive`}</span>
                        <Button className={styles['link']} title={'Remove the AI from this PC. Remastered films stay.'} onClick={() => setRemoving(true)}>Remove</Button>
                    </div>
                    :
                    null
            }
            {
                removing ?
                    <ModalDialog
                        title={'Remove Remaster’s AI?'}
                        buttons={[
                            { label: 'Keep', className: styles['keep'], props: { onClick: () => setRemoving(false) } },
                            { label: 'Remove', props: { onClick: () => { setRemoving(false); removeAi(); } } },
                        ]}
                        onCloseRequest={() => setRemoving(false)}
                    >
                        <div className={styles['dialog-text']}>Remastered films stay and play as before. A remaster that isn’t finished is cancelled. To remaster again, the AI is downloaded again.</div>
                    </ModalDialog>
                    :
                    null
            }
            {state.recovered ? <div className={styles['notice']}>The list of downloads was damaged, so an earlier copy was restored.</div> : null}
            {
                state.torrentsWork === false ?
                    <div className={styles['notice']}>Stremio’s streaming server changed, so torrents can’t be downloaded for now. Direct links still work.</div>
                    :
                    null
            }
        </div>
    );
};

Storage.propTypes = { state: PropTypes.object, attempt: PropTypes.func };

// Automatic downloads: whether they are on, and how far they are.
const Automatic = ({ state, attempt }) => {
    const { shell } = useServices();
    const status = useAutoStatus();
    const on = state.settings.autoEnabled;
    const toggle = () => attempt(() => downloads.setSettings({ autoEnabled: !on }));
    return (
        <div className={styles['automatic']}>
            <div className={styles['automatic-text']}>
                <div className={styles['automatic-title']}>Automatic Downloads</div>
                <div className={styles['automatic-status']}>
                    {on ? (shell.active ? autoStatusText(status, state.items) : 'On. The Neo app looks after them while it’s open.') : 'Off. Turned on, Neo keeps what you’re watching on this PC, with the next episodes, starting at the top of Continue Watching.'}
                </div>
                {
                    on && status !== null && status.leftOut > 0 ?
                        <div className={styles['automatic-status']}>
                            {`Left out: ${status.leftOut} title${status.leftOut === 1 ? '' : 's'} you haven’t watched for a month or only opened. Watch one and it’s included again.`}
                        </div>
                        :
                        null
                }
            </div>
            <Button className={classnames(styles['switch'], { [styles['on']]: on })} title={on ? 'Stop automatic downloads. What’s already here stays.' : 'Turn automatic downloads on'} aria-pressed={on} onClick={toggle}>
                {on ? 'ON' : 'OFF'}
            </Button>
        </div>
    );
};

Automatic.propTypes = { state: PropTypes.object, attempt: PropTypes.func };

// "AI Enhance": the titles it is on for, and how far their copies are. They
// are looked at one title at a time, from the top. Remastered ones are below,
// with the other films on this PC.
const Enhance = ({ downloaded }) => {
    const { items: all, held } = useEnhanceQueue();
    const items = all.filter((item) => !downloaded.some((other) => other.type === item.type && other.videoId === item.videoId && isRemastered(other)));
    if (items.length === 0) return null;
    return (
        <div className={styles['enhance']}>
            <div className={styles['enhance-header']}>
                <EnhanceIcon className={styles['enhance-wand']} />
                <span className={styles['enhance-title']}>AI Enhance</span>
                <span className={styles['enhance-info']}>Prepared in the background, one title at a time</span>
            </div>
            {items.map((item) => <EnhanceRow key={item.id} item={item} held={held} />)}
        </div>
    );
};

Enhance.propTypes = { downloaded: PropTypes.array };

const EnhanceRow = ({ item, held }) => {
    const name = [item.name, episodeLabel(item), item.title].filter(Boolean).join(' · ') || 'A title';
    const copy = currentCopy(item);
    const ready = isReady(item);
    // `info`: the list, without Auto-Pick starting something else.
    const page = `#/detail/${[item.type, item.metaId, item.videoId].map(encodeURIComponent).join('/')}?info=1`;
    const play = () => {
        playRequest.ask(item);
        window.location = page;
    };
    return (
        <div className={styles['row']}>
            <Image
                className={styles['enhance-poster']}
                src={item.poster || ''}
                alt={' '}
                renderFallback={() => <div className={styles['enhance-poster']}><EnhanceIcon className={styles['enhance-poster-wand']} /></div>}
            />
            <Button className={classnames(styles['row-main'], styles['playable'])} title={ready ? `Play ${name} enhanced` : `Open ${name}`} href={ready ? undefined : page} onClick={ready ? play : undefined}>
                <div className={styles['row-title']}>
                    <span className={styles['row-name']}>{name}</span>
                </div>
                {
                    copy !== null ?
                        <div className={styles['enhance-copy']} title={`${copy.name}\n${copy.detail}`}>{copy.detail || copy.name}</div>
                        :
                        null
                }
                <div className={classnames(styles['row-status'], { [styles['ready']]: ready })}>
                    {enhanceText(item, held)}
                </div>
                {
                    !ready && (item.status === 'finding' || item.status === 'reading') ?
                        <div className={styles['bar']}>
                            <div className={styles['fill']} style={{ width: `${enhancePercent(item)}%` }} />
                        </div>
                        :
                        null
                }
            </Button>
            <div className={styles['actions']}>
                <Button className={classnames(styles['enhance-play'], { [styles['ready']]: ready })} title={ready ? 'Play this copy enhanced' : 'Play it now. It adjusts in the first minutes.'} onClick={play}>
                    <Icon className={styles['icon']} name={'play'} />
                    <span>{ready ? 'Play' : 'Play now'}</span>
                </Button>
                <Button className={styles['link']} title={'Choose another copy of it'} href={page}>Change copy</Button>
                {item.status === 'failed' || item.status === 'later' ? <Action title={'Look again'} icon={'reset'} onClick={() => enhanceQueue.retry(item.id)} /> : null}
                <Action title={`Turn AI Enhance off for ${item.name || 'this title'}`} icon={'close'} onClick={() => setEnhanced(item.metaId, false)} />
            </div>
        </div>
    );
};

EnhanceRow.propTypes = { item: PropTypes.object, held: PropTypes.bool };

const Downloads = () => {
    const toast = useToast();
    // Stays loaded under a title page or the player.
    const { phase, state } = useDownloads({ watch: useRouteFocused() });
    const [deleting, setDeleting] = React.useState(null);

    const attempt = React.useCallback(async (action) => {
        try {
            await action();
        } catch (error) {
            toast.show({ type: 'error', title: 'That didn’t work', message: reasonText(error.code), timeout: 5000 });
        }
    }, [toast]);

    const onAct = React.useCallback((item, action) => attempt(() => downloads.act(item.id, action)), [attempt]);
    const onActAll = React.useCallback((items, action) => attempt(async () => {
        for (const item of items) await downloads.act(item.id, action);
    }), [attempt]);
    const onPlay = React.useCallback((item, original) => attempt(async () => {
        window.location = await playerLink(original === true ? { ...item, play: item.playOriginal } : item, downloads.get().state.offlineUrl);
    }), [attempt]);
    const engine = useRemasterEngine();
    const { start: startRemaster } = useRemasterActions();
    const [remastering, setRemastering] = React.useState(null);
    const onStartRemaster = React.useCallback(async (level, sound) => {
        const started = await startRemaster(remastering.id, level, sound);
        if (started) setRemastering(null);
        return started;
    }, [remastering, startRemaster]);
    const deleteNow = React.useCallback((items) => attempt(async () => {
        setDeleting(null);
        for (const item of items) await removeDownload(item);
    }), [attempt]);
    // Nothing is lost by dropping one that hasn't started.
    const onDelete = React.useCallback((items) => {
        if (items.some((item) => item.received > 0)) setDeleting(items);
        else deleteNow(items);
    }, [deleteNow]);

    const onlyRemaster = deleting !== null && deleting.length === 1 && isRemastered(deleting[0]) && deleting[0].remaster.status === 'done';

    const items = state ? state.items : null;
    const automatic = useAutoStatus();
    // What the person downloaded themselves, newest title first, then the
    // automatic ones in the order of Continue Watching; a show's episodes in
    // order.
    const groups = React.useMemo(() => {
        const byTitle = new Map();
        const places = new Map((automatic ? automatic.videoIds : []).map((videoId, index) => [videoId, index]));
        (items || []).forEach((item) => {
            const key = `${item.type}:${item.metaId}`;
            byTitle.set(key, (byTitle.get(key) || []).concat(item));
        });
        return Array.from(byTitle.entries()).map(([key, entries]) => ({
            key,
            entries: entries.sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0)),
            newest: Math.max(...entries.map((item) => item.addedAt)),
            place: entries.every((item) => item.auto) ? Math.min(...entries.map((item) => places.has(item.videoId) ? places.get(item.videoId) : places.size)) : -1,
        })).sort((a, b) => a.place - b.place || b.newest - a.newest);
    }, [items, automatic]);

    return (
        <MainNavBars className={styles['downloads-container']} route={'downloads'}>
            <div className={styles['downloads-content']} data-scroll-container>
                <h1 className={styles['page-title']}>Downloads</h1>
                {phase === 'ready' ? <Storage state={state} attempt={attempt} /> : null}
                {phase === 'ready' ? <Automatic state={state} attempt={attempt} /> : null}
                <Enhance downloaded={items || []} />
                {groups.map(({ key, entries }) => <DownloadGroup key={key} entries={entries} engine={engine} onPlay={onPlay} onAct={onAct} onActAll={onActAll} onDelete={onDelete} onRemaster={setRemastering} />)}
                {
                    phase === 'ready' && groups.length === 0 ?
                        <div className={styles['empty']}>
                            <p className={styles['empty-title']}>Nothing downloaded yet</p>
                            <p>Open a film or show and press the download button on a stream, an episode or a whole season. It then plays from here without internet.</p>
                        </div>
                        :
                        phase === 'off' ?
                            <div className={styles['empty']}>
                                <p className={styles['empty-title']}>Downloads aren’t available here</p>
                                <p>They need Stremio Neo for Windows, version 2.3 or newer.</p>
                            </div>
                            :
                            phase === 'unknown' ?
                                <div className={styles['empty']}>Starting downloads…</div>
                                :
                                null
                }
            </div>
            {
                remastering !== null && engine !== null ?
                    <RemasterDialog
                        name={[remastering.name, episodeLabel(remastering)].filter(Boolean).join(' ')}
                        type={remastering.type}
                        seconds={null}
                        engine={engine}
                        remaster={remastering.remaster}
                        cinema={fromCinema(remastering.sourceName || remastering.stream.filename)}
                        downloaded={true}
                        onStart={onStartRemaster}
                        onClose={() => setRemastering(null)}
                    />
                    :
                    null
            }
            {
                deleting !== null ?
                    <ModalDialog
                        title={deleting.length > 1 ? `Delete ${deleting.length} downloads of ${deleting[0].name}?` : `Delete ${[deleting[0].name, episodeLabel(deleting[0])].filter(Boolean).join(' ')}?`}
                        buttons={[
                            { label: 'Keep', className: styles['keep'], props: { onClick: () => setDeleting(null) } },
                            ...(onlyRemaster ? [{ label: 'Remaster only', className: styles['keep'], props: { onClick: () => { setDeleting(null); onAct(deleting[0], 'remaster-remove'); } } }] : []),
                            { label: onlyRemaster ? 'Delete both' : 'Delete', props: { onClick: () => deleteNow(deleting) } },
                        ]}
                        onCloseRequest={() => setDeleting(null)}
                    >
                        <div className={classnames(styles['dialog-text'], { [styles['three-buttons']]: onlyRemaster })}>
                            {`This removes ${formatBytes(deleting.reduce((total, item) => total + item.received + (isRemastered(item) ? item.remaster.size : 0), 0))} from this PC${deleting.some(isRemastered) ? ', with what was remastered. You can download it again, but remastering takes hours.' : '. You can download it again later.'}`}
                            {deleting.some((item) => item.remaster && hasWork(item.remaster)) ? ' The remaster under way is cancelled.' : null}
                            {onlyRemaster ? ` The remaster alone takes ${formatBytes(deleting[0].remaster.size)}.` : null}
                        </div>
                    </ModalDialog>
                    :
                    null
            }
        </MainNavBars>
    );
};

module.exports = Downloads;

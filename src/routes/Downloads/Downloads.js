// The Downloads page: the films and shows on this PC and on their way, with
// their enhanced versions, and beside them what downloads may use.

const React = require('react');
const { useToast } = require('stremio/common');
const { useRouteFocused } = require('stremio-router');
const { MainNavBars } = require('stremio/components');
const ConfirmDialog = require('stremio/components/ConfirmDialog');
const { downloads, useDownloads, useAutoStatus, removeDownload, playerLink, formatBytes, episodeLabel, reasonText } = require('stremio/services/downloads');
const { useRemasterEngine, levelsOf, hasWork } = require('stremio/services/remaster');
const DownloadGroup = require('./DownloadGroup');
const EnhanceDialog = require('./EnhanceDialog');
const Settings = require('./Settings');
const bytesOf = require('./bytesOf');
const styles = require('./styles');

const Downloads = () => {
    const toast = useToast();
    // Stays loaded under a title page or the player.
    const { phase, state } = useDownloads({ watch: useRouteFocused() });
    const engine = useRemasterEngine();
    const automatic = useAutoStatus();
    const [deleting, setDeleting] = React.useState(null);
    // The download AI Enhance is open for, by its id: it changes meanwhile.
    const [enhancing, setEnhancing] = React.useState(null);

    const attempt = React.useCallback(async (action) => {
        try {
            await action();
        } catch (error) {
            toast.show({ type: 'error', title: 'That didn’t work', message: reasonText(error.code), timeout: 5000 });
        }
    }, [toast]);

    const onAct = React.useCallback((items, action) => attempt(async () => {
        for (const item of items) await downloads.act(item.id, action);
    }), [attempt]);
    // `play`: the stream of one of its copies.
    const onPlay = React.useCallback((item, play) => attempt(async () => {
        window.location = await playerLink({ ...item, play }, downloads.get().state.offlineUrl);
    }), [attempt]);
    const onEnhance = React.useCallback((item) => setEnhancing(item.id), []);
    const closeEnhance = React.useCallback(() => setEnhancing(null), []);
    const deleteNow = React.useCallback((items) => attempt(async () => {
        setDeleting(null);
        for (const item of items) await removeDownload(item);
    }), [attempt]);
    // Nothing is lost by dropping one that hasn't started.
    const onDelete = React.useCallback((items) => {
        if (items.some((item) => item.received > 0)) setDeleting(items);
        else deleteNow(items);
    }, [deleteNow]);

    const items = state ? state.items : null;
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

    const open = enhancing !== null && items !== null ? items.find(({ id }) => id === enhancing) || null : null;
    const lost = deleting === null ? [] : deleting.flatMap(levelsOf);
    return (
        <MainNavBars className={styles['downloads-container']} route={'downloads'}>
            <div className={styles['downloads-content']} data-scroll-container>
                <h1 className={styles['page-title']}>Downloads</h1>
                {
                    phase === 'ready' ?
                        <div className={styles['columns']}>
                            <div className={styles['titles']}>
                                {
                                    groups.length > 0 ?
                                        groups.map(({ key, entries }) => (
                                            <DownloadGroup key={key} entries={entries} engine={engine} onPlay={onPlay} onAct={onAct} onDelete={onDelete} onEnhance={onEnhance} />
                                        ))
                                        :
                                        <div className={styles['message']}>
                                            <p className={styles['message-title']}>Nothing downloaded yet</p>
                                            <p>Open a film or show and press the download button on a stream, an episode or a whole season. It then plays from here without internet.</p>
                                        </div>
                                }
                            </div>
                            <Settings state={state} attempt={attempt} />
                        </div>
                        :
                        <div className={styles['message']}>
                            <p className={styles['message-title']}>{phase === 'off' ? 'Downloads aren’t available here' : 'Starting downloads'}</p>
                            {phase === 'off' ? <p>They need Stremio Neo for Windows, version 2.3 or newer.</p> : null}
                        </div>
                }
            </div>
            {open !== null && engine !== null ? <EnhanceDialog item={open} engine={engine} onClose={closeEnhance} /> : null}
            {
                deleting !== null ?
                    <ConfirmDialog
                        title={deleting.length > 1 ? `Delete ${deleting.length} downloads of ${deleting[0].name}?` : `Delete ${[deleting[0].name, episodeLabel(deleting[0])].filter(Boolean).join(' ')}?`}
                        confirm={'Delete'}
                        onConfirm={() => deleteNow(deleting)}
                        onClose={() => setDeleting(null)}
                    >
                        {`This removes ${formatBytes(deleting.reduce((total, item) => total + bytesOf(item), 0))} from this PC. `}
                        {
                            lost.some(({ ready }) => ready) ?
                                'Its enhanced versions go, too: making them again takes hours. To delete only one of those, use its own line.'
                                :
                                lost.some(hasWork) ?
                                    'The enhancing under way is cancelled.'
                                    :
                                    'You can download it again later.'
                        }
                    </ConfirmDialog>
                    :
                    null
            }
        </MainNavBars>
    );
};

module.exports = Downloads;

// "Download season": finds a stream for every episode, shows what it comes to,
// and queues them.

const React = require('react');
const PropTypes = require('prop-types');
const { useProfile, useToast, languageNames } = require('stremio/common');
const { ModalDialog, Toggle } = require('stremio/components');
const { getPlayableAutoPickSettings, getDefaultAutoPickSettings } = require('stremio/common/autoPick');
const { downloads, useDownloads, findSeason, planSeason, forEngine, formatBytes, reasonText, yearOf, GB } = require('stremio/services/downloads');
const styles = require('./styles');

const QUALITIES = [
    { value: 'auto', label: 'Auto-Pick’s choice' },
    { value: '1080p', label: 'Up to 1080p' },
    { value: '720p', label: 'Up to 720p' },
];

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// "2, 4 and 7"
function listEpisodes(entries) {
    const numbers = entries.map(({ video }) => video.episode);
    return numbers.length < 2 ? String(numbers[0]) : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
}

const SeasonDownload = ({ type, metaId, name, releaseInfo, season, videos, onClose }) => {
    const toast = useToast();
    const profile = useProfile();
    const { state } = useDownloads();
    const [quality, setQuality] = React.useState('auto');
    const [skipWatched, setSkipWatched] = React.useState(true);
    const playerLanguage = profile.settings.subtitlesLanguage || 'eng';
    const [language, setLanguage] = React.useState(() => (state && state.settings.subtitleLanguages && state.settings.subtitleLanguages[0]) || playerLanguage);
    const [found, setFound] = React.useState(null);
    const [progress, setProgress] = React.useState(0);
    const [adding, setAdding] = React.useState(false);

    // Episodes that are out and not downloaded yet. Fixed when the dialog
    // opens, so queueing them doesn't change the list under it.
    const wanted = React.useMemo(() => videos.filter((video) => !video.upcoming && !downloads.find(type, video.id)), []);
    const already = videos.filter((video) => !video.upcoming).length - wanted.length;

    React.useEffect(() => {
        let cancelled = false;
        findSeason({
            addons: profile.addons,
            type,
            videos: wanted,
            onProgress: (done) => { if (!cancelled) setProgress(done); },
            isCancelled: () => cancelled,
        }).then((result) => { if (!cancelled) setFound(result); });
        return () => { cancelled = true; };
    }, []);

    const watchedCount = wanted.filter((video) => video.watched).length;
    const plan = React.useMemo(() => {
        if (found === null) return null;
        const settings = getPlayableAutoPickSettings(type, metaId) || getDefaultAutoPickSettings();
        return planSeason(found.filter(({ video }) => !(skipWatched && video.watched)), settings, { quality });
    }, [found, quality, skipWatched]);

    const limit = state ? state.settings.limitBytes : null;
    const over = plan && state && limit !== null ? state.committedBytes + plan.bytes - limit : 0;
    const raisedLimit = over > 0 ? Math.ceil((limit + over) / GB) * GB : null;
    const driveFull = plan && state && state.freeBytes !== null && state.freeBytes - plan.bytes < state.settings.floorBytes;

    const start = React.useCallback(async (raise) => {
        setAdding(true);
        try {
            const settings = { ...(raise ? { limitBytes: raisedLimit } : {}), ...(language !== playerLanguage || (state && state.settings.subtitleLanguages) ? { subtitleLanguages: [language] } : {}) };
            if (Object.keys(settings).length > 0) await downloads.setSettings(settings);
            const { results } = await downloads.add(plan.episodes.map(({ video, stream }) => ({
                type,
                metaId,
                videoId: video.id,
                name,
                title: video.title,
                season: video.season,
                episode: video.episode,
                year: yearOf(releaseInfo),
                batch: `season:${quality}:${metaId}:${season}`.slice(0, 40),
                ...forEngine(stream),
            })));
            const failed = results.filter((result) => result.error);
            toast.show({
                type: failed.length === results.length ? 'error' : 'success',
                title: failed.length === results.length ? 'Not downloaded' : `Downloading ${plural(results.length - failed.length, 'episode')} of ${name}`,
                message: failed.length > 0 ? `${plural(failed.length, 'episode')} couldn’t be added: ${reasonText(failed[0].error)}` : undefined,
                timeout: 5000,
            });
            onClose();
        } catch (error) {
            toast.show({ type: 'error', title: 'Not downloaded', message: reasonText(error.code), timeout: 5000 });
            setAdding(false);
        }
    }, [plan, quality, language, raisedLimit, state]);

    const ready = plan !== null && plan.episodes.length > 0 && !adding;
    const buttons = [
        { label: 'Cancel', className: styles['cancel'], props: { onClick: onClose } },
        ...(plan !== null && plan.episodes.length > 0 ? [
            over > 0 ?
                { label: `Raise limit to ${formatBytes(raisedLimit)} and download`, props: { disabled: !ready, onClick: ready ? () => start(true) : undefined } }
                :
                { label: `Download ${plural(plan.episodes.length, 'episode')}`, props: { disabled: !ready, onClick: ready ? () => start(false) : undefined } },
        ] : []),
    ];

    return (
        <ModalDialog className={styles['season-download']} title={season > 0 ? `Download season ${season}` : 'Download specials'} buttons={buttons} onCloseRequest={onClose}>
            <div className={styles['content']}>
                <div className={styles['row']}>
                    <div className={styles['name']}>Quality</div>
                    <select className={styles['select']} value={quality} onChange={(event) => setQuality(event.target.value)}>
                        {QUALITIES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                    </select>
                </div>
                <div className={styles['row']}>
                    <div className={styles['name']}>Subtitles</div>
                    <select className={styles['select']} value={language} onChange={(event) => setLanguage(event.target.value)}>
                        {Object.entries(languageNames).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </select>
                </div>
                {
                    watchedCount > 0 ?
                        <div className={styles['row']}>
                            <div className={styles['name']}>{`Skip ${plural(watchedCount, 'watched episode')}`}</div>
                            <Toggle checked={skipWatched} onClick={() => setSkipWatched((value) => !value)} />
                        </div>
                        :
                        null
                }
                <div className={styles['summary']}>
                    {
                        plan === null ?
                            <React.Fragment>
                                <div className={styles['total']}>{`Finding streams: ${progress} of ${wanted.length}`}</div>
                                <div className={styles['bar']}><div className={styles['fill']} style={{ width: `${wanted.length > 0 ? progress / wanted.length * 100 : 0}%` }} /></div>
                            </React.Fragment>
                            :
                            <React.Fragment>
                                <div className={styles['total']}>
                                    {
                                        plan.episodes.length === 0 ?
                                            plan.missing.length > 0 ? 'No streams found' : 'Nothing left to download'
                                            :
                                            `${plural(plan.episodes.length, 'episode')}, ${plan.unknownSizes > 0 ? 'at least ' : ''}${formatBytes(plan.bytes)}`
                                    }
                                </div>
                                {
                                    plan.episodes.length > 0 && limit !== null ?
                                        <div className={over > 0 ? styles['warning'] : styles['note']}>
                                            {
                                                over > 0 ?
                                                    `${formatBytes(over)} over your ${formatBytes(limit)} limit.`
                                                    :
                                                    `Fits. ${formatBytes(Math.max(0, limit - state.committedBytes - plan.bytes))} of your ${formatBytes(limit)} limit stays free.`
                                            }
                                        </div>
                                        :
                                        null
                                }
                                {
                                    plan.episodes.length > 0 && driveFull ?
                                        <div className={styles['warning']}>{`The drive has ${formatBytes(state.freeBytes)} free and Neo leaves ${formatBytes(state.settings.floorBytes)} of it alone, so some episodes will wait for space.`}</div>
                                        :
                                        null
                                }
                                {
                                    plan.missing.length > 0 ?
                                        <div className={styles['warning']}>
                                            {`No stream for ${plan.missing.length === 1 ? 'episode' : 'episodes'} ${listEpisodes(plan.missing)}${plan.missing.some(({ failed }) => failed) ? '. An add-on didn’t answer, so trying again later may help.' : '.'}`}
                                        </div>
                                        :
                                        null
                                }
                                {already > 0 ? <div className={styles['note']}>{`${plural(already, 'episode')} already on the Downloads page.`}</div> : null}
                            </React.Fragment>
                    }
                </div>
            </div>
        </ModalDialog>
    );
};

SeasonDownload.propTypes = {
    type: PropTypes.string,
    metaId: PropTypes.string,
    name: PropTypes.string,
    releaseInfo: PropTypes.string,
    season: PropTypes.number,
    videos: PropTypes.array,
    onClose: PropTypes.func,
};

module.exports = SeasonDownload;

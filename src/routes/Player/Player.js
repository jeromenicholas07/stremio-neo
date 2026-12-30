// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const debounce = require('lodash.debounce');
const langs = require('langs');
const { useTranslation } = require('react-i18next');
const { useRouteFocused } = require('stremio-router');
const { useServices } = require('stremio/services');
const { onFileDrop, useSettings, useProfile, useFullscreen, useBinaryState, useToast, useStreamingServer, withCoreSuspender, CONSTANTS, useShell, usePlatform, onShortcut } = require('stremio/common');
const { HorizontalNavBar, Transition, ContextMenu } = require('stremio/components');
const BufferingLoader = require('./BufferingLoader');
const VolumeChangeIndicator = require('./VolumeChangeIndicator');
const Error = require('./Error');
const ControlBar = require('./ControlBar');
const NextVideoPopup = require('./NextVideoPopup');
const StatisticsMenu = require('./StatisticsMenu');
const OptionsMenu = require('./OptionsMenu');
const SubtitlesMenu = require('./SubtitlesMenu');
const { default: AudioMenu } = require('./AudioMenu');
const SpeedMenu = require('./SpeedMenu');
const VersionsMenu = require('./VersionsMenu');
const { default: SideDrawerButton } = require('./SideDrawerButton');
const { default: SideDrawer } = require('./SideDrawer');
const usePlayer = require('./usePlayer');
const useStatistics = require('./useStatistics');
const useVideo = require('./useVideo');
const useAudioTrackRecovery = require('./useAudioTrackRecovery');
const useSubtitleSync = require('./useSubtitleSync');
const { chooseSubtitles, hasOpened } = require('./subtitleChoice');
const useSkipSegments = require('./useSkipSegments');
const useDownloadsReport = require('./useDownloadsReport');
const useMaking = require('./useMaking');
const useVersions = require('./useVersions');
const createPlayerShellTransport = require('stremio/services/Shell/playerShellTransport');
const SkipButton = require('./SkipButton');

// Seconds counted down before auto-next plays the next episode.
const AUTO_NEXT_COUNTDOWN_SECONDS = 4;
const styles = require('./styles');
const Video = require('./Video');
const { default: Indicator } = require('./Indicator/Indicator');
const {
    buildMetaDetailsStreamsHash,
    getAutoPickSelection,
    getPlayableAutoPickSettings,
    isRecoverableAutoPickError,
    recordAutoPickFailure,
} = require('stremio/common/autoPick');
const { recordCopyrightBlockObserved } = require('stremio/common/copyrightCheckHistory');
const { postJson: postIncognito } = require('stremio/routes/Incognito/inc/incApi');
const { downloads, isDownloadedCopy, failureKey, neighboursUrl } = require('stremio/services/downloads');
const { within, beginAt, noteAt, standsAt } = require('stremio/services/remaster/making');
const { fullName } = require('stremio/services/remaster/versions');

const findTrackByLang = (tracks, lang) => tracks.find((track) => track.lang === lang || langs.where('1', track.lang)?.[2] === lang);
const findTrackById = (tracks, id) => tracks.find((track) => track.id === id);

const Player = ({ urlParams, queryParams }) => {
    const { t } = useTranslation();
    const services = useServices();
    const shell = useShell();
    const forceTranscoding = React.useMemo(() => {
        return queryParams.has('forceTranscoding');
    }, [queryParams]);
    const profile = useProfile();
    const [player, videoParamsChanged, streamStateChanged, timeChanged, seek, pausedChanged, ended, nextVideo] = usePlayer(urlParams);
    const [settings] = useSettings();
    const streamingServer = useStreamingServer();
    const video = useVideo();
    const statistics = useStatistics(player, streamingServer, video.state.loaded ? 5000 : 1000);
    useAudioTrackRecovery({ shell: services.shell, stream: video.state.stream });
    const routeFocused = useRouteFocused();
    const platform = usePlatform();
    const toast = useToast();

    const [seeking, setSeeking] = React.useState(false);

    const [casting, setCasting] = React.useState(() => {
        return services.chromecast.active && services.chromecast.transport.getCastState() === cast.framework.CastState.CONNECTED;
    });
    const playbackDevices = React.useMemo(() => streamingServer.playbackDevices !== null && streamingServer.playbackDevices.type === 'Ready' ? streamingServer.playbackDevices.content : [], [streamingServer]);

    const bufferingRef = React.useRef();
    const errorRef = React.useRef();

    const [immersed, setImmersed] = React.useState(true);
    const setImmersedDebounced = React.useCallback(debounce(setImmersed, 3000), []);
    const [, , , toggleFullscreen] = useFullscreen();

    const [optionsMenuOpen, , closeOptionsMenu, toggleOptionsMenu] = useBinaryState(false);
    const [subtitlesMenuOpen, , closeSubtitlesMenu, toggleSubtitlesMenu] = useBinaryState(false);
    const [audioMenuOpen, , closeAudioMenu, toggleAudioMenu] = useBinaryState(false);
    const [speedMenuOpen, , closeSpeedMenu, toggleSpeedMenu] = useBinaryState(false);
    const [versionsMenuOpen, , closeVersionsMenu, toggleVersionsMenu] = useBinaryState(false);
    const [statisticsMenuOpen, , closeStatisticsMenu, toggleStatisticsMenu] = useBinaryState(false);
    const [nextVideoPopupOpen, openNextVideoPopup, closeNextVideoPopup] = useBinaryState(false);
    const [sideDrawerOpen, , closeSideDrawer, toggleSideDrawer] = useBinaryState(false);

    const menusOpen = React.useMemo(() => {
        return optionsMenuOpen || subtitlesMenuOpen || audioMenuOpen || speedMenuOpen || versionsMenuOpen || statisticsMenuOpen || sideDrawerOpen;
    }, [optionsMenuOpen, subtitlesMenuOpen, audioMenuOpen, speedMenuOpen, versionsMenuOpen, statisticsMenuOpen, sideDrawerOpen]);

    const closeMenus = React.useCallback(() => {
        closeOptionsMenu();
        closeSubtitlesMenu();
        closeAudioMenu();
        closeSpeedMenu();
        closeVersionsMenu();
        closeStatisticsMenu();
        closeSideDrawer();
    }, []);

    const overlayHidden = React.useMemo(() => {
        return immersed && !casting && video.state.paused !== null && !video.state.paused && !menusOpen && !nextVideoPopupOpen;
    }, [immersed, casting, video.state.paused, menusOpen, nextVideoPopupOpen]);

    const nextVideoPopupDismissed = React.useRef(false);
    // The subtitles the player started with: which, and whether that is final.
    const subtitlesChoice = React.useRef({ id: null, settled: false });
    // Picked in the menu, now or last time: the sync doesn't turn to others.
    const subtitlesPicked = React.useRef(false);
    const subtitlesHidden = React.useRef(null);
    const defaultAudioTrackSelected = React.useRef(false);
    const [error, setError] = React.useState(null);

    // iOS/mobile "force landscape": iOS Safari has no screen-orientation lock API,
    // so this rotates the whole player 90° via CSS to fill the screen in landscape
    // while the phone is held upright (works even with rotation-lock on).
    const [orientationLocked, setOrientationLocked] = React.useState(false);
    const toggleOrientation = React.useCallback(() => {
        const next = !orientationLocked;
        setOrientationLocked(next);
        // Best-effort true fullscreen so supporting platforms (Android/desktop
        // PWA) hide the OS status/nav bars for a clean dark screen. iOS Safari
        // doesn't allow element fullscreen — it silently no-ops, and the
        // standalone PWA is already chrome-less with a translucent status bar.
        // Called synchronously in the click handler to keep the user-activation.
        try {
            const el = document.documentElement;
            const p = next ?
                (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el) :
                (document.fullscreenElement || document.webkitFullscreenElement) ?
                    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document) :
                    null;
            if (p && typeof p.catch === 'function') p.catch(() => { /* ignore rejection */ });
        } catch { /* fullscreen unsupported — ignore */ }
    }, [orientationLocked]);

    const isNavigating = React.useRef(false);

    // ── Incognito auto-pick retry ──
    // Incognito plays carry `?incognito=<title id>` (no type/id in the path,
    // so nothing reaches Library). When the stream was auto-picked there, a
    // failure — or a start that never happens — goes back to the Incognito
    // title page, whose StreamsList skips the failed stream and picks the next.
    const incognitoTitleId = queryParams?.get('incognito') || null;
    const retryIncognitoAutoPick = React.useCallback((reason) => {
        if (!incognitoTitleId || isNavigating.current) return false;
        const selection = getAutoPickSelection('movie', incognitoTitleId, incognitoTitleId);
        if (!selection) return false;
        // Only the stream auto-pick chose (its key starts with its player
        // link) — never one picked by hand after an earlier auto-pick.
        const thisLink = `#/player/${encodeURIComponent(urlParams.stream || '')}`;
        if (typeof selection.streamKey !== 'string' || selection.streamKey.split('|')[0].split('?')[0] !== thisLink) return false;
        recordAutoPickFailure(selection, reason);
        isNavigating.current = true;
        window.location.replace(`#/incognito/title/${encodeURIComponent(incognitoTitleId)}?autopickRetry=${Date.now()}&autopickReason=${reason}`);
        return true;
    }, [incognitoTitleId, urlParams.stream]);
    // P2P swarms often stall without an error: nothing has played after
    // INCOGNITO_STALL_MS → treat it as a failed pick. 60 s because nothing is
    // pre-warmed: a cold torrent's metadata alone took 18–30 s in testing,
    // and the first frames need buffering after that.
    const INCOGNITO_STALL_MS = 60000;
    // One-way per stream: once playback has started, a later time of 0 or
    // null (seek to the start, end of file, reload) must never re-arm it.
    const [incognitoStarted, setIncognitoStarted] = React.useState(false);
    React.useEffect(() => { setIncognitoStarted(false); }, [urlParams.stream]);
    React.useEffect(() => {
        if (!incognitoStarted && typeof video.state.time === 'number' && video.state.time > 0) setIncognitoStarted(true);
    }, [video.state.time, incognitoStarted]);
    // Tell the Incognito addon a title really played (its plays feed the
    // recommendation rows). Once per stream, only after the first frame.
    React.useEffect(() => {
        if (!incognitoTitleId || !incognitoStarted) return;
        postIncognito('/inc/played', { id: incognitoTitleId }).catch(() => { /* older addon or not running */ });
    }, [incognitoTitleId, incognitoStarted]);
    React.useEffect(() => {
        if (!incognitoTitleId || incognitoStarted) return undefined;
        const timer = setTimeout(() => { retryIncognitoAutoPick('stalled'); }, INCOGNITO_STALL_MS);
        return () => clearTimeout(timer);
    }, [incognitoTitleId, incognitoStarted, retryIncognitoAutoPick]);

    const pressTimer = React.useRef(null);
    const longPress = React.useRef(false);

    const HOLD_DELAY = 200;

    const onImplementationChanged = React.useCallback(() => {
        video.setSubtitlesSize(settings.subtitlesSize);
        video.setSubtitlesOffset(settings.subtitlesOffset);
        video.setSubtitlesTextColor(settings.subtitlesTextColor);
        video.setSubtitlesBackgroundColor(settings.subtitlesBackgroundColor);
        video.setSubtitlesOutlineColor(settings.subtitlesOutlineColor);
    }, [settings]);

    const handleNextVideoNavigation = React.useCallback(({ id, deepLinks }, bingeWatching, ended) => {
        // The next episode always goes through its streams page, where
        // auto-pick (when on) picks a fresh stream for it. Core's `player`
        // deeplink reuses the previous episode's recorded stream, the wrong
        // file for a new episode; and one route means Skip Intro's look-ahead
        // knows which file to prepare. Auto-pick also implies the user wants
        // continuous playback, so it is honored on episode-end even when the
        // native bingeWatching setting is off.
        const autoPickOn = !!getPlayableAutoPickSettings(urlParams.type, urlParams.id);
        if (ended && !bingeWatching && !autoPickOn) {
            window.history.back();
            return;
        }
        const target = deepLinks.metaDetailsStreams || deepLinks.player;
        if (target) {
            // The same page plays a downloaded episode at once, whether
            // auto-pick is on or not: with no internet there is nothing else.
            const download = downloads.find(urlParams.type, id);
            const play = download !== null && download.play !== null && target === deepLinks.metaDetailsStreams;
            isNavigating.current = true;
            window.location.replace(play ? `${target}${target.includes('?') ? '&' : '?'}playDownload=1` : target);
        }
    }, [urlParams.type, urlParams.id]);

    const onEnded = React.useCallback(() => {
        // here we need to explicitly check for isNavigating.current
        // the ended event can be called multiple times by MPV inside Shell
        if (isNavigating.current) {
            return;
        }

        ended();
        if (window.playerNextVideo !== null) {
            nextVideo();

            handleNextVideoNavigation(window.playerNextVideo, profile.settings.bingeWatching, true);

        } else {
            window.history.back();
        }
    }, []);

    const onError = React.useCallback((error) => {
        console.error('Player', error);
        // An Incognito auto-pick: any fatal error sends it back to try the next
        // stream (P2P swarms fail in more ways than the patterns below cover).
        if (error.critical && retryIncognitoAutoPick('unavailable')) return;
        // A downloaded copy that doesn't play: the streams page skips it and
        // the normal list takes over.
        if (error.critical && isDownloadedCopy(urlParams)) {
            if (isNavigating.current) return;
            const { type, id: metaId, videoId } = urlParams;
            const download = downloads.find(type, videoId);
            if (download !== null) recordAutoPickFailure({ type, metaId, videoId, streamKey: failureKey(download) }, 'unavailable');
            toast.show({ type: 'error', title: 'The downloaded copy didn’t play', message: 'Looking for a stream instead.', timeout: 5000 });
            isNavigating.current = true;
            window.location.replace(buildMetaDetailsStreamsHash(type, metaId, videoId, { autopickRetry: String(Date.now()), autopickReason: 'unavailable' }));
            return;
        }
        const isCopyrightError = error.critical && /copyright/i.test(error.message || '');
        if (isCopyrightError) {
            // The copyright probe is off by default, so this failure IS the
            // detector: hitting the blocked file is how we learn the show needs
            // checking. Recorded before anything else and independently of
            // auto-pick — a manually picked stream is evidence about this show
            // just the same, and it must stick even if we don't redirect below.
            recordCopyrightBlockObserved(urlParams.type, urlParams.id);
        }

        const autoPickSelection = getAutoPickSelection(urlParams.type, urlParams.id, urlParams.videoId);
        if (
            error.critical &&
            autoPickSelection &&
            !isNavigating.current &&
            isRecoverableAutoPickError(error)
        ) {
            const reason = isCopyrightError ? 'copyright' : 'unavailable';
            recordAutoPickFailure(autoPickSelection, reason);
            isNavigating.current = true;
            window.location.replace(buildMetaDetailsStreamsHash(urlParams.type, urlParams.id, urlParams.videoId, {
                autopickRetry: String(Date.now()),
                autopickReason: reason,
            }));
            return;
        }

        if (error.critical) {
            setError(error);
        } else {
            toast.show({
                type: 'error',
                title: t('ERROR'),
                message: error.message,
                timeout: 3000
            });
        }
    }, [urlParams.type, urlParams.id, urlParams.videoId, retryIncognitoAutoPick]);

    const onSubtitlesTrackLoaded = React.useCallback(() => {
        toast.show({
            type: 'success',
            title: t('PLAYER_SUBTITLES_LOADED'),
            message: t('PLAYER_SUBTITLES_LOADED_EMBEDDED'),
            timeout: 3000
        });
    }, []);

    const onExtraSubtitlesTrackLoaded = React.useCallback((track) => {
        toast.show({
            type: 'success',
            title: t('PLAYER_SUBTITLES_LOADED'),
            message:
                track.exclusive ? t('PLAYER_SUBTITLES_LOADED_EXCLUSIVE') :
                    track.local ? t('PLAYER_SUBTITLES_LOADED_LOCAL') :
                        t('PLAYER_SUBTITLES_LOADED_ORIGIN', { origin: track.origin }),
            timeout: 3000
        });
    }, []);

    const onExtraSubtitlesTrackAdded = React.useCallback((track) => {
        if (track.local) {
            subtitlesChoice.current = { id: track.id, settled: true };
            subtitlesPicked.current = true;
            video.setExtraSubtitlesTrack(track.id);
        }
    }, []);

    const onPlayRequested = React.useCallback(() => {
        video.setPaused(false);
        setSeeking(false);
    }, []);

    const onPlayRequestedDebounced = React.useCallback(debounce(onPlayRequested, 200), []);

    const onPauseRequested = React.useCallback(() => {
        video.setPaused(true);
    }, []);

    const onPauseRequestedDebounced = React.useCallback(debounce(onPauseRequested, 200), []);
    const onMuteRequested = React.useCallback(() => {
        video.setMuted(true);
    }, []);

    const onUnmuteRequested = React.useCallback(() => {
        video.setMuted(false);
    }, []);

    const onVolumeChangeRequested = React.useCallback((volume) => {
        video.setVolume(volume);
    }, []);

    // Set while AI Enhance still works on what plays. Whatever reads all of the
    // film (Skip Intro, lining up subtitles) must not wait for that.
    const playingStream = player.stream?.type === 'Ready' ? player.stream.content : null;
    const making = useMaking(urlParams, playingStream);
    const makingRef = React.useRef(null);
    makingRef.current = making;
    const timeRef = React.useRef(null);
    timeRef.current = video.state.time;
    const versions = useVersions(urlParams);
    const version = versions.versions.find(({ id }) => id === versions.shown) || null;

    const onSeekRequested = React.useCallback((requested) => {
        const time = makingRef.current !== null ? within(makingRef.current, requested, timeRef.current) : requested;
        video.setTime(time);
        seek(time, video.state.duration, video.state.manifest?.name);
    }, [video.state.duration, video.state.manifest]);

    const onPlaybackSpeedChanged = React.useCallback((rate) => {
        video.setPlaybackSpeed(rate);
    }, []);

    const onSubtitlesTrackSelected = React.useCallback((id) => {
        subtitlesChoice.current = { id, settled: true };
        subtitlesPicked.current = true;
        video.setSubtitlesTrack(id);
        const track = findTrackById(video.state.subtitlesTracks, id);
        streamStateChanged({
            subtitleTrack: {
                id,
                embedded: true,
                // For the next episode, where the number can be another language
                ...(track ? { language: track.lang } : {}),
            },
        });
    }, [video.state.subtitlesTracks, streamStateChanged]);

    const onExtraSubtitlesTrackSelected = React.useCallback((id) => {
        subtitlesChoice.current = { id, settled: true };
        subtitlesPicked.current = true;
        video.setExtraSubtitlesTrack(id);
        streamStateChanged({
            subtitleTrack: {
                id,
                embedded: false,
            },
            // The delay was for the other track
            subtitleDelay: 0,
        });
    }, [streamStateChanged]);

    const onAudioTrackSelected = React.useCallback((id) => {
        video.setAudioTrack(id);
        streamStateChanged({
            audioTrack: {
                id,
            },
        });
    }, [streamStateChanged]);

    const subtitleSync = useSubtitleSync({
        tracks: video.state.extraSubtitlesTracks,
        selectedId: video.state.selectedExtraSubtitlesTrackId,
        chosenByViewer: React.useCallback(() => subtitlesPicked.current, []),
        selectTrack: video.setExtraSubtitlesTrack,
        setDelay: video.setSubtitlesDelay,
        audioTracks: video.state.audioTracks,
        selectedAudioId: video.state.selectedAudioTrackId,
        streamingServerUrl: streamingServer.baseUrl || CONSTANTS.DEFAULT_STREAMING_SERVER_URL,
        stream: making !== null ? making.sound : playingStream,
        time: video.state.time,
        duration: video.state.duration,
        delay: video.state.extraSubtitlesDelay,
    });

    const onExtraSubtitlesDelayChanged = React.useCallback((delay) => {
        // In sync, the viewer's step is a correction on top of it
        if (subtitleSync.adjust(delay)) return;
        video.setSubtitlesDelay(delay);
        streamStateChanged({ subtitleDelay: delay });
    }, [subtitleSync.adjust, streamStateChanged]);

    const onIncreaseSubtitlesDelay = React.useCallback(() => {
        const delay = video.state.extraSubtitlesDelay + 250;
        onExtraSubtitlesDelayChanged(delay);
    }, [video.state.extraSubtitlesDelay, onExtraSubtitlesDelayChanged]);

    const onDecreaseSubtitlesDelay = React.useCallback(() => {
        const delay = video.state.extraSubtitlesDelay - 250;
        onExtraSubtitlesDelayChanged(delay);
    }, [video.state.extraSubtitlesDelay, onExtraSubtitlesDelayChanged]);

    useDownloadsReport({ urlParams, stream: player.selected?.stream, time: video.state.time, duration: video.state.duration, paused: video.state.paused });

    // Skip Intro compares an episode with its neighbours; for a downloaded one
    // they are either on this PC too or at the add-on it came from.
    const skipNeighboursUrl = React.useMemo(() => {
        const download = isDownloadedCopy(urlParams) ? downloads.find(urlParams.type, urlParams.videoId) : null;
        return download !== null ? neighboursUrl(download, downloads.get().state, profile.addons) : null;
    }, [urlParams, player.stream]);
    const skipSegments = useSkipSegments({
        player,
        neighboursUrl: skipNeighboursUrl,
        stream: making !== null ? making.original : playingStream,
        time: video.state.time,
        duration: video.state.duration,
        buffering: video.state.buffering,
        paused: video.state.paused,
        playbackSpeed: video.state.playbackSpeed,
        streamingServerUrl: streamingServer.baseUrl || CONSTANTS.DEFAULT_STREAMING_SERVER_URL,
        onSeek: onSeekRequested,
        onSpeed: onPlaybackSpeedChanged,
    });

    const onSubtitlesSizeChanged = React.useCallback((size) => {
        video.setSubtitlesSize(size);
        streamStateChanged({ subtitleSize: size });
    }, [streamStateChanged]);

    const onUpdateSubtitlesSize = React.useCallback((delta) => {
        const sizeIndex = CONSTANTS.SUBTITLES_SIZES.indexOf(video.state.subtitlesSize);
        const size = CONSTANTS.SUBTITLES_SIZES[Math.max(0, Math.min(CONSTANTS.SUBTITLES_SIZES.length - 1, sizeIndex + delta))];
        onSubtitlesSizeChanged(size);
    }, [video.state.subtitlesSize, onSubtitlesSizeChanged]);

    const onSubtitlesOffsetChanged = React.useCallback((offset) => {
        video.setSubtitlesOffset(offset);
        streamStateChanged({ subtitleOffset: offset });
    }, [streamStateChanged]);

    const onDismissNextVideoPopup = React.useCallback(() => {
        closeNextVideoPopup();
        nextVideoPopupDismissed.current = true;
    }, []);

    const onNextVideoRequested = React.useCallback(() => {
        if (player.nextVideo !== null) {
            nextVideo();

            handleNextVideoNavigation(player.nextVideo, profile.settings.bingeWatching, false);
        }
    }, [player.nextVideo, handleNextVideoNavigation, profile.settings]);

    const onVideoClick = React.useCallback(() => {
        if (video.state.paused !== null && !longPress.current) {
            if (video.state.paused) {
                onPlayRequestedDebounced();
            } else {
                onPauseRequestedDebounced();
            }
        }
    }, [video.state.paused, longPress.current]);

    const onVideoDoubleClick = React.useCallback(() => {
        onPlayRequestedDebounced.cancel();
        onPauseRequestedDebounced.cancel();
        toggleFullscreen();
    }, [toggleFullscreen]);

    const onContainerMouseDown = React.useCallback((event) => {
        if (!event.nativeEvent.optionsMenuClosePrevented) {
            closeOptionsMenu();
        }
        if (!event.nativeEvent.subtitlesMenuClosePrevented) {
            closeSubtitlesMenu();
        }
        if (!event.nativeEvent.audioMenuClosePrevented) {
            closeAudioMenu();
        }
        if (!event.nativeEvent.speedMenuClosePrevented) {
            closeSpeedMenu();
        }
        if (!event.nativeEvent.versionsMenuClosePrevented) {
            closeVersionsMenu();
        }
        if (!event.nativeEvent.statisticsMenuClosePrevented) {
            closeStatisticsMenu();
        }

        closeSideDrawer();
    }, []);

    const onContainerMouseMove = React.useCallback((event) => {
        setImmersed(false);
        if (!event.nativeEvent.immersePrevented) {
            setImmersedDebounced(true);
        } else {
            setImmersedDebounced.cancel();
        }
    }, []);

    const onContainerMouseLeave = React.useCallback(() => {
        setImmersedDebounced.cancel();
        setImmersed(true);
    }, []);

    const onBarMouseMove = React.useCallback((event) => {
        event.nativeEvent.immersePrevented = true;
    }, []);

    onFileDrop(CONSTANTS.SUPPORTED_LOCAL_SUBTITLES, async (filename, buffer) => {
        video.addLocalSubtitles(filename, buffer);
    });

    React.useEffect(() => {
        setError(null);
        video.unload();

        if (player.selected && player.stream?.type === 'Ready' && streamingServer.settings?.type !== 'Loading') {
            // Resolve streaming server URL: prefer core's URL, fall back to default
            const serverURL = streamingServer.baseUrl
                ? (casting ? streamingServer.baseUrl : (streamingServer.selected?.transportUrl || streamingServer.baseUrl))
                : (services.shell.active ? CONSTANTS.DEFAULT_STREAMING_SERVER_URL : null);
            const watchedUntil = player.libraryItem !== null &&
                player.selected.streamRequest !== null &&
                player.selected.streamRequest.path !== null &&
                player.libraryItem.state.video_id === player.selected.streamRequest.path.id ?
                player.libraryItem.state.timeOffset
                :
                0;
            versions.begin(player.stream.content);
            video.load({
                stream: {
                    ...player.stream.content,
                    subtitles: Array.isArray(player.selected.stream.subtitles) ?
                        player.selected.stream.subtitles.map((subtitles) => ({
                            ...subtitles,
                            label: subtitles.url
                        }))
                        :
                        []
                },
                autoplay: true,
                time: makingRef.current !== null ? beginAt(makingRef.current, watchedUntil) : watchedUntil,
                forceTranscoding: forceTranscoding || casting,
                maxAudioChannels: settings.surroundSound ? 32 : 2,
                hardwareDecoding: settings.hardwareDecoding,
                assSubtitlesStyling: settings.assSubtitlesStyling,
                videoMode: settings.videoMode,
                platform: platform.name,
                streamingServerURL: serverURL,
                seriesInfo: player.seriesInfo,
                // What Windows shows for the video, instead of the file name
                mediaTitle: player.title,
            }, {
                chromecastTransport: services.chromecast.active ? services.chromecast.transport : null,
                // Its own wrapper, so the mpv observers and listeners each player
                // sets up do not pile up across episodes (see playerShellTransport).
                shellTransport: services.shell.active ? createPlayerShellTransport(services.shell.transport, { open: versions.open, onPlain: versions.only }) : null,
            });
        }
    }, [streamingServer.baseUrl, player.selected, player.stream, forceTranscoding, casting]);
    React.useEffect(() => {
        if (video.state.stream !== null) {
            // The stream's own come first. The video library loses them when the
            // file plays without conversion, as a downloaded copy does, and with
            // no internet there are no others.
            const own = player.selected && Array.isArray(player.selected.stream.subtitles) ? player.selected.stream.subtitles : [];
            const source = isDownloadedCopy(urlParams) ? { origin: 'Downloads', embedded: false } : { origin: 'EXCLUSIVE', exclusive: true, embedded: false };
            const tracks = own.map((subtitles) => ({ ...subtitles, ...source }))
                .concat(player.subtitles)
                .map((subtitles) => ({ ...subtitles, label: subtitles.url }));
            video.addExtraSubtitlesTracks(tracks);
        }
    }, [player.subtitles, video.state.stream]);

    React.useEffect(() => {
        !seeking && timeChanged(video.state.time, video.state.duration, video.state.manifest?.name);
    }, [video.state.time, video.state.duration, video.state.manifest, seeking]);

    React.useEffect(() => {
        if (video.state.paused !== null) {
            pausedChanged(video.state.paused);
        }
    }, [video.state.paused]);

    React.useEffect(() => {
        videoParamsChanged(video.state.videoParams);
    }, [video.state.videoParams]);

    React.useEffect(() => {
        if (player.nextVideo !== null && !nextVideoPopupDismissed.current) {
            // Where the credits are known to start, offer the next episode
            // from there instead of only in the last seconds of the file,
            // whatever the popup's own timing is set to.
            const inCredits = skipSegments.creditsStart !== null && video.state.time >= skipSegments.creditsStart;
            if (video.state.time !== null && video.state.duration !== null && video.state.time < video.state.duration && ((video.state.duration - video.state.time) <= settings.nextVideoNotificationDuration || inCredits)) {
                openNextVideoPopup();
            } else {
                closeNextVideoPopup();
            }
        }
        if (player.nextVideo) {
            // This is a workaround for the fact that when we call onEnded nextVideo from the player is already set to null since core unloads the stream
            // we explicitly set it to a global variable so we can access it in the onEnded function
            // this is not a good solution but it works for now
            window.playerNextVideo = player.nextVideo;
        } else {
            window.playerNextVideo = null;
        }
    }, [player.nextVideo, video.state.time, video.state.duration, skipSegments.creditsStart, skipSegments.autoNextAt]);

    // Auto-next: once the story is over (the popup opens), count down in
    // media time (pausing pauses it, seeking back before the credits closes
    // the popup and stops it) and play the next episode once. Dismissing the
    // popup cancels it.
    const autoNextFired = React.useRef(false);
    React.useEffect(() => {
        autoNextFired.current = false;
    }, [player.nextVideo]);
    const autoNextCountdown = nextVideoPopupOpen && player.nextVideo !== null && skipSegments.autoNextAt !== null
        && video.state.time !== null && video.state.time >= skipSegments.autoNextAt
        ? Math.max(0, AUTO_NEXT_COUNTDOWN_SECONDS - (video.state.time - skipSegments.autoNextAt) / 1000)
        : null;
    React.useEffect(() => {
        if (autoNextCountdown === 0 && !autoNextFired.current && !nextVideoPopupDismissed.current && !isNavigating.current) {
            autoNextFired.current = true;
            onNextVideoRequested();
        }
    }, [autoNextCountdown, onNextVideoRequested]);

    // A new video starts afresh; before the effects below, which choose for it
    React.useEffect(() => {
        subtitlesChoice.current = { id: null, settled: false };
        subtitlesPicked.current = false;
        subtitlesHidden.current = null;
        defaultAudioTrackSelected.current = false;
        nextVideoPopupDismissed.current = false;
        // we need a timeout here to make sure that previous page unloads and the new one loads
        // avoiding race conditions and flickering
        setTimeout(() => isNavigating.current = false, 1000);
    }, [video.state.stream]);

    // Auto subtitles track selection. The file's own win over downloaded ones,
    // in whichever order the two arrive (see subtitleChoice).
    React.useEffect(() => {
        if (subtitlesChoice.current.settled || video.state.stream === null) return;
        const saved = player.streamState?.subtitleTrack || null;
        if (settings.subtitlesLanguage === null && saved === null) {
            video.setSubtitlesTrack(null);
            video.setExtraSubtitlesTrack(null);
            subtitlesChoice.current = { id: null, settled: true };
            return;
        }

        const choice = chooseSubtitles({
            saved,
            language: settings.subtitlesLanguage,
            opened: hasOpened(video.state),
            embedded: video.state.subtitlesTracks,
            extra: video.state.extraSubtitlesTracks,
        });
        if (choice === null) return;
        // The sync may have moved on to a better downloaded file meanwhile
        const showing = !choice.embedded && video.state.selectedExtraSubtitlesTrackId !== null && !choice.settled;
        if (choice.id !== subtitlesChoice.current.id && !showing) {
            subtitlesPicked.current = saved !== null && choice.id === saved.id;
            choice.embedded ? video.setSubtitlesTrack(choice.id) : video.setExtraSubtitlesTrack(choice.id);
        }
        subtitlesChoice.current = { id: choice.id, settled: choice.settled };
    }, [video.state.stream, video.state.audioTracks, video.state.duration, video.state.subtitlesTracks, video.state.extraSubtitlesTracks, player.streamState]);

    // Auto audio track selection
    React.useEffect(() => {
        if (!defaultAudioTrackSelected.current) {
            const savedTrackId = player.streamState?.audioTrack?.id;
            const audioTrack = savedTrackId ?
                findTrackById(video.state.audioTracks, savedTrackId) :
                findTrackByLang(video.state.audioTracks, settings.audioLanguage);

            if (audioTrack && audioTrack.id) {
                video.setAudioTrack(audioTrack.id);
                defaultAudioTrackSelected.current = true;
            }
        }
    }, [video.state.audioTracks, player.streamState]);

    // The delay the viewer set last time, until a sync takes over. The viewer
    // moves it in steps of 250 ms; other values were saved by the sync of
    // earlier versions, and are no good to start from.
    React.useEffect(() => {
        const delay = player.streamState?.subtitleDelay;
        if (video.state.selectedExtraSubtitlesTrackId !== null && !subtitleSync.active && typeof delay === 'number' && delay % 250 === 0) {
            video.setSubtitlesDelay(delay);
        }
    }, [video.state.selectedExtraSubtitlesTrackId, player.streamState]);

    // Saved subtitles settings
    React.useEffect(() => {
        if (video.state.stream !== null) {
            const size = player.streamState?.subtitleSize;
            if (typeof size === 'number') {
                video.setSubtitlesSize(size);
            }

            const offset = player.streamState?.subtitleOffset;
            if (typeof offset === 'number') {
                video.setSubtitlesOffset(offset);
            }
        }
    }, [video.state.stream, player.streamState]);

    React.useEffect(() => {
        if ((!Array.isArray(video.state.subtitlesTracks) || video.state.subtitlesTracks.length === 0) &&
            (!Array.isArray(video.state.extraSubtitlesTracks) || video.state.extraSubtitlesTracks.length === 0)) {
            closeSubtitlesMenu();
        }
    }, [video.state.subtitlesTracks, video.state.extraSubtitlesTracks]);

    React.useEffect(() => {
        if (!Array.isArray(video.state.audioTracks) || video.state.audioTracks.length === 0) {
            closeAudioMenu();
        }
    }, [video.state.audioTracks]);

    React.useEffect(() => {
        if (video.state.playbackSpeed === null) {
            closeSpeedMenu();
        }
    }, [video.state.playbackSpeed]);

    React.useEffect(() => {
        if (version === null) {
            closeVersionsMenu();
        }
    }, [version]);

    React.useEffect(() => {
        const toastFilter = (item) => item?.dataset?.type === 'CoreEvent';
        toast.addFilter(toastFilter);
        const onCastStateChange = () => {
            setCasting(services.chromecast.active && services.chromecast.transport.getCastState() === cast.framework.CastState.CONNECTED);
        };
        const onChromecastServiceStateChange = () => {
            onCastStateChange();
            if (services.chromecast.active) {
                services.chromecast.transport.on(
                    cast.framework.CastContextEventType.CAST_STATE_CHANGED,
                    onCastStateChange
                );
            }
        };
        const onCoreEvent = ({ event }) => {
            if (event === 'PlayingOnDevice') {
                onPauseRequested();
            }
        };
        services.chromecast.on('stateChanged', onChromecastServiceStateChange);
        services.core.transport.on('CoreEvent', onCoreEvent);
        onChromecastServiceStateChange();
        return () => {
            toast.removeFilter(toastFilter);
            services.chromecast.off('stateChanged', onChromecastServiceStateChange);
            services.core.transport.off('CoreEvent', onCoreEvent);
            if (services.chromecast.active) {
                services.chromecast.transport.off(
                    cast.framework.CastContextEventType.CAST_STATE_CHANGED,
                    onCastStateChange
                );
            }
        };
    }, []);

    React.useEffect(() => {
        if (settings.pauseOnMinimize && (shell.windowClosed || shell.windowHidden)) {
            onPauseRequested();
        }
    }, [settings.pauseOnMinimize, shell.windowClosed, shell.windowHidden]);

    // Media Session PlaybackState
    React.useEffect(() => {
        if (!navigator.mediaSession) return;

        const playbackState = !video.state.paused ? 'playing' : 'paused';
        navigator.mediaSession.playbackState = playbackState;

        return () => navigator.mediaSession.playbackState = 'none';
    }, [video.state.paused]);

    // Media Session Metadata
    React.useEffect(() => {
        if (!navigator.mediaSession) return;

        const metaItem = player.metaItem && player.metaItem?.type === 'Ready' ? player.metaItem.content : null;
        const videoId = player.selected ? player.selected?.streamRequest?.path?.id : null;
        const video = metaItem ? metaItem.videos.find(({ id }) => id === videoId) : null;

        const videoInfo = video && video.season && video.episode ? ` (${video.season}x${video.episode})` : null;
        const videoTitle = video ? `${video.title}${videoInfo}` : null;
        const metaTitle = metaItem ? metaItem.name : null;
        const imageUrl = metaItem ? metaItem.logo : null;

        const title = videoTitle ?? metaTitle;
        const artist = videoTitle ? metaTitle : undefined;
        const artwork = imageUrl ? [{ src: imageUrl }] : undefined;

        if (title) {
            navigator.mediaSession.metadata = new MediaMetadata({
                title,
                artist,
                artwork,
            });
        }
    }, [player.metaItem, player.selected]);

    // Media Session Actions
    React.useEffect(() => {
        if (!navigator.mediaSession) return;

        navigator.mediaSession.setActionHandler('play', onPlayRequested);
        navigator.mediaSession.setActionHandler('pause', onPauseRequested);

        const nexVideoCallback = player.nextVideo ? onNextVideoRequested : null;
        navigator.mediaSession.setActionHandler('nexttrack', nexVideoCallback);
    }, [player.nextVideo, onPlayRequested, onPauseRequested, onNextVideoRequested]);

    onShortcut('playPause', () => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.paused !== null) {
            if (video.state.paused) {
                onPlayRequested();
                setSeeking(false);
            } else if (!pressTimer.current) {
                onPauseRequested();
            }
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.paused, pressTimer.current, onPlayRequested, onPauseRequested]);

    onShortcut('seekForward', (combo) => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.time !== null) {
            const seekDuration = combo === 1 ? settings.seekShortTimeDuration : settings.seekTimeDuration;
            setSeeking(true);
            onSeekRequested(video.state.time + seekDuration);
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.time, onSeekRequested]);

    onShortcut('seekBackward', (combo) => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.time !== null) {
            const seekDuration = combo === 1 ? settings.seekShortTimeDuration : settings.seekTimeDuration;
            setSeeking(true);
            onSeekRequested(video.state.time - seekDuration);
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.time, onSeekRequested]);

    onShortcut('mute', () => {
        video.state.muted === true ? onUnmuteRequested() : onMuteRequested();
    }, [video.state.muted]);

    onShortcut('volumeUp', () => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.volume !== null) {
            onVolumeChangeRequested(Math.min(video.state.volume + 5, 200));
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.volume]);

    onShortcut('volumeDown', () => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.volume !== null) {
            onVolumeChangeRequested(Math.min(video.state.volume - 5, 200));
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.volume]);

    onShortcut('subtitlesDelay', (combo) => {
        combo === 1 ? onIncreaseSubtitlesDelay() : onDecreaseSubtitlesDelay();
    }, [onIncreaseSubtitlesDelay, onDecreaseSubtitlesDelay]);

    onShortcut('subtitlesSize', (combo) => {
        combo === 1 ? onUpdateSubtitlesSize(-1) : onUpdateSubtitlesSize(1);
    }, [onUpdateSubtitlesSize, onUpdateSubtitlesSize]);

    onShortcut('toggleSubtitles', () => {
        const { selectedSubtitlesTrackId: embedded, selectedExtraSubtitlesTrackId: extra } = video.state;
        const hidden = subtitlesHidden.current;
        subtitlesChoice.current = { ...subtitlesChoice.current, settled: true };
        if (embedded !== null || extra !== null) {
            subtitlesHidden.current = { embedded, extra };
            video.setSubtitlesTrack(null);
            video.setExtraSubtitlesTrack(null);
        } else if (hidden !== null) {
            subtitlesHidden.current = null;
            hidden.extra !== null ? video.setExtraSubtitlesTrack(hidden.extra) : video.setSubtitlesTrack(hidden.embedded);
        }
    }, [video.state.selectedSubtitlesTrackId, video.state.selectedExtraSubtitlesTrackId]);

    onShortcut('subtitlesMenu', () => {
        closeMenus();
        if (video.state?.subtitlesTracks?.length > 0 || video.state?.extraSubtitlesTracks?.length > 0) {
            toggleSubtitlesMenu();
        }
    }, [video.state.subtitlesTracks, video.state.extraSubtitlesTracks, toggleSubtitlesMenu]);

    onShortcut('audioMenu', () => {
        closeMenus();
        if (video.state?.audioTracks?.length > 0) {
            toggleAudioMenu();
        }
    }, [video.state.audioTracks, toggleAudioMenu]);

    onShortcut('infoMenu', () => {
        closeMenus();
        if (player.metaItem?.type === 'Ready') {
            toggleSideDrawer();
        }
    }, [player.metaItem, toggleSideDrawer]);

    onShortcut('speedMenu', () => {
        closeMenus();
        if (video.state.playbackSpeed !== null) {
            toggleSpeedMenu();
        }
    }, [video.state.playbackSpeed, toggleSpeedMenu]);

    onShortcut('compareVersions', () => {
        versions.flip();
    }, []);

    onShortcut('statisticsMenu', () => {
        closeMenus();
        const stream = player.selected?.stream;
        if (streamingServer?.statistics?.type !== 'Err' && typeof stream === 'string' && typeof stream === 'number') {
            toggleStatisticsMenu();
        }
    }, [player.selected, streamingServer.statistics, toggleStatisticsMenu]);

    onShortcut('playNext', () => {
        closeMenus();
        if (window.playerNextVideo !== null) {
            nextVideo();
            handleNextVideoNavigation(window.playerNextVideo, false, false);
        }
    }, []);

    onShortcut('exit', () => {
        closeMenus();
        !settings.escExitFullscreen && window.history.back();
    }, [settings.escExitFullscreen]);

    React.useLayoutEffect(() => {
        const onKeyDown = (e) => {
            if (e.code !== 'Space' || e.repeat) return;

            longPress.current = false;

            pressTimer.current = setTimeout(() => {
                longPress.current = true;
                onPlaybackSpeedChanged(2);
            }, HOLD_DELAY);
        };

        const onKeyUp = (e) => {
            if (e.code !== 'Space' && e.code !== 'ArrowRight' && e.code !== 'ArrowLeft') return;

            if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
                setSeeking(false);
                return;
            }
            if (e.code === 'Space') {
                clearTimeout(pressTimer.current);
                pressTimer.current = null;
                onPlaybackSpeedChanged(1);
            }
        };

        const onWheel = ({ deltaY }) => {
            if (menusOpen || video.state.volume === null) return;

            if (deltaY > 0) {
                onVolumeChangeRequested(Math.max(video.state.volume - 5, 0));
            } else {
                if (video.state.volume < 100) {
                    onVolumeChangeRequested(Math.min(video.state.volume + 5, 100));
                }
            }
        };

        const onMouseDownHold = (e) => {
            if (e.button !== 0) return; // left mouse button only

            longPress.current = false;

            pressTimer.current = setTimeout(() => {
                longPress.current = true;
                onPlaybackSpeedChanged(2);
            }, HOLD_DELAY);
        };

        const onMouseUp = (e) => {
            if (e.button !== 0) return;

            clearTimeout(pressTimer.current);

            if (longPress.current) {
                onPlaybackSpeedChanged(1);
            }
        };

        if (routeFocused) {
            window.addEventListener('keyup', onKeyUp);
            window.addEventListener('keydown', onKeyDown);
            window.addEventListener('wheel', onWheel);
            window.addEventListener('mousedown', onMouseDownHold);
            window.addEventListener('mouseup', onMouseUp);
        }
        return () => {
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('wheel', onWheel);
            window.removeEventListener('mousedown', onMouseDownHold);
            window.removeEventListener('mouseup', onMouseUp);
        };
    }, [routeFocused, menusOpen, video.state.volume]);

    React.useEffect(() => {
        video.events.on('error', onError);
        video.events.on('ended', onEnded);
        video.events.on('subtitlesTrackLoaded', onSubtitlesTrackLoaded);
        video.events.on('extraSubtitlesTrackLoaded', onExtraSubtitlesTrackLoaded);
        video.events.on('extraSubtitlesTrackAdded', onExtraSubtitlesTrackAdded);
        video.events.on('implementationChanged', onImplementationChanged);

        return () => {
            video.events.off('error', onError);
            video.events.off('ended', onEnded);
            video.events.off('subtitlesTrackLoaded', onSubtitlesTrackLoaded);
            video.events.off('extraSubtitlesTrackLoaded', onExtraSubtitlesTrackLoaded);
            video.events.off('extraSubtitlesTrackAdded', onExtraSubtitlesTrackAdded);
            video.events.off('implementationChanged', onImplementationChanged);
        };
    }, []);

    React.useLayoutEffect(() => {
        return () => {
            setImmersedDebounced.cancel();
            onPlayRequestedDebounced.cancel();
            onPauseRequestedDebounced.cancel();
        };
    }, []);

    return (
        <div className={classnames(styles['player-container'], { [styles['overlayHidden']]: overlayHidden, [styles['force-landscape']]: orientationLocked })}
            onMouseDown={onContainerMouseDown}
            onMouseMove={onContainerMouseMove}
            onMouseOver={onContainerMouseMove}
            onMouseLeave={onContainerMouseLeave}>
            <Video
                ref={video.containerRef}
                className={styles['layer']}
                onClick={onVideoClick}
                onDoubleClick={onVideoDoubleClick}
            />
            {
                !video.state.loaded ?
                    <div className={classnames(styles['layer'], styles['background-layer'])}>
                        <img className={styles['image']} src={player?.metaItem?.content?.background} />
                    </div>
                    :
                    null
            }
            {
                (video.state.buffering || !video.state.loaded || (making !== null && !video.state.paused && standsAt(making, video.state.time))) && !error ?
                    <BufferingLoader
                        ref={bufferingRef}
                        className={classnames(styles['layer'], styles['buffering-layer'])}
                        started={video.state.loaded === true}
                        metaItem={player.metaItem}
                        progress={statistics.progress}
                        note={making !== null ? noteAt(making, video.state.time) : null}
                    />
                    :
                    null
            }
            {
                error !== null ?
                    <Error
                        ref={errorRef}
                        className={classnames(styles['layer'], styles['error-layer'])}
                        stream={video.state.stream}
                        {...error}
                    />
                    :
                    null
            }
            {
                menusOpen ?
                    <div className={styles['layer']} />
                    :
                    null
            }
            {
                video.state.volume !== null && overlayHidden ?
                    <VolumeChangeIndicator
                        muted={video.state.muted}
                        volume={video.state.volume}
                    />
                    :
                    null
            }
            <ContextMenu on={[video.containerRef, bufferingRef, errorRef]} autoClose>
                <OptionsMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    stream={player?.selected?.stream}
                    playbackDevices={playbackDevices}
                    extraSubtitlesTracks={video.state.extraSubtitlesTracks}
                    selectedExtraSubtitlesTrackId={video.state.selectedExtraSubtitlesTrackId}
                />
            </ContextMenu>
            <HorizontalNavBar
                className={classnames(styles['layer'], styles['nav-bar-layer'])}
                title={player.title !== null ? player.title : ''}
                backButton={true}
                fullscreenButton={true}
                onMouseMove={onBarMouseMove}
                onMouseOver={onBarMouseMove}
            />
            {
                player.metaItem?.type === 'Ready' ?
                    <SideDrawerButton
                        className={classnames(styles['layer'], styles['side-drawer-button-layer'])}
                        onClick={toggleSideDrawer}
                    />
                    :
                    null
            }
            <ControlBar
                className={classnames(styles['layer'], styles['control-bar-layer'])}
                paused={video.state.paused}
                time={video.state.time}
                duration={video.state.duration}
                buffered={making !== null && making.until !== null ? making.until : video.state.buffered}
                volume={video.state.volume}
                muted={video.state.muted}
                playbackSpeed={video.state.playbackSpeed}
                subtitlesTracks={video.state.subtitlesTracks.concat(video.state.extraSubtitlesTracks)}
                audioTracks={video.state.audioTracks}
                metaItem={player.metaItem}
                nextVideo={player.nextVideo}
                stream={player.selected !== null ? player.selected.stream : null}
                statistics={statistics}
                version={version}
                onPlayRequested={onPlayRequested}
                onPauseRequested={onPauseRequested}
                onNextVideoRequested={onNextVideoRequested}
                onMuteRequested={onMuteRequested}
                onUnmuteRequested={onUnmuteRequested}
                onVolumeChangeRequested={onVolumeChangeRequested}
                onSeekRequested={onSeekRequested}
                onToggleOptionsMenu={toggleOptionsMenu}
                onToggleSubtitlesMenu={toggleSubtitlesMenu}
                subtitlesSyncing={subtitleSync.status === useSubtitleSync.SYNC_STATUS.DOWNLOADING || subtitleSync.status === useSubtitleSync.SYNC_STATUS.LISTENING}
                onToggleAudioMenu={toggleAudioMenu}
                onToggleSpeedMenu={toggleSpeedMenu}
                onToggleVersionsMenu={toggleVersionsMenu}
                onToggleStatisticsMenu={toggleStatisticsMenu}
                onToggleSideDrawer={toggleSideDrawer}
                onToggleOrientation={platform.isMobile ? toggleOrientation : undefined}
                orientationLocked={orientationLocked}
                onMouseMove={onBarMouseMove}
                onMouseOver={onBarMouseMove}
                onTouchEnd={onContainerMouseLeave}
            />
            <Indicator
                className={classnames(styles['layer'], styles['indicator-layer'])}
                videoState={video.state}
                disabled={subtitlesMenuOpen}
                message={version !== null ? fullName(version) : null}
            />
            {
                nextVideoPopupOpen ?
                    <NextVideoPopup
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        metaItem={player.metaItem !== null && player.metaItem.type === 'Ready' ? player.metaItem.content : null}
                        nextVideo={player.nextVideo}
                        onDismiss={onDismissNextVideoPopup}
                        onNextVideoRequested={onNextVideoRequested}
                        countdown={autoNextCountdown !== null ? Math.ceil(autoNextCountdown) : null}
                    />
                    :
                    null
            }
            {
                !menusOpen && !nextVideoPopupOpen ?
                    <SkipButton
                        className={classnames(styles['layer'], styles['skip-layer'])}
                        segment={skipSegments.active}
                        notice={skipSegments.notice}
                        override={skipSegments.override}
                        onSkip={skipSegments.skip}
                        onUndo={skipSegments.undo}
                        onOverrideChange={skipSegments.setOverride}
                    />
                    :
                    null
            }
            {
                statisticsMenuOpen ?
                    <StatisticsMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        {...statistics}
                    />
                    :
                    null
            }
            <Transition when={sideDrawerOpen} name={'slide-left'}>
                <SideDrawer
                    className={classnames(styles['layer'], styles['side-drawer-layer'])}
                    metaItem={player.metaItem?.content}
                    seriesInfo={player.seriesInfo}
                    closeSideDrawer={closeSideDrawer}
                    selected={player.selected?.streamRequest?.path.id}
                />
            </Transition>
            {
                subtitlesMenuOpen ?
                    <SubtitlesMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        subtitlesTracks={video.state.subtitlesTracks}
                        selectedSubtitlesTrackId={video.state.selectedSubtitlesTrackId}
                        subtitlesOffset={video.state.subtitlesOffset}
                        subtitlesSize={video.state.subtitlesSize}
                        extraSubtitlesTracks={video.state.extraSubtitlesTracks}
                        selectedExtraSubtitlesTrackId={video.state.selectedExtraSubtitlesTrackId}
                        extraSubtitlesOffset={video.state.extraSubtitlesOffset}
                        extraSubtitlesDelay={video.state.extraSubtitlesDelay}
                        extraSubtitlesSize={video.state.extraSubtitlesSize}
                        onSubtitlesTrackSelected={onSubtitlesTrackSelected}
                        onExtraSubtitlesTrackSelected={onExtraSubtitlesTrackSelected}
                        onSubtitlesOffsetChanged={onSubtitlesOffsetChanged}
                        onSubtitlesSizeChanged={onSubtitlesSizeChanged}
                        onExtraSubtitlesOffsetChanged={onSubtitlesOffsetChanged}
                        onExtraSubtitlesDelayChanged={onExtraSubtitlesDelayChanged}
                        onExtraSubtitlesSizeChanged={onSubtitlesSizeChanged}
                        syncStatus={subtitleSync.status}
                        syncProgress={subtitleSync.progress}
                        syncError={subtitleSync.error}
                        onStartSync={subtitleSync.startSync}
                        onCancelSync={subtitleSync.cancelSync}
                    />
                    :
                    null
            }
            {
                audioMenuOpen ?
                    <AudioMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        audioTracks={video.state.audioTracks}
                        selectedAudioTrackId={video.state.selectedAudioTrackId}
                        onAudioTrackSelected={onAudioTrackSelected}
                    />
                    :
                    null
            }
            {
                speedMenuOpen ?
                    <SpeedMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        playbackSpeed={video.state.playbackSpeed}
                        onPlaybackSpeedChanged={onPlaybackSpeedChanged}
                    />
                    :
                    null
            }
            {
                versionsMenuOpen ?
                    <VersionsMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        versions={versions.versions}
                        shown={versions.shown}
                        onShow={versions.show}
                    />
                    :
                    null
            }
            {
                optionsMenuOpen ?
                    <OptionsMenu
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        stream={player.selected.stream}
                        playbackDevices={playbackDevices}
                        extraSubtitlesTracks={video.state.extraSubtitlesTracks}
                        selectedExtraSubtitlesTrackId={video.state.selectedExtraSubtitlesTrackId}
                    />
                    :
                    null
            }
        </div>
    );
};

Player.propTypes = {
    urlParams: PropTypes.shape({
        stream: PropTypes.string,
        streamTransportUrl: PropTypes.string,
        metaTransportUrl: PropTypes.string,
        type: PropTypes.string,
        id: PropTypes.string,
        videoId: PropTypes.string
    }),
    queryParams: PropTypes.instanceOf(URLSearchParams)
};

const PlayerFallback = () => (
    <div className={classnames(styles['player-container'])} />
);

module.exports = withCoreSuspender(Player, PlayerFallback);

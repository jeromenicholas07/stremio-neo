// Copyright (C) 2017-2026 Smart code 203358507

// Keeps downloaded subtitles in time with the video. It starts by itself when
// one is shown; the file's own subtitles are left alone.
//
// Releases of an episode differ by more than one shift (see timeline.js), so
// the delay follows a plan while the video plays.

const React = require('react');
const { checkExtractServer, extractEach, resolveMediaUrl, createAudioSession, TARGET_SAMPLE_RATE } = require('stremio/services/subtitleSync/audioExtractor');
const { loadCues } = require('stremio/services/subtitleSync/subtitleFile');
const { syncSubtitles } = require('stremio/services/subtitleSync/session');
const { delayAt } = require('stremio/services/subtitleSync/timeline');
const { recognise, warmUp } = require('stremio/services/subtitleSync/recogniser');
const { readSync, writeSync } = require('stremio/services/subtitleSync/syncStore');
const { fileKeyOf } = require('stremio/services/skipSegments/neighbours');
const { audioForSubtitles } = require('./subtitleChoice');

const SYNC_STATUS = {
    IDLE: 'idle',
    DOWNLOADING: 'downloading',
    LISTENING: 'listening',
    DONE: 'done',
    ERROR: 'error',
};

// Reads of the video at once. Each is ffmpeg pulling as fast as it can beside
// the player.
const READ_LANES = 4;
// A window of a file this heavy (20 Mbit/s, bytes a second) is a lot to pull
// beside it: fewer at once.
const HEAVY = 2.5e6;
const HEAVY_LANES = 2;
const MOST_FILES = 12;
const MOST_SECONDS = 30;
// A smaller move of the delay is not worth drawing the subtitles again.
const MOVE_MS = 40;

// Other files to compare with are not waited for longer than this.
const OTHERS_MS = 4000;

const trackKey = (track) => track.url || track.id;

// Reads windows of the video's audio: through the launcher's ffmpeg where it
// runs, else through the streaming server's transcoder, one at a time.
async function openAudio(streamingServerUrl, stream, audioIndex, lanes, signal) {
    if (await checkExtractServer()) {
        const { url, headers } = await resolveMediaUrl(streamingServerUrl, stream);
        return (starts, seconds) => extractEach(url, starts.map((start) => ({ start, duration: seconds })), headers, { lanes, signal, audioIndex })
            .map((reading) => reading.then(({ startTime, audio }) => ({ start: startTime, audio })));
    }
    const session = await createAudioSession(streamingServerUrl, stream);
    let turn = Promise.resolve();
    return (starts, seconds) => starts.map((start) => {
        const reading = turn.then(async () => {
            if (signal.aborted) throw new Error('Aborted');
            const { startTime, audio } = await session.getChunk(start, seconds);
            return { start: startTime, audio: audio.subarray(0, MOST_SECONDS * TARGET_SAMPLE_RATE) };
        });
        turn = reading.catch(() => null);
        return reading;
    });
}

/**
 * @param {{
 *   tracks: Array<object>, selectedId: string | null, chosenByViewer: () => boolean,
 *   selectTrack: (id: string) => void, setDelay: (ms: number) => void,
 *   audioTracks: Array<object>, selectedAudioId: string | null,
 *   streamingServerUrl: string, stream: object | null, time: number | null, duration: number | null, delay: number | null,
 * }} props - downloaded subtitle tracks; times in ms. Another track than the
 *   selected one may be shown when it fits better, unless the viewer chose it
 */
const useSubtitleSync = ({ tracks, selectedId, chosenByViewer, selectTrack, setDelay, audioTracks, selectedAudioId, streamingServerUrl, stream, time, duration, delay }) => {
    const [status, setStatus] = React.useState(SYNC_STATUS.IDLE);
    const [progress, setProgress] = React.useState(0);
    const [error, setError] = React.useState(null);
    const [plan, setPlan] = React.useState(null);

    const latest = React.useRef(null);
    latest.current = { tracks, chosenByViewer, selectTrack, setDelay, audioTracks, selectedAudioId, streamingServerUrl, stream, time, duration, delay };
    // The viewer's own correction on top of the plan.
    const trim = React.useRef(0);
    const applied = React.useRef(null);
    const running = React.useRef(null);
    // The track the sync shows itself: selecting it must not start another.
    const shown = React.useRef(null);

    const stop = React.useCallback(() => {
        if (running.current) running.current.abort();
        running.current = null;
    }, []);

    const follow = React.useCallback((id, next) => {
        const { selectTrack, setDelay, time } = latest.current;
        if (shown.current !== id) {
            shown.current = id;
            selectTrack(id);
        }
        const delay = delayAt(next, time || 0) + trim.current;
        applied.current = delay;
        setDelay(delay);
        setPlan(next);
    }, []);

    const start = React.useCallback(async (id, again) => {
        stop();
        const { tracks, chosenByViewer, audioTracks, selectedAudioId, streamingServerUrl, stream, time, duration } = latest.current;
        const track = tracks.find((other) => other.id === id);
        if (!track || !stream || !streamingServerUrl) return;
        shown.current = id;
        trim.current = 0;
        setError(null);
        setProgress(0);

        const hints = stream.behaviorHints || {};
        const incognito = typeof hints.bingeGroup === 'string' && hints.bingeGroup.startsWith('incognito');
        const file = fileKeyOf(stream);
        const canSwitch = !chosenByViewer();
        if (!again && !incognito) {
            const known = readSync(file);
            const at = known && tracks.find((other) => trackKey(other) === known.track);
            if (at && (at.id === id || canSwitch)) {
                trim.current = known.trim || 0;
                follow(at.id, known.plan);
                setStatus(SYNC_STATUS.DONE);
                return;
            }
        }

        const controller = new AbortController();
        const { signal } = controller;
        running.current = controller;
        const live = () => running.current === controller && !signal.aborted;
        const before = latest.current.delay || 0;
        let moved = false;
        setStatus(SYNC_STATUS.LISTENING);
        try {
            const audio = audioForSubtitles(track, audioTracks, selectedAudioId);
            if (audio === null) throw new Error('The video isn’t spoken in the language of these subtitles');

            const heavy = Boolean(hints.videoSize && duration && hints.videoSize / (duration / 1000) > HEAVY);
            const speech = {
                language: audio.language,
                onDownload: (percent) => {
                    if (!live()) return;
                    setStatus(percent === null ? SYNC_STATUS.LISTENING : SYNC_STATUS.DOWNLOADING);
                    if (percent !== null) setProgress(percent);
                },
            };
            warmUp(speech);

            const same = canSwitch ? tracks.filter((other) => other.id !== id && other.lang === track.lang && !other.local) : [];
            const [read, ...loaded] = await Promise.all([
                openAudio(streamingServerUrl, stream, audio.index, heavy ? HEAVY_LANES : READ_LANES, signal),
                loadCues(track, signal),
                ...same.slice(0, MOST_FILES - 1).map((other) => Promise.race([
                    loadCues(other, signal).catch(() => []),
                    new Promise((resolve) => setTimeout(() => resolve([]), OTHERS_MS)),
                ])),
            ]);
            if (!live()) return;
            const candidates = [track, ...same];
            const seen = new Set();
            const files = loaded.map((cues, i) => ({ track: candidates[i], id: candidates[i].id, cues })).filter(({ cues }, i) => {
                // Add-ons list the same file many times over.
                const text = `${cues.length}|${cues.slice(0, 40).map(({ start, text }) => `${start}${text}`).join('')}`;
                if (seen.has(text) || (i > 0 && cues.length === 0)) return false;
                seen.add(text);
                return true;
            });

            const result = await syncSubtitles({
                files,
                current: 0,
                canSwitch: files.length > 1,
                position: (time || 0) / 1000,
                duration: duration ? duration / 1000 : null,
                read,
                recognise: (pcm) => recognise(pcm, speech),
                onProgress: (share) => { if (live()) setProgress(Math.round(share * 100)); },
                onPlan: ({ file: index, plan }) => {
                    if (!live()) return;
                    moved = true;
                    follow(files[index].id, plan);
                },
                signal,
            });
            if (!live()) return;
            if (result === null) throw new Error('These subtitles don’t match what is said in the video');
            if (!incognito) writeSync(file, { track: trackKey(files[result.file].track), plan: result.plan, trim: trim.current });
            setStatus(SYNC_STATUS.DONE);
        } catch (failure) {
            if (!live()) return;
            console.warn('[SubtitleSync]', failure && failure.message);
            // A first correction the rest of the video did not bear out.
            if (moved) {
                setPlan(null);
                applied.current = null;
                latest.current.setDelay(shown.current === id ? before : 0);
            }
            setError((failure && failure.message) || 'Sync failed');
            setStatus(SYNC_STATUS.ERROR);
        } finally {
            if (running.current === controller) running.current = null;
        }
    }, [stop, follow]);

    // By itself, once per track shown and only when the video plays: before
    // that neither the position nor the audio tracks are known.
    const streamId = stream ? (stream.url || `${stream.infoHash}:${stream.fileIdx}`) : null;
    const playing = typeof time === 'number' && streamId !== null && Boolean(streamingServerUrl);
    React.useEffect(() => {
        if (selectedId !== null && selectedId === shown.current) return undefined;
        stop();
        shown.current = null;
        applied.current = null;
        trim.current = 0;
        setPlan(null);
        setError(null);
        setStatus(SYNC_STATUS.IDLE);
        if (selectedId === null || !playing) return undefined;
        // The add-ons' lists come in one after another.
        const timer = setTimeout(() => start(selectedId, false), 300);
        return () => clearTimeout(timer);
    }, [selectedId, streamId, playing, start, stop]);

    // Follow the plan as the video plays. A new plan is always applied:
    // showing its track has just put the delay back to zero.
    const followed = React.useRef(null);
    React.useEffect(() => {
        if (plan === null || typeof time !== 'number') return;
        const delay = delayAt(plan, time) + trim.current;
        if (followed.current === plan && applied.current !== null && Math.abs(delay - applied.current) < MOVE_MS) return;
        followed.current = plan;
        applied.current = delay;
        latest.current.setDelay(delay);
    }, [plan, time]);

    React.useEffect(() => stop, [stop]);

    /** The viewer moves the subtitles. False when there is no plan to move. */
    const adjust = React.useCallback((delay) => {
        if (plan === null) return false;
        const { stream, time, tracks, setDelay } = latest.current;
        trim.current = delay - delayAt(plan, time || 0);
        applied.current = delay;
        setDelay(delay);
        const track = tracks.find(({ id }) => id === shown.current);
        const known = stream && readSync(fileKeyOf(stream));
        if (track && known && known.track === trackKey(track)) writeSync(fileKeyOf(stream), { ...known, trim: trim.current });
        return true;
    }, [plan]);

    const startSync = React.useCallback(() => {
        if (shown.current !== null || selectedId !== null) start(selectedId || shown.current, true);
    }, [start, selectedId]);
    const cancelSync = React.useCallback(() => {
        stop();
        setStatus(SYNC_STATUS.IDLE);
        setError(null);
    }, [stop]);

    return { status, progress, error, active: plan !== null, adjust, startSync, cancelSync };
};

useSubtitleSync.SYNC_STATUS = SYNC_STATUS;

module.exports = useSubtitleSync;

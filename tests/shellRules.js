// What the Shell lets the page tell its player, as in stremio-shell-ng 5.0.31
// (src/stremio_app/stremio_player/communication.rs). Anything else it drops
// without a word: no film, no error. A stand-in that takes more hides that.

const PROPS = [
    'pause', 'paused-for-cache', 'seeking', 'eof-reached', 'keepaspect', 'sub-bold',
    'aid', 'vid', 'sid',
    'audio-delay', 'time-pos', 'mute', 'volume', 'duration', 'sub-delay', 'sub-scale', 'cache-buffering-state', 'demuxer-cache-time', 'sub-pos', 'speed', 'panscan',
    'audio-spdif', 'ffmpeg-version', 'force-media-title', 'hwdec', 'input-default-bindings', 'input-vo-keyboard', 'metadata', 'mpv-version', 'osc', 'path',
    'sub-ass-override', 'sub-back-color', 'sub-border-color', 'sub-color', 'track-list', 'vf', 'video-params', 'vo',
];
const START = /^start=\+\d+(\.\d+)?$/;

function takesCommand(command) {
    if (!Array.isArray(command) || !command.every((part) => typeof part === 'string')) return false;
    const [name, ...rest] = command;
    if (name === 'stop') return rest.length === 0;
    if (name === 'loadfile') {
        const [, mode, ...after] = rest;
        return rest.length === 1 || (mode === 'replace' && START.test(after[after.length - 1]) && (after.length === 1 || (after.length === 2 && after[0] === '-1')));
    }
    if (name === 'sub-add') return rest.length === 4 && rest[1] === 'auto';
    if (name === 'sub-remove') return rest.length === 1 && /^[1-9]\d*$/.test(rest[0]);
    return false;
}

/** Whether the Shell does anything with this message at all. */
function shellTakes(event, args) {
    if (event === 'mpv-command') return takesCommand(args);
    if (event === 'mpv-observe-prop') return PROPS.includes(args);
    if (event === 'mpv-set-prop') return Array.isArray(args) && args.length === 2 && PROPS.includes(args[0]) && ['boolean', 'string', 'number'].includes(typeof args[1]);
    return event === 'mpv-set-gpu-video-processing' && typeof args === 'boolean';
}

module.exports = { shellTakes };

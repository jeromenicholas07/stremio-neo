// Copyright (C) 2017-2026 Smart code 203358507

// Speech to words with their times, in a worker (whisperWorker). The model
// stays loaded for a while after its last use, then its memory is given back.

const IDLE_MS = 60 * 1000;
// The worker says something at least this often while it works, also while the
// model downloads for the first time.
const SILENCE_MS = 60 * 1000;

let worker = null;
let idleTimer = null;
let nextId = 1;
const pending = new Map();

function stopWorker(error) {
    clearTimeout(idleTimer);
    if (worker) worker.terminate();
    worker = null;
    pending.forEach(({ reject, timer }) => { clearTimeout(timer); reject(error); });
    pending.clear();
}

function startWorker() {
    if (worker) return worker;
    const { origin } = window.location;
    // eslint-disable-next-line no-undef
    const publicPath = __webpack_public_path__ || '/';
    const scriptUrl = `${origin}${publicPath}${process.env.COMMIT_HASH}/scripts/whisperWorker.js`;
    const shim = `if(typeof document==="undefined"){globalThis.document={baseURI:"${origin}/",currentScript:null};}`;
    worker = new Worker(URL.createObjectURL(new Blob([`${shim}importScripts("${scriptUrl}");`], { type: 'application/javascript' })));
    worker.onmessage = ({ data }) => {
        const entry = pending.get(data.id);
        if (!entry) return;
        entry.alive();
        if (data.type === 'download') {
            if (entry.onDownload) entry.onDownload(data.percent);
            return;
        }
        if (data.type === 'loaded') {
            if (entry.onDownload) entry.onDownload(null);
            return;
        }
        pending.delete(data.id);
        clearTimeout(entry.timer);
        if (pending.size === 0) idleTimer = setTimeout(() => stopWorker(new Error('Idle')), IDLE_MS);
        if (data.type === 'words') entry.resolve(data.words);
        else entry.reject(new Error(data.error || 'Speech recognition failed'));
    };
    worker.onerror = (event) => stopWorker(new Error((event && event.message) || 'The speech worker failed'));
    return worker;
}

/**
 * @param {Float32Array} audio - 16 kHz mono, up to 30 s
 * @param {{ language: string, onDownload?: (percent: number | null) => void }} options -
 *   two-letter code of what is spoken; `onDownload` runs while the model downloads
 * @returns {Promise<Array<{ text: string, start: number, end: number }>>} seconds from the start of `audio`
 */
function recognise(audio, { language, onDownload }) {
    return new Promise((resolve, reject) => {
        clearTimeout(idleTimer);
        const id = nextId++;
        const entry = { resolve, reject, onDownload, timer: null };
        entry.alive = () => {
            clearTimeout(entry.timer);
            entry.timer = setTimeout(() => stopWorker(new Error('Speech recognition stalled')), SILENCE_MS);
        };
        pending.set(id, entry);
        entry.alive();
        startWorker().postMessage({ id, audio, language });
    });
}

/** Loads the model, and runs it once so its first real run is quick. For while the audio is on its way. */
function warmUp(options) {
    return recognise(new Float32Array(16000), options).then(() => null, () => null);
}

module.exports = { recognise, warmUp };

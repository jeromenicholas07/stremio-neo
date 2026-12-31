// AI Enhance in words: the levels, how long they take, and where one is.
// The work itself is done on this PC by the download engine, which calls it a
// remaster (downloads/remaster.js).

const { formatBytes, formatTimeLeft, percentOf } = require('../downloads/format');
const { powerOf, shortName } = require('./cards');

const LEVELS = [
    { id: 'quick', name: 'Quick', gives: 'Clean and steady, less fine detail' },
    { id: 'standard', name: 'Standard', gives: 'Natural faces and fabric, close to the copy' },
    { id: 'best', name: 'Best', gives: 'Adds lifelike skin, hair and fabric' },
    { id: 'ultra', name: 'Ultra', gives: 'Best for every single frame, steadiest in fast action' },
];
const DEFAULT_LEVEL = 'standard';
// Not a quality like those: for a clean film, which is only made larger.
const UPSCALE = 'uhd';
const levelName = (id) => (id === UPSCALE ? '4K' : (LEVELS.find((level) => level.id === id) || LEVELS[1]).name);

// Frames a second for a full 1920 x 1080 picture on an RTX 5070 Ti: until Neo
// has tried this PC itself.
const REFERENCE = { quick: 24, standard: 15, best: 8.5, ultra: 4.8 };
const SOUND = 12; // seconds of sound cleaned in one
const RATE = 24;
// Where nobody says how long it is.
const USUAL = { movie: { seconds: 2 * 3600, name: 'a two-hour film' }, series: { seconds: 45 * 60, name: 'a 45-minute episode' } };
const usual = (type) => USUAL[type] || USUAL.movie;
// Films are mostly wide, so there is less picture to do than in a show.
const SHARE = { movie: 0.77, series: 1 };
// Bytes a second of a film in 4K, for a full picture.
const LARGE_BYTES = 4000000;

/** "2h 7min", "127 min" or "2:07:00" in seconds; null when it says nothing. */
function secondsOf(runtime) {
    const text = String(runtime || '');
    const clock = /^(\d+):(\d\d)(?::(\d\d))?$/.exec(text.trim());
    if (clock) return clock[3] === undefined ? (Number(clock[1]) * 60 + Number(clock[2])) * 60 : Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    const hours = /(\d+)\s*h/i.exec(text);
    const minutes = /(\d+)\s*m/i.exec(text) || (hours ? null : /^\s*(\d+)\s*$/.exec(text));
    const seconds = (hours ? Number(hours[1]) * 3600 : 0) + (minutes ? Number(minutes[1]) * 60 : 0);
    return seconds > 0 ? seconds : null;
}

/**
 * How long a level takes, in seconds; null for 4K until Neo has tried it here.
 * @param {string} level
 * @param {{ seconds: number | null, type: string }} film
 * @param {object | null} speeds - of this PC, from the engine
 * @param {object | null} [card] - its graphics card: what it is likely to do until it was tried
 */
function estimate(level, { seconds, type }, speeds, card = null) {
    const speed = (speeds && speeds[level]) || REFERENCE[level] * (powerOf(card, level) || 1);
    if (!speed) return null;
    return (seconds || usual(type).seconds) * RATE * (SHARE[type] || 1) / speed;
}

/** How long cleaning the sound takes on top, in seconds. */
function estimateSound({ seconds, type }, speeds, card = null) {
    const speed = speeds && speeds.standard ? speeds.standard / REFERENCE.standard : powerOf(card) || 1;
    return (seconds || usual(type).seconds) / SOUND / speed;
}

/** What the times are based on, in words. */
function basisText(speeds, card) {
    if (speeds !== null) return 'for your graphics card';
    return powerOf(card) !== null ? `estimated for your ${shortName(card)} until Neo has tried it` : 'rough until Neo has tried your graphics card';
}

/** About how large a film in 4K gets. */
const upscaledBytes = ({ seconds, type }) => (seconds || usual(type).seconds) * LARGE_BYTES * (SHARE[type] || 1);

/** "about 2 h 10 min": no more exact than it can be. */
function aboutText(seconds) {
    const minutes = seconds / 60;
    const step = minutes < 20 ? 1 : minutes < 60 ? 5 : minutes < 240 ? 10 : 30;
    const rounded = Math.max(1, Math.round(minutes / step) * step);
    const hours = Math.floor(rounded / 60);
    return `about ${[hours > 0 ? `${hours} h` : null, rounded % 60 > 0 ? `${rounded % 60} min` : null].filter(Boolean).join(' ')}`;
}

const UNFIT = {
    'no-card': 'AI Enhance needs an NVIDIA RTX graphics card with 8 GB of memory or more. This PC has no NVIDIA card.',
    'small-card': 'AI Enhance needs an NVIDIA RTX graphics card with 8 GB of memory or more. The one in this PC can’t do it.',
    'old-driver': 'AI Enhance needs a newer NVIDIA driver. Update it in the NVIDIA app, then start Neo again.',
};
const unfitText = (reason) => UNFIT[reason] || null;

const SETUP_FAILURES = {
    space: 'There isn’t enough space on the drive for the AI. Free about 20 GB, then try again.',
    connection: 'The connection was lost while the AI was downloading. It goes on from there when you try again.',
    damaged: 'A file arrived damaged. Try again: only that one is downloaded anew.',
    libraries: 'The AI doesn’t start on this PC. Installing Microsoft’s “Visual C++ Redistributable (x64)” usually helps.',
};

function setupText({ setup, testing }) {
    if (testing) return `Trying the AI out on this PC, ${testing.step} of ${testing.steps}`;
    if (setup.running) return setup.stage === 'unpacking' ? 'Installing the AI' : `Downloading the AI, ${formatBytes(setup.received)} of ${formatBytes(setup.size)}`;
    if (setup.failure) return SETUP_FAILURES[setup.failure] || 'The AI couldn’t be installed. Try again.';
    return null;
}

const WAITING = {
    // This and 'soon' only from an engine from before 2026-12-30: it no longer stops for a film.
    watching: 'Paused while you watch',
    busy: 'Paused while something runs full screen',
    battery: 'Paused until the PC is plugged in',
    hot: 'Paused for the graphics card to cool down',
    running: 'Waiting for the one before to end',
    space: 'Waiting for space on the drive',
    again: 'Interrupted, trying again',
    playing: 'Goes on once you close the film',
};
const WORKING = { studying: 'Looking at the film', starting: 'Starting the AI', finishing: 'Putting the film together' };
const ERRORS = {
    hdr: 'This copy is HDR, which is left as it is',
    sharp: 'This copy is as good as 4K already',
    unreadable: 'The film’s file can’t be read',
    card: 'The graphics card doesn’t have enough memory for this level. Try a lower one.',
    'no-card': 'The graphics card isn’t answering. Restart the PC, then try again.',
};

/** The levels asked for of a download, each with the stream that plays it once it is ready. */
function levelsOf(item) {
    if (!item) return [];
    if (Array.isArray(item.remasters)) return item.remasters;
    // An engine from before there could be several.
    return item.remaster ? [{ ...item.remaster, play: item.remaster.ready ? item.play : null }] : [];
}

/** Whether another level would replace the one there is: the engine is older than this page until Neo is started again. */
const mustRestart = (engine, levels) => engine.several !== true && levels.length > 0;
/** Whether the engine can make a clean film larger; one from before 2027 can't. */
const canUpscale = (engine) => engine.setup.needs[UPSCALE] !== undefined;

/**
 * What goes on with the AI, as far as it is why this level waits: another
 * level may be the one that needs what is being fetched. An older engine
 * doesn't say whose it is.
 */
function setupOf({ needsAi }, engine) {
    if (!engine) return null;
    return engine.testing || needsAi !== false ? setupText(engine) : null;
}

// Finished, but the engine plays it only while the film it was made from is here.
const UNPLAYABLE = { drive: 'Its drive isn’t connected', file: 'Its downloaded film is gone. Download it again to play this.' };
const isPlayable = ({ ready, play }) => ready && play !== null;

// The film has to be here first.
const DOWNLOAD = { paused: 'Waiting: the film’s download is paused', error: 'Waiting: the film couldn’t be downloaded' };

/**
 * One line on where a level is.
 * @param {object} remaster - one of `levelsOf`
 * @param {object} item - the download it is of
 * @param {object | null} engine - the engine's own state (`state.remaster`)
 */
function statusText(remaster, item, engine) {
    const { level, status, reason, percent, soundPercent, missing } = remaster;
    switch (status) {
        case 'done': return isPlayable(remaster) ? 'Ready to play' : UNPLAYABLE[item.missing] || 'Can be played once the film is downloaded again';
        case 'paused': return percent > 0 ? `Paused at ${percent}%` : 'Paused';
        case 'error':
            if (level === UPSCALE && reason === 'card') return 'The graphics card doesn’t have enough memory for 4K';
            return ERRORS[reason] || (level === UPSCALE ? 'It stopped with an error. Try again.' : 'It stopped with an error. Try again, or choose another level.');
        case 'working':
            if (reason === 'sound') return `Cleaning the sound, ${soundPercent || 0}%`;
            if (WORKING[reason]) return WORKING[reason];
            return `${level === UPSCALE ? 'Upscaling' : 'Enhancing'}, ${percent}%`;
        default: {
            const setup = setupOf(remaster, engine);
            if (item.status === 'downloading') return `Downloading the film, ${percentOf(item)}%`;
            if (item.status !== 'done') return DOWNLOAD[item.status] || 'Waiting for the film to download';
            if (setup) return setup;
            if (reason === 'memory') return missing > 0 ? `Waiting for memory: close a few apps (about ${Math.ceil(missing)} GB short)` : 'Waiting for free memory. Closing a few apps helps';
            if (reason === 'soon') return percent > 0 ? `Goes on in a moment (${percent}%)` : 'Starts in a moment';
            if (WAITING[reason]) return percent > 0 ? `${WAITING[reason]} (${percent}%)` : WAITING[reason];
            return percent > 0 ? `Waiting for its turn, ${percent}%` : 'Waiting for its turn';
        }
    }
}

/**
 * What its play button says. A level can be watched while it is made, once its
 * first minutes are there: `early` says how far that is.
 */
function playText({ level, early }) {
    if (!early) return `Play it enhanced, ${levelName(level)}`;
    if (early.open) return `Play it while the AI works on it: the first ${Math.floor(early.until / 60000)} minutes are ready`;
    return early.wait !== null ? `Can be played in ${aboutText(early.wait)}` : 'Can be played once its first minutes are ready';
}

/** Beside the status of one that isn't finished: until it can be watched, then until all of it is there. */
function asideText({ status, early, secondsLeft }) {
    if (status !== 'working') return undefined;
    if (early && !early.open) return early.wait !== null ? `Play in ${aboutText(early.wait)}` : undefined;
    return secondsLeft !== null ? formatTimeLeft(secondsLeft) : undefined;
}

/** Whether the AI a level needs couldn't be put on this PC: it doesn't go on until that is tried again. */
const setupFailed = ({ status, needsAi }, engine) => status === 'waiting' && needsAi !== false && Boolean(engine && !engine.setup.running && engine.setup.failure);

/** How far a level's bar is, in percent. */
const progressOf = ({ status, reason, percent, soundPercent, needsAi }, item, engine) => {
    const { setup } = engine;
    if (item.status !== 'done') return percentOf(item);
    if (status === 'waiting' && needsAi !== false && setup.running && setup.size > 0) return Math.min(100, setup.received / setup.size * 100);
    return reason === 'sound' && soundPercent !== null ? soundPercent : percent;
};
/** Whether cancelling would throw work away. */
const hasWork = ({ status, ready, percent }) => status !== 'done' && !ready && percent > 0;
const isActive = ({ status }) => ['waiting', 'working'].includes(status);

module.exports = { LEVELS, DEFAULT_LEVEL, UPSCALE, upscaledBytes, canUpscale, levelName, levelsOf, mustRestart, secondsOf, usual, progressOf, isPlayable, playText, asideText, hasWork, estimate, estimateSound, basisText, aboutText, unfitText, setupText, setupFailed, statusText, isActive };

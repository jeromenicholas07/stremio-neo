// Which titles "4K Enhance" is on for, and what was found out about
// the files played, so a film started again looks right from its first frame.

const { fileKeyOf, sizeOf } = require('../skipSegments/neighbours');

const TITLES_KEY = 'neo_enhance_titles';
// Of a new kind since dark scenes are corrected one by one: what was found
// before that says nothing about them.
const FILES_KEY = 'neo_enhance_studies';
const OLD_FILES_KEY = 'neo_enhance_files';
const CHOICES_KEY = 'neo_enhance_choices';
const CHANGE_EVENT = 'neo-enhance-changed';
const STUDY_EVENT = 'neo-enhance-studied';
const KEEP_FILES = 150;
const KEEP_TITLES = 200;

// What could not be stored, which happens in the Shell's window: kept for as
// long as the page is open.
const unsaved = new Map();

function read(key) {
    if (unsaved.has(key)) return unsaved.get(key);
    try {
        const list = JSON.parse(localStorage.getItem(key));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function write(key, list) {
    try {
        localStorage.setItem(key, JSON.stringify(list));
        unsaved.delete(key);
    } catch {
        unsaved.set(key, list);
    }
}

try { localStorage.removeItem(OLD_FILES_KEY); } catch { /* it only takes room */ }

const isEnhanced = (metaId) => Boolean(metaId) && read(TITLES_KEY).includes(metaId);

function setEnhanced(metaId, on) {
    if (!metaId) return;
    const others = read(TITLES_KEY).filter((id) => id !== metaId);
    write(TITLES_KEY, on ? others.concat(metaId).slice(-KEEP_TITLES) : others);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

// A number for a text: an address can hold a private key, so it is not kept.
function numberOf(text) {
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
    return sum.toString(36);
}

/**
 * What a file's study is kept under. With both a name and a size it is known
 * wherever it comes from. Without the size from the add-on, the one in its
 * text has to do, for this title. Many are just "video.mp4" of no known size:
 * those are told apart by address, or one film would get another's colors.
 */
function studyKeyOf(titleId, stream) {
    const { filename, videoSize } = stream.behaviorHints || {};
    const file = fileKeyOf(stream);
    if (filename && videoSize) return file;
    // Some add-ons make a new address each time they are asked.
    if (filename && sizeOf(stream) !== null) return [file, titleId || '', sizeOf(stream)].join('|');
    // Written one way: an add-on's list and the player spell some letters
    // differently.
    let address = stream.url || '';
    try { address = new URL(address).href; } catch { /* a torrent has none */ }
    return [file, titleId || '', numberOf(`${address}${stream.infoHash || ''}${stream.fileIdx ?? ''}`)].join('|');
}

/** The copy picked by hand for a film or episode: `{ key, name, detail }`, or null. */
function loadChoice(id) {
    const entry = read(CHOICES_KEY).find(([key]) => key === id);
    return entry ? entry[1] : null;
}

function saveChoice(id, choice) {
    const others = read(CHOICES_KEY).filter(([key]) => key !== id);
    write(CHOICES_KEY, choice !== null ? others.concat([[id, choice]]).slice(-KEEP_TITLES) : others);
}

function loadStudy(fileKey) {
    const entry = read(FILES_KEY).find(([key]) => key === fileKey);
    return entry ? entry[1] : null;
}

// Asked for by every row of a long list of streams, so not read each time.
let studied = null;
function isStudied(fileKey) {
    if (studied === null) studied = new Set(read(FILES_KEY).map(([key]) => key));
    return studied.has(fileKey);
}

function saveStudy(fileKey, study) {
    studied = null;
    write(FILES_KEY, read(FILES_KEY).filter(([key]) => key !== fileKey).concat([[fileKey, study]]).slice(-KEEP_FILES));
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(STUDY_EVENT));
}

module.exports = { CHANGE_EVENT, STUDY_EVENT, read, write, isEnhanced, setEnhanced, studyKeyOf, loadChoice, saveChoice, loadStudy, isStudied, saveStudy };

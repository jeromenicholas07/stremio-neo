// Which titles "4K Enhance" is on for, and what was found out about
// the files played, so a film started again looks right from its first frame.

const TITLES_KEY = 'neo_enhance_titles';
const FILES_KEY = 'neo_enhance_files';
const CHANGE_EVENT = 'neo-enhance-changed';
const KEEP_FILES = 50;
const KEEP_TITLES = 200;

function read(key) {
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
    } catch { /* full: only forgotten sooner */ }
}

const isEnhanced = (metaId) => Boolean(metaId) && read(TITLES_KEY).includes(metaId);

function setEnhanced(metaId, on) {
    if (!metaId) return;
    const others = read(TITLES_KEY).filter((id) => id !== metaId);
    write(TITLES_KEY, on ? others.concat(metaId).slice(-KEEP_TITLES) : others);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

function loadStudy(fileKey) {
    const entry = read(FILES_KEY).find(([key]) => key === fileKey);
    return entry ? entry[1] : null;
}

function saveStudy(fileKey, study) {
    write(FILES_KEY, read(FILES_KEY).filter(([key]) => key !== fileKey).concat([[fileKey, study]]).slice(-KEEP_FILES));
}

module.exports = { CHANGE_EVENT, isEnhanced, setEnhanced, loadStudy, saveStudy };

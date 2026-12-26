// Which titles "4K Enhance" is on for, and the color corrections worked out
// so far, so a film started again looks right from its first frame.

const TITLES_KEY = 'neo_enhance_titles';
const GRADES_KEY = 'neo_enhance_grades';
const CHANGE_EVENT = 'neo-enhance-changed';
const KEEP_GRADES = 50;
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

function loadGrade(fileKey) {
    const entry = read(GRADES_KEY).find(([key]) => key === fileKey);
    return entry ? entry[1] : null;
}

function saveGrade(fileKey, grade) {
    write(GRADES_KEY, read(GRADES_KEY).filter(([key]) => key !== fileKey).concat([[fileKey, grade]]).slice(-KEEP_GRADES));
}

module.exports = { CHANGE_EVENT, isEnhanced, setEnhanced, loadGrade, saveGrade };

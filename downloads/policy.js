// Downloads: the rules, as pure functions.
//
// Nothing here touches the disk or the network, so every rule about space,
// what may be removed and what runs next can be tested on its own
// (tests/downloadsPolicy.spec.js). engine.js does the work these decide on.

const path = require('path');

const MB = 1024 * 1024;
const GB = 1024 * MB;

const DEFAULT_SETTINGS = {
    // null until the first start works it out from the free space (defaultLimit).
    limitBytes: null,
    floorBytes: 20 * GB,
    autoEnabled: false,
    autoShows: 3,
    autoEpisodes: 2,
    autoMaxQuality: '1080p',
    autoMinSeeders: 5,
    autoMaxEpisodeBytes: 5 * GB,
    autoMaxMovieBytes: 15 * GB,
    // null: whatever the interface uses as the subtitles language.
    subtitleLanguages: null,
    removeAfterWatching: false,
    keepRunning: false,
};

const MAX_LIMIT_BYTES = 50 * GB;
const AUTO_QUALITIES = ['720p', '1080p', '2160p'];

// 50 GB, or a quarter of the free space when that is smaller.
function defaultLimit(freeBytes) {
    if (!Number.isFinite(freeBytes) || freeBytes <= 0) return MAX_LIMIT_BYTES;
    return Math.min(MAX_LIMIT_BYTES, Math.floor(freeBytes / 4));
}

function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (value === null || value === '' || !Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
}

// Keeps only known settings, each inside its range; anything else keeps its
// previous value.
function mergeSettings(current, patch) {
    const base = { ...DEFAULT_SETTINGS, ...(current || {}) };
    const next = { ...base };
    const input = patch && typeof patch === 'object' ? patch : {};
    if ('limitBytes' in input) next.limitBytes = clampInt(input.limitBytes, GB, 100 * 1024 * GB, base.limitBytes);
    if ('floorBytes' in input) next.floorBytes = clampInt(input.floorBytes, 2 * GB, 1024 * GB, base.floorBytes);
    if ('autoShows' in input) next.autoShows = clampInt(input.autoShows, 1, 10, base.autoShows);
    if ('autoEpisodes' in input) next.autoEpisodes = clampInt(input.autoEpisodes, 1, 5, base.autoEpisodes);
    if ('autoMinSeeders' in input) next.autoMinSeeders = clampInt(input.autoMinSeeders, 1, 100, base.autoMinSeeders);
    if ('autoMaxEpisodeBytes' in input) next.autoMaxEpisodeBytes = clampInt(input.autoMaxEpisodeBytes, 100 * MB, 100 * GB, base.autoMaxEpisodeBytes);
    if ('autoMaxMovieBytes' in input) next.autoMaxMovieBytes = clampInt(input.autoMaxMovieBytes, 100 * MB, 200 * GB, base.autoMaxMovieBytes);
    if (AUTO_QUALITIES.includes(input.autoMaxQuality)) next.autoMaxQuality = input.autoMaxQuality;
    ['autoEnabled', 'removeAfterWatching', 'keepRunning'].forEach((key) => {
        if (typeof input[key] === 'boolean') next[key] = input[key];
    });
    if (input.subtitleLanguages === null) next.subtitleLanguages = null;
    if (Array.isArray(input.subtitleLanguages)) {
        next.subtitleLanguages = input.subtitleLanguages
            .filter((lang) => typeof lang === 'string' && /^[a-z]{2,3}$/i.test(lang))
            .map((lang) => lang.toLowerCase())
            .slice(0, 5);
    }
    return next;
}

// ─── Space ───────────────────────────────────────────────────────────────

// Bytes of a download that are on the disk now.
function bytesOnDisk(item) {
    if (!item || item.missing) return 0;
    const made = (item.remasters || []).reduce((sum, remaster) => sum + (remaster.made ? remaster.size || 0 : 0), 0);
    return (item.status === 'done' ? item.size || 0 : item.received || 0) + made;
}

// A download that has been given its room and still counts for its full size,
// so a second one can't be promised the same space.
function isReserved(item) {
    return Boolean(item) && item.status !== 'done' && item.reserved === true && item.size > 0;
}

function usedBytes(items) {
    return (items || []).reduce((sum, item) => sum + bytesOnDisk(item), 0);
}

// What the limit is measured against: finished files, plus unfinished ones at
// their full size once they have been given room.
function committedBytes(items, exceptId) {
    return (items || []).reduce((sum, item) => {
        if (item.id === exceptId) return sum;
        return sum + (isReserved(item) ? item.size : bytesOnDisk(item));
    }, 0);
}

// While a torrent downloads, Stremio's server keeps a second copy in its own
// cache, so its remaining bytes land on the disk twice.
function diskFactor(item) {
    return item && item.kind === 'torrent' ? 2 : 1;
}

function driveOf(file) {
    return path.win32.parse(String(file || '')).root.toLowerCase();
}

function stillToWrite(item) {
    return Math.max(0, (item.size || 0) - (item.received || 0)) * diskFactor(item);
}

// Automatic downloads that have been watched, oldest first. Nothing else is
// ever offered: not a manual download, not an unwatched one, not the one that
// is playing.
function removable(items, playingId) {
    return (items || [])
        .filter((item) => item.auto === true
            && item.status === 'done'
            && Number.isFinite(item.watchedAt)
            && !item.missing
            && item.id !== playingId)
        .sort((a, b) => a.watchedAt - b.watchedAt);
}

/**
 * Whether `item` may start, and which watched automatic downloads have to go
 * first.
 *
 * @returns {{ ok: true, remove: string[] }
 *   | { ok: false, reason: 'limit'|'floor', missingBytes: number }}
 *   Nothing is to be removed when it wouldn't be enough.
 */
function checkRoom({ item, items, limitBytes, floorBytes, freeBytes, playingId }) {
    const others = (items || []).filter((other) => other.id !== item.id);
    const overLimit = committedBytes(others) + item.size - limitBytes;

    // Only downloads on the same drive compete for its free space.
    const drive = driveOf(item.root);
    const promised = others
        .filter((other) => isReserved(other) && driveOf(other.root) === drive)
        .reduce((sum, other) => sum + stillToWrite(other), 0);
    const freeAfter = Number.isFinite(freeBytes) ? freeBytes - promised - stillToWrite(item) : Infinity;
    const belowFloor = floorBytes - freeAfter;

    const remove = [];
    let limitGain = 0;
    let floorGain = 0;
    const enough = () => limitGain >= overLimit && floorGain >= belowFloor;
    for (const candidate of removable(others, playingId)) {
        if (enough()) break;
        const sameDrive = driveOf(candidate.root) === drive;
        // Skip one that helps neither shortage.
        if (limitGain >= overLimit && !sameDrive) continue;
        remove.push(candidate.id);
        limitGain += candidate.size || 0;
        if (sameDrive) floorGain += candidate.size || 0;
    }
    if (enough()) return { ok: true, remove };
    // The drive being nearly full can't be fixed by raising the limit, so it
    // is the reason to report when both apply.
    return floorGain < belowFloor
        ? { ok: false, reason: 'floor', missingBytes: belowFloor - floorGain }
        : { ok: false, reason: 'limit', missingBytes: overLimit - limitGain };
}

// ─── Queue ───────────────────────────────────────────────────────────────

const MAX_DIRECT = 2;

/**
 * Which queued downloads to start now: one torrent, or two direct links, at a
 * time. Ones the person asked for go before automatic ones; within each group
 * the order they were added in. None while `hold`.
 */
function nextToStart(items, { now, hold }) {
    if (hold) return [];
    const running = items.filter((item) => item.status === 'downloading');
    const ready = items
        .filter((item) => (item.status === 'queued' || item.status === 'waiting')
            && !(item.retryAt > now))
        .sort((a, b) => Number(a.auto) - Number(b.auto) || a.order - b.order);
    const started = [];
    const active = () => running.concat(started);
    for (const item of ready) {
        const busy = active();
        if (busy.some((other) => other.kind === 'torrent')) break;
        if (item.kind === 'torrent' ? busy.length > 0 : busy.length >= MAX_DIRECT) break;
        started.push(item);
    }
    return started.map((item) => item.id);
}

const RETRY_SECONDS = [5, 15, 60, 180, 300];

function retryDelayMs(attempt) {
    return RETRY_SECONDS[Math.min(Math.max(0, attempt), RETRY_SECONDS.length - 1)] * 1000;
}

// ─── File names and paths ────────────────────────────────────────────────

const VIDEO_EXTENSIONS = ['mkv', 'mp4', 'm4v', 'avi', 'mov', 'webm', 'ts', 'm2ts', 'wmv', 'mpg', 'mpeg', 'flv'];
const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

// One path segment Windows accepts: no separators, reserved characters or
// device names, no trailing dot or space.
function safeName(value, fallback) {
    let name = String(value === null || value === undefined ? '' : value)
        .normalize('NFC')
        // eslint-disable-next-line no-control-regex
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100)
        .replace(/[. ]+$/, '');
    if (RESERVED_NAMES.test(name)) name = `_${name}`;
    return name || fallback || 'Video';
}

// The extension of the first name that has a known video one. Never anything
// else, so a download can't put a program or a shortcut on the disk.
function videoExtension(...names) {
    for (const name of names) {
        const match = /\.([a-z0-9]{2,4})$/i.exec(String(name || '').split(/[?#]/)[0]);
        if (match && VIDEO_EXTENSIONS.includes(match[1].toLowerCase())) return match[1].toLowerCase();
    }
    return null;
}

const pad = (number) => String(number).padStart(2, '0');

// { folder: 'Show', base: 'Show - S01E02 - Title' }, or 'Film (2010)' twice.
function fileNames(item) {
    const show = safeName(item.name, 'Video');
    if (item.type === 'series' && Number.isFinite(item.season) && Number.isFinite(item.episode)) {
        const title = item.title ? ` - ${safeName(item.title, '')}` : '';
        return { folder: show, base: safeName(`${show} - S${pad(item.season)}E${pad(item.episode)}${title}`) };
    }
    const year = /^\d{4}/.exec(String(item.year || ''));
    const film = year ? safeName(`${show} (${year[0]})`) : show;
    return { folder: film, base: film };
}

// True only when `file` sits below `root`: the last check before anything is
// written or deleted.
function isInside(root, file, pathModule) {
    const p = pathModule || path;
    if (typeof root !== 'string' || typeof file !== 'string' || !root || !file) return false;
    if (!p.isAbsolute(root) || !p.isAbsolute(file)) return false;
    const relative = p.relative(p.resolve(root), p.resolve(file));
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${p.sep}`) && !p.isAbsolute(relative);
}

module.exports = {
    MB,
    GB,
    DEFAULT_SETTINGS,
    AUTO_QUALITIES,
    VIDEO_EXTENSIONS,
    defaultLimit,
    mergeSettings,
    bytesOnDisk,
    usedBytes,
    committedBytes,
    removable,
    checkRoom,
    nextToStart,
    retryDelayMs,
    safeName,
    videoExtension,
    fileNames,
    isInside,
};

// Copyright (C) 2017-2026 Smart code 203358507

// Finished syncs, so a video opened again starts in sync. A few hundred bytes
// per file, the latest hundred files.

const KEY = 'neo_subtitle_sync_v1';
const MOST_FILES = 100;

function readAll() {
    try {
        const all = JSON.parse(window.localStorage.getItem(KEY));
        return Array.isArray(all) ? all : [];
    } catch {
        return [];
    }
}

/** @returns {{ track: string, plan: Array<object>, trim: number } | null} the sync of a video file */
function readSync(file) {
    const entry = readAll().find((other) => other.file === file);
    return entry && Array.isArray(entry.plan) && entry.plan.length > 0 ? entry : null;
}

function writeSync(file, { track, plan, trim }) {
    try {
        const others = readAll().filter((other) => other.file !== file);
        window.localStorage.setItem(KEY, JSON.stringify([{ file, track, plan, trim }, ...others].slice(0, MOST_FILES)));
    } catch { /* full, or not allowed: synced again next time */ }
}

module.exports = { readSync, writeSync };

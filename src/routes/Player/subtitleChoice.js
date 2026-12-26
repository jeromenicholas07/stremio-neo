// Copyright (C) 2017-2026 Smart code 203358507

// Which subtitles a video starts with. The file's own come first: they were
// made for that very file. Downloaded ones are only for a file without any in
// the viewer's language.
//
// The two lists arrive in either order. Add-ons usually answer while the video
// is still opening (the engine asks them as soon as the stream is known), so
// downloaded subtitles must not be taken before the file has shown its tracks.

const langs = require('langs');

// Tracks that hold only a few of the lines.
const PARTIAL = /\b(forced|signs?|songs?|commentary)\b/i;

// The three-letter code of a language however a file writes it: "en", "eng",
// "en-US". Null for "Track 1", which is what a track without one is called.
function languageCode(value) {
    if (typeof value !== 'string') return null;
    const code = value.trim().toLowerCase().split(/[-_]/)[0];
    const found = code.length === 2 ? langs.where('1', code)
        : code.length === 3 ? langs.where('2', code) || langs.where('2B', code) || langs.where('2T', code) || langs.where('3', code)
            : null;
    return found ? found['2'] : null;
}

function isInLanguage(track, language) {
    if (track.lang === language) return true;
    const wanted = languageCode(language);
    if (wanted === null) return false;
    const own = languageCode(track.lang);
    if (own !== null) return own === wanted;
    // No language in the file: go by the track's name.
    const { name } = langs.where('2', wanted);
    return typeof track.label === 'string' && track.label.toLowerCase().includes(name.toLowerCase());
}

const isPartial = (track) => PARTIAL.test(track.label || '');

/**
 * Whether the file has shown its tracks. The Shell's player has no length yet
 * (undefined) while it opens one; the browser's lists no audio tracks at all.
 */
const hasOpened = ({ audioTracks, duration }) => audioTracks.length > 0 || typeof duration === 'number';

/**
 * @param {{
 *   saved: { id: string, embedded: boolean, language?: string } | null,
 *   language: string | null,
 *   opened: boolean,
 *   embedded: Array<{ id: string, lang: string, label?: string }>,
 *   extra: Array<{ id: string, lang: string, label?: string }>,
 * }} state - `saved` is the viewer's own choice from last time; `opened` is
 *   whether the file has shown its tracks yet
 * @returns {{ id: string, embedded: boolean, settled: boolean } | null} null
 *   while there is nothing to choose; not settled when a better one may come
 */
function chooseSubtitles({ saved, language, opened, embedded, extra }) {
    if (saved && saved.id) {
        const track = (saved.embedded ? embedded : extra).find(({ id }) => id === saved.id);
        // The same number can be another language in the next episode's file.
        if (track && (!saved.language || isInLanguage(track, saved.language))) {
            return { id: track.id, embedded: saved.embedded, settled: true };
        }
    }
    if (!language) return null;

    const awaitingSaved = Boolean(saved && saved.id && !saved.embedded);
    const own = embedded.filter((track) => isInLanguage(track, language));
    const full = own.find((track) => !isPartial(track));
    if (full) return { id: full.id, embedded: true, settled: !awaitingSaved };
    if (!opened) return null;

    const downloaded = extra.find((track) => isInLanguage(track, language));
    if (downloaded) return { id: downloaded.id, embedded: false, settled: false };
    if (own.length > 0) return { id: own[0].id, embedded: true, settled: false };
    return null;
}

/**
 * The audio track to listen to when lining subtitles up, and what is spoken in
 * it (two-letter code). Null when the file is not spoken in their language.
 *
 * Any track in the language will do, also when a dub is playing: they all run
 * alongside the same picture.
 */
function audioForSubtitles(subtitles, audioTracks, selectedAudioId) {
    const selected = Math.max(0, audioTracks.findIndex(({ id }) => id === selectedAudioId));
    const code = languageCode(subtitles.lang) || (audioTracks.length > 0 && languageCode(audioTracks[selected].lang)) || 'eng';
    const language = langs.where('2', code)['1'] || 'en';
    if (audioTracks.length === 0) return { index: null, language };
    const spoken = (track) => isInLanguage(track, code) && !isPartial(track);
    if (spoken(audioTracks[selected])) return { index: selected, language };
    const index = audioTracks.findIndex(spoken);
    if (index >= 0) return { index, language };
    // The file doesn't say what language it plays: it is likely this one.
    return languageCode(audioTracks[selected].lang) === null ? { index: selected, language } : null;
}

module.exports = { chooseSubtitles, hasOpened, isInLanguage, audioForSubtitles };

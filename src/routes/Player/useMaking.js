// A film that is played while AI Enhance still works on it: how far it is made,
// and which files to read instead of it for what needs the whole film.

const React = require('react');
const { downloads } = require('stremio/services/downloads');
const { levelIn, madeOf, soundOf } = require('stremio/services/remaster/making');

/**
 * @param {{ type: string, videoId: string }} urlParams
 * @param {object | null} stream - what plays
 * @returns {{ until: number | null, waitsAt: number | null, note: string | null,
 *   original: object, sound: object } | null} null for any other stream.
 *   `original`: the film it is made from, which runs exactly alike. `sound`:
 *   its sound tracks, in the order they have in what plays
 */
const useMaking = ({ type, videoId }, stream) => {
    const level = levelIn(stream);
    React.useEffect(() => (level !== null ? downloads.watch() : undefined), [level]);
    const text = React.useSyncExternalStore(downloads.subscribe, () => {
        const item = level !== null ? downloads.find(type, videoId) : null;
        if (item === null) return null;
        const original = item.playOriginal || item.play;
        return JSON.stringify({ ...madeOf(item, downloads.get().state.remaster, level), original: original ? original.url : null });
    });
    const url = stream ? stream.url : null;
    return React.useMemo(() => {
        if (level === null) return null;
        const { original, ...made } = text !== null ? JSON.parse(text) : { original: null, until: null, waitsAt: null, note: null };
        return { ...made, original: { ...stream, url: original || url }, sound: soundOf(stream) };
    }, [level, text, url]);
};

module.exports = useMaking;

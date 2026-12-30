// Goes from one version of a film to another while it plays: as downloaded, or
// at any quality AI Enhance has made of it.

const React = require('react');
const { useServices } = require('stremio/services');
const { choosePicture } = require('stremio/services/Shell/playerShellTransport');
const { downloads } = require('stremio/services/downloads');
const { versionsOf, addressOf, optionsOf, inOrder } = require('stremio/services/remaster/versions');

const NONE = { versions: [], shown: null, before: null };

/**
 * @param {{ type: string, videoId: string }} urlParams
 * @returns {{ versions: Array<{ id: string, name: string }>, shown: string | null,
 *   show: (id: string) => void, flip: () => void, begin: (stream: object | null) => void,
 *   open: (url: string) => { url: string, options: string | null }, only: () => void }} `versions` is empty
 *   when there is nothing to compare. `begin`: before a stream is loaded.
 *   `open`: what the player is to open for it, and with which options. `only`: that didn't work
 */
const useVersions = ({ type, videoId }) => {
    const { shell } = useServices();
    const [state, setState] = React.useState(NONE);
    const latest = React.useRef(NONE);
    const set = React.useCallback((next) => {
        latest.current = next;
        setState(next);
    }, []);

    const begin = React.useCallback((stream) => {
        const versions = shell.active && stream !== null ? versionsOf(downloads.find(type, videoId), stream) : [];
        set(versions.length > 0 ? { versions, shown: versions[0].id, before: versions[1].id } : NONE);
    }, [type, videoId]);

    const open = React.useCallback((url) => {
        const { versions } = latest.current;
        return versions.length > 0 && versions[0].url === url ? { url: addressOf(versions), options: optionsOf(versions) } : { url, options: null };
    }, []);

    const show = React.useCallback((id) => {
        const { versions, shown } = latest.current;
        const number = versions.findIndex((version) => version.id === id);
        if (number < 0 || id === shown) return;
        choosePicture(shell.transport, number + 1);
        set({ versions, shown: id, before: shown });
    }, []);
    const flip = React.useCallback(() => show(latest.current.before), [show]);
    const only = React.useCallback(() => set(NONE), []);

    const versions = React.useMemo(() => inOrder(state.versions), [state.versions]);
    return { versions, shown: state.shown, show, flip, begin, open, only };
};

module.exports = useVersions;

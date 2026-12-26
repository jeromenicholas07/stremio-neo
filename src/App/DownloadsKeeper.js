// Runs the page's part of downloading (see services/downloads/keeper) while
// Neo is open. Renders nothing.
//
// Only in Neo's own window. The same page in a browser reaches the same
// download engine, but has a list and add-ons of its own: it would give up on
// downloads it has no add-on for, and take out what isn't in its list.

const React = require('react');
const { useModelState, useProfile, withCoreSuspender } = require('stremio/common');
const { useServices } = require('stremio/services');
const { downloads, useDownloads, setAutoStatus } = require('stremio/services/downloads');
const { createKeeper } = require('stremio/services/downloads/keeper');

// Things put off are looked at again this often.
const EVERY_MS = 60000;
// Automatic downloads leave the start of Neo alone.
const AUTO_AFTER_MS = 60000;
const NOTHING = [];

const isHome = () => /^#?\/?(?:\?.*)?$/.test(window.location.hash);

// Asked for real: on a plane the Wi-Fi is often connected to nothing.
async function isOffline() {
    if (navigator.onLine === false) return true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        await fetch('https://v3-cinemeta.strem.io/manifest.json', { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: controller.signal });
        return false;
    } catch {
        return true;
    } finally {
        clearTimeout(timer);
    }
}

const DownloadsKeeper = () => {
    const { shell } = useServices();
    const { phase, state } = useDownloads();
    const continueWatching = useModelState({ model: 'continue_watching_preview' });
    const profile = useProfile();
    const [keeper] = React.useState(() => createKeeper({ client: downloads, onAutoStatus: setAutoStatus }));
    const [settled, setSettled] = React.useState(false);

    React.useEffect(() => {
        const timer = setTimeout(() => setSettled(true), AUTO_AFTER_MS);
        return () => clearTimeout(timer);
    }, []);

    const addons = profile && Array.isArray(profile.addons) ? profile.addons : NOTHING;
    const items = settled && continueWatching && Array.isArray(continueWatching.items) ? continueWatching.items : NOTHING;
    const language = (profile && profile.settings && profile.settings.subtitlesLanguage) || 'eng';
    keeper.setContext({ addons, continueWatching: items, subtitleLanguages: [language] });

    React.useEffect(() => {
        if (shell.active) keeper.run();
    }, [state, addons, items, language]);
    React.useEffect(() => {
        if (phase !== 'ready' || !shell.active) return undefined;
        const timer = setInterval(keeper.run, EVERY_MS);
        window.addEventListener('online', keeper.run);
        return () => {
            clearInterval(timer);
            window.removeEventListener('online', keeper.run);
        };
    }, [phase]);

    // Neo opened with no internet: the home screen would be empty, so show
    // what can be watched.
    React.useEffect(() => {
        if (phase !== 'ready' || !isHome() || !state.items.some((item) => item.play !== null)) return;
        isOffline().then((offline) => {
            if (offline && isHome()) window.location.hash = '#/downloads';
        });
    }, [phase]);
    return null;
};

// Core models are only there once the core is up (like SkipPrep).
module.exports = withCoreSuspender(DownloadsKeeper);

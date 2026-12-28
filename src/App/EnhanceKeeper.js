// Runs "AI Enhance"'s queue (see services/enhance/queue) while Neo is open.
// Renders nothing. Only in Neo's own window, on Windows: nowhere else can the
// player do it.

const React = require('react');
const { useProfile, useStreamingServer, usePlatform, withCoreSuspender } = require('stremio/common');
const { DEFAULT_STREAMING_SERVER_URL } = require('stremio/common/CONSTANTS');
const { useServices } = require('stremio/services');
const { downloads } = require('stremio/services/downloads');
const { enhanceQueue } = require('stremio/services/enhance');
const { CHANGE_EVENT, isEnhanced } = require('stremio/services/enhance/settings');

// What was left from last time leaves the start of Neo alone.
const START_AFTER_MS = 30000;

const EnhanceKeeper = () => {
    const { shell } = useServices();
    const platform = usePlatform();
    const profile = useProfile();
    const streamingServer = useStreamingServer();
    const here = shell.active && platform.name === 'windows';
    const addons = profile && Array.isArray(profile.addons) ? profile.addons : null;
    const streamingServerUrl = (streamingServer && streamingServer.baseUrl) || DEFAULT_STREAMING_SERVER_URL;

    React.useEffect(() => {
        if (here && addons !== null && addons.length > 0) enhanceQueue.setContext({ addons, streamingServerUrl, downloadOf: downloads.find });
    }, [here, addons, streamingServerUrl]);
    React.useEffect(() => {
        if (!here) return undefined;
        const timer = setTimeout(enhanceQueue.run, START_AFTER_MS);
        // Turned off, wherever that was: nothing to get ready.
        const onChange = () => enhanceQueue.get().items.filter(({ metaId }) => !isEnhanced(metaId)).forEach(({ metaId }) => enhanceQueue.remove(metaId));
        window.addEventListener('online', enhanceQueue.run);
        window.addEventListener(CHANGE_EVENT, onChange);
        return () => {
            clearTimeout(timer);
            window.removeEventListener('online', enhanceQueue.run);
            window.removeEventListener(CHANGE_EVENT, onChange);
        };
    }, [here]);
    return null;
};

// Core models are only there once the core is up (like SkipPrep).
module.exports = withCoreSuspender(EnhanceKeeper);

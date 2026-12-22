// The download engine's state, for components.

const React = require('react');
const { client } = require('./client');

/**
 * @param {{ watch?: boolean }} [options] - `watch`: progress is on screen, so
 *   look at the engine more often
 * @returns {{ phase: string, state: object|null }}
 */
function useDownloads({ watch = false } = {}) {
    React.useEffect(() => (watch ? client.watch() : undefined), [watch]);
    return React.useSyncExternalStore(client.subscribe, client.get);
}

/** One film's or episode's download, or null. */
function useDownload(type, videoId) {
    return React.useSyncExternalStore(client.subscribe, () => client.find(type, videoId));
}

/** Whether this Neo can download at all. */
function useDownloadsReady() {
    return React.useSyncExternalStore(client.subscribe, () => client.get().phase === 'ready');
}

module.exports = { useDownloads, useDownload, useDownloadsReady };

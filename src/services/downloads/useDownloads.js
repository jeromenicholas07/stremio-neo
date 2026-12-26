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

// How far the automatic downloads are, from the keeper: { wanted, videoIds,
// noStream, leftOut }, or null while they are off or there is nothing to download.
let automatic = null;
const automaticListeners = new Set();

function setAutoStatus(status) {
    automatic = status;
    automaticListeners.forEach((listener) => listener());
}

function useAutoStatus() {
    return React.useSyncExternalStore((listener) => {
        automaticListeners.add(listener);
        return () => automaticListeners.delete(listener);
    }, () => automatic);
}

/** Whether this Neo can download at all. */
function useDownloadsReady() {
    return React.useSyncExternalStore(client.subscribe, () => client.get().phase === 'ready');
}

module.exports = { useDownloads, useDownload, useDownloadsReady, useAutoStatus, setAutoStatus };

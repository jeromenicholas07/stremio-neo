// "4K Enhance": the queue of this page, and hooks on it.

const React = require('react');
const { createQueue, idOf } = require('./queue');
const { findCopies } = require('./copies');
const { copyLength, studyCopy } = require('./sampler');
const { CHANGE_EVENT, isEnhanced } = require('./settings');

const enhanceQueue = createQueue({ find: findCopies, lengthOf: copyLength, studyCopy });

const useEnhanceQueue = () => React.useSyncExternalStore(enhanceQueue.subscribe, enhanceQueue.get);

/** One film's or episode's entry, or null. */
const useEnhanceItem = (type, videoId) => useEnhanceQueue().items.find(({ id }) => id === idOf({ type, videoId })) || null;

/** Whether it is on for a title. */
function useEnhanced(metaId) {
    return React.useSyncExternalStore((listener) => {
        window.addEventListener(CHANGE_EVENT, listener);
        return () => window.removeEventListener(CHANGE_EVENT, listener);
    }, () => isEnhanced(metaId));
}

// "Play" pressed somewhere: the title's stream list starts the copy, as it
// alone has the streams' links as they are now. A link kept from earlier may
// have run out.
const PLAY_WITHIN_MS = 30000;
let asked = null;
const listeners = new Set();
const playRequest = {
    ask(title) {
        asked = { id: idOf(title), at: Date.now() };
        listeners.forEach((listener) => listener());
    },
    clear() {
        asked = null;
        listeners.forEach((listener) => listener());
    },
    isFor: (title) => asked !== null && asked.id === idOf(title) && Date.now() - asked.at < PLAY_WITHIN_MS,
};

function usePlayRequest(type, videoId) {
    return React.useSyncExternalStore((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }, () => playRequest.isFor({ type, videoId }));
}

module.exports = { enhanceQueue, useEnhanceQueue, useEnhanceItem, useEnhanced, playRequest, usePlayRequest };

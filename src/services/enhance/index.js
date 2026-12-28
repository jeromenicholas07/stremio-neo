// "AI Enhance": the queue of this page, and hooks on it.

const React = require('react');
const { createQueue, idOf } = require('./queue');
const { findCopies } = require('./copies');
const { copyLength, studyCopy } = require('./sampler');
const { CHANGE_EVENT, isEnhanced, isStudied } = require('./settings');
const { copyState, currentCopy } = require('./status');

const enhanceQueue = createQueue({ find: findCopies, lengthOf: copyLength, studyCopy });

const useEnhanceQueue = () => React.useSyncExternalStore(enhanceQueue.subscribe, enhanceQueue.get);

/** One film's or episode's entry, or null. */
const useEnhanceItem = (type, videoId) => useEnhanceQueue().items.find(({ id }) => id === idOf({ type, videoId })) || null;

const itemOf = ({ type, videoId }) => enhanceQueue.get().items.find(({ id }) => id === idOf({ type, videoId })) || null;
// The entry changes with every scene looked at. A list of streams is long, so
// what it needs is compared as text and only draws again when that is different.
function useOfItem(title, pick) {
    const text = React.useSyncExternalStore(enhanceQueue.subscribe, () => JSON.stringify(pick(itemOf(title))));
    return React.useMemo(() => JSON.parse(text), [text]);
}

/** The keys of a title's copies, the one Play starts first, and whether that was picked by hand. */
const useEnhanceCopies = (type, videoId) => useOfItem({ type, videoId }, (item) => {
    const current = currentCopy(item);
    return {
        chosen: item !== null && item.chosen === true,
        keys: current !== null ? [current.key].concat(item.list.map(({ key }) => key).filter((key) => key !== current.key)) : [],
    };
});

/** How one stream of a title is doing, by its key. */
const useEnhanceCopy = (title, key) => useOfItem(title, (item) => {
    const state = copyState(item, key) || { current: false, ready: false, percent: null };
    // Got ready earlier, before another was picked, it plays as well as then.
    return { ...state, ready: state.ready || isStudied(key), chosen: state.current && item.chosen === true };
});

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

module.exports = { enhanceQueue, useEnhanceQueue, useEnhanceItem, useEnhanceCopies, useEnhanceCopy, useEnhanced, playRequest, usePlayRequest };

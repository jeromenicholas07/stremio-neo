// "4K Enhance": the queue of this page, and hooks on it.

const React = require('react');
const { createQueue, idOf } = require('./queue');
const { findCopies } = require('./copies');
const { copyLength, studyCopy } = require('./sampler');

const enhanceQueue = createQueue({ find: findCopies, lengthOf: copyLength, studyCopy });

const useEnhanceQueue = () => React.useSyncExternalStore(enhanceQueue.subscribe, enhanceQueue.get);

/** One film's or episode's entry, or null. */
const useEnhanceItem = (type, videoId) => useEnhanceQueue().items.find(({ id }) => id === idOf({ type, videoId })) || null;

module.exports = { enhanceQueue, useEnhanceQueue, useEnhanceItem };

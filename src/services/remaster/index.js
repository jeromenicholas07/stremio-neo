// AI Enhance for components: the engine's state, and what can be asked of it.

const React = require('react');
const { useToast } = require('stremio/common');
const { downloads, useDownloads, reasonText } = require('../downloads');
const text = require('./text');

/** The engine's own part: `{ unfit, card, setup, testing, speeds }`, or null where there is none. */
function useRemasterEngine(options) {
    const { state } = useDownloads(options);
    return state && state.remaster ? state.remaster : null;
}

/** Calls to the engine that say so when they fail. */
function useRemasterActions() {
    const toast = useToast();
    return React.useMemo(() => {
        const attempt = (action) => async (...args) => {
            try {
                await action(...args);
                return true;
            } catch (error) {
                toast.show({ type: 'error', title: 'That didn’t work', message: text.unfitText(error.code) || reasonText(error.code), timeout: 5000 });
                return false;
            }
        };
        return {
            start: attempt((id, level, sound) => downloads.act(id, 'remaster', { level, sound })),
            pause: attempt((id, level) => downloads.act(id, 'remaster-pause', { level })),
            resume: attempt((id, level) => downloads.act(id, 'remaster-resume', { level })),
            remove: attempt((id, level) => downloads.act(id, 'remaster-remove', { level })),
            setUp: attempt(() => downloads.remaster('setup')),
            removeAi: attempt(() => downloads.remaster('setup-remove')),
        };
    }, [toast]);
}

module.exports = { ...text, useRemasterEngine, useRemasterActions };

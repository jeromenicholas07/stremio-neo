// Copyright (C) 2017-2026 Smart code 203358507

const React = require('react');

const CHECK_MS = 50;
// A page without any text, such as a video: don't keep it covered.
const WAIT_MS = 1500;

/**
 * Lets the opening animation (index.html) end once there is something to see
 * behind it.
 * @param {boolean} initialized - the engine and the shell are up, or failed
 */
const useOpeningAnimation = (initialized) => {
    React.useEffect(() => {
        if (!initialized || !window.neoSplash) return undefined;
        const app = document.getElementById('app');
        const since = performance.now();
        const check = () => {
            if (app.textContent.length === 0 && performance.now() - since < WAIT_MS) return;
            clearInterval(timer);
            window.neoSplash.ready();
        };
        const timer = setInterval(check, CHECK_MS);
        check();
        return () => clearInterval(timer);
    }, [initialized]);
};

module.exports = useOpeningAnimation;

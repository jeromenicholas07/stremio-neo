// Copyright (C) 2017-2026 Smart code 203358507

// Whether Neo's window is open. The X only hides it: Stremio's shell leaves it
// to the page to quit. A page that misses this keeps Neo running unseen.

/**
 * @param {{ visible: boolean, visibility: number, isFullscreen: boolean }} data -
 *   the shell's 'win-visibility-changed'. `visibility` stays 1 when the window
 *   is closed in full screen (Alt+F4), so only `visible` tells.
 */
const isWindowClosed = (data) => Boolean(data) && data.visible === false;

/**
 * Makes the shell tell the window's real state. As a page loads, the shell
 * says it is visible, also when it was closed meanwhile. There is no question
 * for it, but it answers with the state after "leave full screen", which does
 * nothing else in a window that isn't.
 */
const askWindowState = (send) => send('win-set-visibility', { fullscreen: false });

module.exports = { isWindowClosed, askWindowState };

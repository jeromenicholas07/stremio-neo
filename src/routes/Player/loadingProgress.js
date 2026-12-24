// Copyright (C) 2017-2026 Smart code 203358507

const MB = 1024 * 1024;

/**
 * How far a stream is from starting, 0 to 100. A guess, as Stremio makes it:
 * mostly the first few megabytes, plus having peers and speed. Only torrents
 * tell; anything else counts as full, since nothing is known about it.
 */
const loadingProgress = (infoHash, statistics) => {
    if (!infoHash) return 100;
    if (!statistics) return 0;
    const { peers = 0, downloaded = 0, downloadSpeed = 0, streamLen = 0 } = statistics;
    const needed = Math.min(8 * MB, Math.max(2 * MB, streamLen * 0.008));
    return Math.min(99, Math.min(1, peers / 8) * 20 + Math.min(1, downloaded / needed) * 70 + Math.min(1, downloadSpeed / MB) * 10);
};

module.exports = loadingProgress;

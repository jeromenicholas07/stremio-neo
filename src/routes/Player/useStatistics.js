// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useServices } = require('stremio/services');
const loadingProgress = require('./loadingProgress');

const useStatistics = (player, streamingServer, interval = 5000) => {
    const { core } = useServices();

    const stream = React.useMemo(() => {
        if (player.stream?.type === 'Ready') {
            return player.stream.content;
        } else {
            return null;
        }
    }, [player.stream]);

    const infoHash = React.useMemo(() => {
        return stream?.infoHash ?
            stream?.infoHash
            :
            null;
    }, [stream]);

    const statistics = React.useMemo(() => {
        return streamingServer.statistics?.type === 'Ready' ?
            streamingServer.statistics.content
            :
            null;
    }, [streamingServer.statistics]);

    const peers = React.useMemo(() => {
        return statistics?.peers ?
            statistics.peers
            :
            0;
    }, [statistics]);

    const speed = React.useMemo(() => {
        return statistics?.downloadSpeed ?
            parseFloat((statistics.downloadSpeed / 1000 / 1000).toFixed(2))
            :
            0;
    }, [statistics]);

    const completed = React.useMemo(() => {
        return statistics?.streamProgress ?
            parseFloat((statistics.streamProgress * 100).toFixed(2))
            :
            0;
    }, [statistics]);

    // The statistics may still be the last torrent's. And never backwards when
    // peers come and go.
    const reached = React.useRef({ infoHash: null, progress: 0 });
    const progress = React.useMemo(() => {
        const own = typeof infoHash === 'string' && statistics?.infoHash?.toLowerCase() === infoHash.toLowerCase() ? statistics : null;
        const now = loadingProgress(infoHash, own);
        reached.current = { infoHash, progress: reached.current.infoHash === infoHash ? Math.max(reached.current.progress, now) : now };
        return reached.current.progress;
    }, [infoHash, statistics]);

    const getStatistics = React.useCallback(() => {
        if (stream) {
            const { infoHash, fileIdx } = stream;
            if (typeof infoHash === 'string') {
                core.transport.dispatch({
                    action: 'StreamingServer',
                    args: {
                        action: 'GetStatistics',
                        args: {
                            infoHash,
                            fileIdx: fileIdx ?? null,
                        }
                    }
                });
            }
        }
    }, [stream]);

    React.useEffect(() => {
        getStatistics();
        const timer = setInterval(getStatistics, interval);
        return () => clearInterval(timer);
    }, [getStatistics, interval]);

    return {
        infoHash,
        peers,
        speed,
        completed,
        progress,
    };
};

module.exports = useStatistics;

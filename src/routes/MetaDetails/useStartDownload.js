// Starts downloads from the title page and says how it went.

const React = require('react');
const { useProfile, useToast } = require('stremio/common');
const { getEffectiveAutoPickSettings } = require('stremio/common/autoPick');
const { downloads, fetchStreams, rankStreams, forEngine, reasonText, episodeLabel, formatBytes, sizeOf, yearOf, streamKey } = require('stremio/services/downloads');

/**
 * @param {{ type: string, metaId: string, name: string, releaseInfo?: string }} title
 */
function useStartDownload({ type, metaId, name, releaseInfo }) {
    const toast = useToast();
    const profile = useProfile();
    const addons = profile && profile.addons;

    const fail = React.useCallback((message) => {
        toast.show({ type: 'error', title: 'Not downloaded', message, timeout: 5000 });
    }, [toast]);

    // `stream`: one the person picked, with `addon: { id, name }` on it. Gives
    // the download's id, or null when there is none.
    const start = React.useCallback(async (video, stream) => {
        const label = [name, episodeLabel(video)].filter(Boolean).join(' ');
        try {
            const { results, state } = await downloads.add([{
                type,
                metaId,
                videoId: video.id,
                name,
                title: video.title,
                season: video.season,
                episode: video.episode,
                year: yearOf(releaseInfo),
                ...forEngine(stream),
            }]);
            const [result] = results;
            if (result.error) {
                fail(reasonText(result.error));
                return null;
            }
            const item = state.items.find(({ id }) => id === result.id);
            if (result.existing && item && streamKey(item.stream) !== streamKey(stream)) {
                toast.show({
                    type: 'info',
                    title: `${label} is already ${item.status === 'done' ? 'downloaded' : 'downloading'}`,
                    message: 'It uses another stream. Delete it on the Downloads page first to use this one.',
                    timeout: 6000,
                });
                return result.id;
            }
            const size = sizeOf(stream);
            const over = size === null ? 0 : state.committedBytes + size - state.settings.limitBytes;
            toast.show({
                type: over > 0 ? 'info' : 'success',
                title: `Downloading ${label}`,
                message: over > 0 ? `It’s ${formatBytes(over)} over your limit and waits for space. You can raise the limit on the Downloads page.`
                    : size === null ? undefined : formatBytes(size),
                timeout: over > 0 ? 7000 : 3000,
            });
            return result.id;
        } catch (error) {
            fail(reasonText(error.code));
            return null;
        }
    }, [type, metaId, name, releaseInfo, toast, fail]);

    // The stream Auto-Pick would choose.
    const startBest = React.useCallback(async (video) => {
        const { streams, failed } = await fetchStreams(addons, type, video.id);
        const settings = getEffectiveAutoPickSettings(type, metaId);
        const [best] = rankStreams(streams, settings, { anySource: true });
        if (best) await start(video, best);
        else fail(failed > 0 ? 'An add-on didn’t answer. Try again in a moment.' : 'No stream found that can be downloaded.');
    }, [type, metaId, addons, start, fail]);

    return { start, startBest };
}

module.exports = useStartDownload;

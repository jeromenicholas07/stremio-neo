// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const { usePlatform, useToast } = require('stremio/common');
const { useServices } = require('stremio/services');
const { IOS_EXTERNAL_PLAYERS, getExternalMediaUrl } = require('stremio/common/iosExternalPlayers');
const magnetLink = require('stremio/common/magnetLink');
const Option = require('./Option');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const styles = require('./styles');

const renderEnhanceIcon = (className) => <EnhanceIcon className={className} />;

const OptionsMenu = ({ className, stream, playbackDevices, extraSubtitlesTracks, selectedExtraSubtitlesTrackId, enhance }) => {
    const { t } = useTranslation();
    const { core } = useServices();
    const platform = usePlatform();
    const toast = useToast();
    const [streamingUrl, downloadUrl] = React.useMemo(() => {
        // `stream` is undefined (not null) when nothing is selected, and the
        // deepLinks chain is optional — either used to throw here and take the
        // whole menu down with it.
        const externalPlayer = stream?.deepLinks?.externalPlayer;
        return externalPlayer ?
            [externalPlayer.streaming, externalPlayer.download]
            :
            [null, null];
    }, [stream]);
    const magnetUrl = React.useMemo(() => magnetLink(stream), [stream]);
    const externalDevices = React.useMemo(() => {
        return playbackDevices.filter(({ type }) => type === 'external');
    }, [playbackDevices]);

    const subtitlesTrackUrl = React.useMemo(() => {
        const track = extraSubtitlesTracks?.find(({ id }) => id === selectedExtraSubtitlesTrackId);
        return track?.fallbackUrl ?? track?.url ?? null;
    }, [extraSubtitlesTracks, selectedExtraSubtitlesTrackId]);

    // iOS: the direct media URL to hand the currently-playing stream off to a
    // native player app (Infuse/VLC/…). These apps can also cast (AirPlay /
    // Chromecast), which is why they double as the "cast" option on iPhone.
    const iosMediaUrl = React.useMemo(() => (
        platform.name === 'ios' ? getExternalMediaUrl(stream?.deepLinks?.externalPlayer, stream) : null
    ), [platform.name, stream]);
    const onOpenInExternalPlayer = React.useCallback((url) => {
        // url is passed through the Option's deviceId slot. Custom URL schemes
        // (infuse://, vlc-x-callback://) must NOT go through platform.openExternal
        // (it whitelists https hosts) — assign location directly to trigger the
        // app hand-off.
        if (typeof url === 'string' && url.length > 0) {
            window.location.href = url;
        }
    }, []);

    const onCopyStreamButtonClick = React.useCallback(() => {
        if (streamingUrl || downloadUrl) {
            navigator.clipboard.writeText(streamingUrl || downloadUrl)
                .then(() => {
                    toast.show({
                        type: 'success',
                        title: 'Copied',
                        message: t('PLAYER_COPY_STREAM_SUCCESS'),
                        timeout: 3000
                    });
                })
                .catch((e) => {
                    console.error(e);
                    toast.show({
                        type: 'error',
                        title: t('ERROR'),
                        message: `${t('PLAYER_COPY_STREAM_ERROR')}: ${streamingUrl || downloadUrl}`,
                        timeout: 3000
                    });
                });
        }
    }, [streamingUrl, downloadUrl]);
    const onCopyMagnetButtonClick = React.useCallback(() => {
        navigator.clipboard.writeText(magnetUrl)
            .then(() => {
                toast.show({
                    type: 'success',
                    title: 'Copied',
                    message: 'Magnet link was copied to your clipboard',
                    timeout: 3000
                });
            })
            .catch((e) => {
                console.error(e);
                toast.show({
                    type: 'error',
                    title: t('ERROR'),
                    message: `Failed to copy magnet link: ${magnetUrl}`,
                    timeout: 3000
                });
            });
    }, [magnetUrl]);
    const onDownloadVideoButtonClick = React.useCallback(() => {
        if (downloadUrl || streamingUrl ) {
            platform.openExternal(downloadUrl || streamingUrl);
        }
    }, [streamingUrl, downloadUrl]);

    const onDownloadSubtitlesClick = React.useCallback(() => {
        subtitlesTrackUrl && platform.openExternal(subtitlesTrackUrl);
    }, [subtitlesTrackUrl]);

    const onExternalDeviceRequested = React.useCallback((deviceId) => {
        if (streamingUrl) {
            core.transport.dispatch({
                action: 'StreamingServer',
                args: {
                    action: 'PlayOnDevice',
                    args: {
                        device: deviceId,
                        source: streamingUrl,
                    }
                }
            });
        }
    }, [streamingUrl]);
    const onMouseDown = React.useCallback((event) => {
        event.nativeEvent.optionsMenuClosePrevented = true;
    }, []);

    return (
        <div className={classnames(className, styles['options-menu-container'])} onMouseDown={onMouseDown}>
            {
                enhance && enhance.supported ?
                    <Option
                        renderIcon={renderEnhanceIcon}
                        label={enhance.enabled ? `AI Enhance: on${enhance.adjusting !== null ? ` (adjusting ${enhance.adjusting}%)` : ''}` : 'AI Enhance: off'}
                        disabled={stream === null}
                        onClick={enhance.toggle}
                    />
                    :
                    null
            }
            {
                streamingUrl || downloadUrl ?
                    <Option
                        icon={'link'}
                        label={t('CTX_COPY_STREAM_LINK')}
                        disabled={stream === null}
                        onClick={onCopyStreamButtonClick}
                    />
                    :
                    null
            }
            {
                magnetUrl !== null ?
                    <Option
                        icon={'magnet-link'}
                        label={t('CTX_COPY_MAGNET_LINK')}
                        onClick={onCopyMagnetButtonClick}
                    />
                    :
                    null
            }
            {
                streamingUrl || downloadUrl ?
                    <Option
                        icon={'download'}
                        label={t('CTX_DOWNLOAD_VIDEO')}
                        disabled={stream === null}
                        onClick={onDownloadVideoButtonClick}
                    />
                    :
                    null
            }
            {
                subtitlesTrackUrl ?
                    <Option
                        icon={'download'}
                        label={t('CTX_DOWNLOAD_SUBS')}
                        disabled={stream === null}
                        onClick={onDownloadSubtitlesClick}
                    />
                    :
                    null
            }
            {
                streamingUrl && externalDevices.map(({ id, name }) => (
                    <Option
                        key={id}
                        icon={'vlc'}
                        label={t('PLAYER_PLAY_IN', { device: name })}
                        deviceId={id}
                        disabled={stream === null}
                        onClick={onExternalDeviceRequested}
                    />
                ))
            }
            {
                iosMediaUrl ?
                    IOS_EXTERNAL_PLAYERS.map((player) => (
                        <Option
                            key={player.value}
                            icon={player.icon}
                            label={t('PLAYER_PLAY_IN', { device: player.label })}
                            deviceId={player.build(iosMediaUrl)}
                            disabled={stream === null}
                            onClick={onOpenInExternalPlayer}
                        />
                    ))
                    :
                    null
            }
        </div>
    );
};

OptionsMenu.propTypes = {
    className: PropTypes.string,
    stream: PropTypes.object,
    playbackDevices: PropTypes.array,
    extraSubtitlesTracks: PropTypes.array,
    selectedExtraSubtitlesTrackId: PropTypes.string,
    enhance: PropTypes.shape({ supported: PropTypes.bool, enabled: PropTypes.bool, adjusting: PropTypes.number, toggle: PropTypes.func }),
};

module.exports = OptionsMenu;

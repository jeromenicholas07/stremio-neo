import React, { useCallback } from 'react';
import { Option } from '../components';
import styles from './NetflixUI.less';

const { languageNames, useToast } = require('stremio/common');
const { downloads, useDownloads, formatBytes, reasonText, GB } = require('stremio/services/downloads');

const LIMITS = [10, 25, 50, 100, 200, 500, 1000, 2000].map((size) => size * GB);
const FLOORS = [5, 10, 20, 50, 100].map((size) => size * GB);
const EPISODE_SIZES = [1, 2, 3, 5, 10, 20].map((size) => size * GB);
const QUALITIES = [
    { value: '720p', label: 'Up to 720p' },
    { value: '1080p', label: 'Up to 1080p' },
    { value: '2160p', label: 'Any, 4K included' },
];

// The choices plus the current value, which can come from elsewhere.
const withCurrent = (values: number[], current: number) => Array.from(new Set([...values, current])).sort((a, b) => a - b);

type SelectProps = {
    label: string,
    value: string | number,
    disabled?: boolean,
    onChange: (value: string) => void,
    options: { value: string | number, label: string }[],
};

const Select = ({ label, value, disabled, onChange, options }: SelectProps) => (
    <select className={styles['select-input']} aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
);

const sizes = (values: number[], current: number) => withCurrent(values, current).map((bytes) => ({ value: bytes, label: formatBytes(bytes) }));
const counts = (from: number, to: number, word: string) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
    .map((count) => ({ value: count, label: `${count} ${word}${count === 1 ? '' : 's'}` }));

// Settings → Modern UI → Downloads. Kept by the download engine, not in this
// page's storage, since it follows them with Neo closed. Absent where there is
// no engine.
const DownloadsSettings = () => {
    const toast = useToast();
    const { phase, state } = useDownloads();
    const attempt = useCallback((action: () => Promise<unknown>) => {
        action().catch((error: { code: string }) => {
            toast.show({ type: 'error', title: 'Not changed', message: reasonText(error.code), timeout: 4000 });
        });
    }, [toast]);
    if (phase !== 'ready') return null;

    const { settings } = state;
    const set = (patch: Record<string, unknown>) => attempt(() => downloads.setSettings(patch));
    const auto = settings.autoEnabled;
    const autoClass = auto ? undefined : styles['option-inactive'];
    const [language] = settings.subtitleLanguages || [];

    const toggle = (key: string, label: string, desc: React.ReactNode, disabled = false) => (
        <Option label={label} className={disabled ? styles['option-inactive'] : undefined}>
            <div className={styles['input-row']}>
                <span className={styles['option-desc']}>{desc}</span>
                <button
                    className={settings[key] ? styles['toggle-on'] : styles['toggle-off']}
                    aria-pressed={settings[key]}
                    disabled={disabled}
                    onClick={() => set({ [key]: !settings[key] })}
                >
                    {settings[key] ? 'ON' : 'OFF'}
                </button>
            </div>
        </Option>
    );

    return (
        <>
            <div className={styles['section-divider']}>Downloads</div>

            <Option label={'Space for Downloads'}>
                <div className={styles['stack']}>
                    <Select label={'Space for downloads'} value={settings.limitBytes} options={sizes(LIMITS, settings.limitBytes)} onChange={(value) => set({ limitBytes: Number(value) })} />
                    <span className={styles['option-desc']}>{`${formatBytes(state.usedBytes)} used. A download that doesn’t fit waits until there is room.`}</span>
                </div>
            </Option>

            <Option label={'Always Leave Free'}>
                <Select label={'Always leave free on the drive'} value={settings.floorBytes} options={sizes(FLOORS, settings.floorBytes)} onChange={(value) => set({ floorBytes: Number(value) })} />
            </Option>

            <Option label={'Folder'}>
                <div className={styles['input-row']}>
                    <span className={styles['option-desc']}>{state.folder}</span>
                    <button className={styles['action-btn']} onClick={() => attempt(() => downloads.chooseFolder())}>Change</button>
                </div>
            </Option>

            <Option label={'Subtitles to Save'}>
                <Select
                    label={'Subtitles to save'}
                    value={language || ''}
                    options={[{ value: '', label: 'Same as the player' }, ...Object.entries(languageNames as Record<string, string>).map(([value, label]) => ({ value, label }))]}
                    onChange={(value) => set({ subtitleLanguages: value ? [value] : null })}
                />
            </Option>

            {toggle('keepRunning', 'Finish After Closing', 'When you close Neo with downloads on the way, they finish from an icon next to the clock, and then Neo ends by itself.')}

            {toggle('autoEnabled', 'Automatic Downloads', <>
                Downloads what you’re watching with the next episodes, so it starts at once and plays offline.
                The top of Continue Watching goes first, until the space above is used up. Leaves out what you
                haven’t watched for a month or only opened. Uses your debrid service for whatever it has. Without one it uses P2P, which shares the pieces you have with other people
                and shows them your IP address, as P2P streaming already does.
            </>)}

            <Option label={'Episodes Ahead'} className={autoClass}>
                <div className={styles['input-row']}>
                    <span className={styles['option-desc']}>Of each show, after the one you’re on.</span>
                    <Select label={'Episodes ahead'} value={settings.autoEpisodes} disabled={!auto} options={counts(1, 5, 'episode')} onChange={(value) => set({ autoEpisodes: Number(value) })} />
                </div>
            </Option>

            <Option label={'Quality and Size'} className={autoClass}>
                <div className={styles['input-row']}>
                    <Select label={'Quality'} value={settings.autoMaxQuality} disabled={!auto} options={QUALITIES} onChange={(value) => set({ autoMaxQuality: value })} />
                    <Select
                        label={'Largest episode'}
                        value={settings.autoMaxEpisodeBytes}
                        disabled={!auto}
                        options={sizes(EPISODE_SIZES, settings.autoMaxEpisodeBytes).map(({ value, label }) => ({ value, label: `Max ${label}` }))}
                        onChange={(value) => set({ autoMaxEpisodeBytes: Number(value) })}
                    />
                </div>
            </Option>

            {toggle('removeAfterWatching', 'Remove After Watching', 'Deletes automatic downloads once you’ve watched them. Off, they go only when space is needed. What you downloaded yourself always stays.', !auto)}
        </>
    );
};

export default DownloadsSettings;

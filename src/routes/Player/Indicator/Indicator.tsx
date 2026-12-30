import React, { useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { t } from 'i18next';
import { Transition } from 'stremio/components';
import { useBinaryState } from 'stremio/common';
import styles from './Indicator.less';

type Property = {
    label: string,
    format: (value: number) => string,
};

const PROPERTIES: Record<string, Property> = {
    'extraSubtitlesDelay': {
        label: 'SUBTITLES_DELAY',
        format: (value) => `${(value / 1000).toFixed(2)}s`,
    },
};

type VideoState = Record<string, number>;

type Props = {
    className: string,
    videoState: VideoState,
    disabled: boolean,
    // Shown for a moment whenever it changes, not at first.
    message: string | null,
};

const Indicator = ({ className, videoState, disabled, message }: Props) => {
    const timeout = useRef<NodeJS.Timeout | null>(null);
    const prevVideoState = useRef<VideoState>(videoState);
    const prevMessage = useRef<string | null>(message);

    const [shown, show, hide] = useBinaryState(false);
    const [current, setCurrent] = useState<string | null>(null);

    const label = useMemo(() => {
        const property = current && PROPERTIES[current];
        return property && t(property.label);
    }, [current]);

    const value = useMemo(() => {
        const property = current && PROPERTIES[current];
        const value = current && videoState[current];
        return property && value && property.format(value);
    }, [current, videoState]);

    useEffect(() => {
        for (const property of Object.keys(PROPERTIES)) {
            const prev = prevVideoState.current[property];
            const next = videoState[property];

            if (next && next !== prev) {
                setCurrent(property);
                show();

                timeout.current && clearTimeout(timeout.current);
                timeout.current = setTimeout(hide, 1000);
            }
        }

        prevVideoState.current = videoState;
    }, [videoState]);

    useEffect(() => {
        if (message && prevMessage.current) {
            setCurrent(null);
            show();

            timeout.current && clearTimeout(timeout.current);
            timeout.current = setTimeout(hide, 1500);
        }

        prevMessage.current = message;
    }, [message]);

    return (
        <Transition when={shown && !disabled} name={'fade'}>
            <div className={classNames(className, styles['indicator-container'])}>
                <div className={styles['indicator']}>
                    <div>{current ? <>{label} {value}</> : message}</div>
                </div>
            </div>
        </Transition>
    );
};

export default Indicator;

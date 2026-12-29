// What downloads may use, beside the list of them: the space, the folder,
// automatic downloads, and the AI that AI Enhance keeps on this PC.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { Button, MultiselectMenu, Toggle } = require('stremio/components');
const ConfirmDialog = require('stremio/components/ConfirmDialog');
const { useServices } = require('stremio/services');
const { downloads, useAutoStatus, autoStatusText, formatBytes, GB } = require('stremio/services/downloads');
const { useRemasterActions } = require('stremio/services/remaster');
const styles = require('./styles');

const LIMITS_GB = [10, 25, 50, 100, 200, 500, 1000, 2000];

const Setting = ({ title, control, children }) => (
    <section className={styles['setting']}>
        <div className={styles['setting-header']}>
            <h2 className={styles['setting-title']}>{title}</h2>
            {control}
        </div>
        {children}
    </section>
);

Setting.propTypes = { title: PropTypes.string, control: PropTypes.node, children: PropTypes.node };

const Storage = ({ state, attempt }) => {
    const { limitBytes } = state.settings;
    const limits = Array.from(new Set(LIMITS_GB.map((size) => size * GB).concat(limitBytes))).sort((a, b) => a - b);
    const share = (bytes) => ({ width: `${limitBytes > 0 ? Math.min(100, bytes / limitBytes * 100) : 100}%` });
    return (
        <Setting
            title={'Storage'}
            control={
                <MultiselectMenu
                    className={styles['limit']}
                    title={`Up to ${formatBytes(limitBytes)}`}
                    options={limits.map((bytes) => ({ value: bytes, label: formatBytes(bytes) }))}
                    value={limitBytes}
                    onSelect={(value) => attempt(() => downloads.setSettings({ limitBytes: Number(value) }))}
                />
            }
        >
            <div className={styles['meter']}>
                <div className={styles['reserved']} style={share(state.committedBytes)} />
                <div className={styles['used']} style={share(state.usedBytes)} />
            </div>
            <div className={classnames(styles['setting-line'], styles['wraps'])}>
                <span>{`${formatBytes(state.usedBytes)} used`}</span>
                <span>{state.freeBytes !== null ? `${formatBytes(state.freeBytes)} free on the drive` : 'The drive isn’t connected'}</span>
            </div>
            <div className={styles['setting-line']}>
                <span className={styles['path']} title={state.folder}>{state.folder}</span>
                <Button className={styles['link']} title={'Choose where new downloads go'} onClick={() => attempt(() => downloads.chooseFolder())}>Change folder</Button>
            </div>
            {state.recovered ? <p className={styles['notice']}>The list of downloads was damaged, so an earlier copy was restored.</p> : null}
            {state.torrentsWork === false ? <p className={styles['notice']}>Stremio’s streaming server changed, so torrents can’t be downloaded for now. Direct links still work.</p> : null}
        </Setting>
    );
};

Storage.propTypes = { state: PropTypes.object.isRequired, attempt: PropTypes.func.isRequired };

// Whether they are on, and how far they are.
const Automatic = ({ state, attempt }) => {
    const { shell } = useServices();
    const status = useAutoStatus();
    const on = state.settings.autoEnabled;
    return (
        <Setting
            title={'Automatic downloads'}
            control={<Toggle className={styles['toggle']} checked={on} title={on ? 'Stop automatic downloads. What’s already here stays.' : 'Turn automatic downloads on'} onClick={() => attempt(() => downloads.setSettings({ autoEnabled: !on }))} />}
        >
            <p className={styles['setting-text']}>
                {on ? (shell.active ? autoStatusText(status, state.items) : 'On. The Neo app looks after them while it’s open.') : 'Keeps what you’re watching on this PC, with the next episodes, starting at the top of Continue Watching.'}
            </p>
            {
                on && status !== null && status.leftOut > 0 ?
                    <p className={styles['setting-text']}>
                        {`Left out: ${status.leftOut} title${status.leftOut === 1 ? '' : 's'} you haven’t watched for a month or only opened. Watch one and it’s included again.`}
                    </p>
                    :
                    null
            }
        </Setting>
    );
};

Automatic.propTypes = { state: PropTypes.object.isRequired, attempt: PropTypes.func.isRequired };

const EnhanceAi = ({ bytes }) => {
    const { removeAi } = useRemasterActions();
    const [asking, setAsking] = React.useState(false);
    const close = () => setAsking(false);
    return (
        <Setting
            title={'AI Enhance'}
            control={<Button className={styles['link']} title={'Remove the AI from this PC. Enhanced films stay.'} onClick={() => setAsking(true)}>Remove</Button>}
        >
            <p className={styles['setting-text']}>{`Its AI takes ${formatBytes(bytes)} on the Windows drive, besides the space above.`}</p>
            {
                asking ?
                    <ConfirmDialog title={'Remove the AI?'} confirm={'Remove'} onConfirm={() => { close(); removeAi(); }} onClose={close}>
                        Enhanced films stay and play as before. What isn’t finished is cancelled. To enhance another film, the AI is downloaded again.
                    </ConfirmDialog>
                    :
                    null
            }
        </Setting>
    );
};

EnhanceAi.propTypes = { bytes: PropTypes.number.isRequired };

const Settings = ({ state, attempt }) => {
    const setup = state.remaster ? state.remaster.setup : null;
    return (
        <aside className={styles['settings']}>
            <Storage state={state} attempt={attempt} />
            <Automatic state={state} attempt={attempt} />
            {setup !== null && setup.takes > 0 && !setup.running ? <EnhanceAi bytes={setup.takes} /> : null}
        </aside>
    );
};

Settings.propTypes = { state: PropTypes.object.isRequired, attempt: PropTypes.func.isRequired };

module.exports = Settings;

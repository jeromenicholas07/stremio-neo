// Which version of the film is on: as downloaded, or at one of the qualities of
// AI Enhance. The one that is on leads back to the one before.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { fullName } = require('stremio/services/remaster/versions');
const styles = require('./styles');

const VersionSwitch = ({ versions, shown, onShow, onFlip }) => (
    <div className={styles['version-switch']} role={'radiogroup'} aria-label={'Version'}>
        <EnhanceIcon className={styles['icon']} />
        {versions.map((version) => {
            const on = version.id === shown;
            return (
                <Button
                    key={version.id}
                    className={classnames(styles['version'], { [styles['on']]: on, [styles['enhanced']]: version.id !== 'original' })}
                    title={on ? 'Back to the one before (V)' : `Show: ${fullName(version)}`}
                    role={'radio'}
                    aria-checked={on}
                    tabIndex={-1}
                    onClick={() => (on ? onFlip() : onShow(version.id))}
                >
                    {version.name}
                </Button>
            );
        })}
    </div>
);

VersionSwitch.propTypes = {
    versions: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string })).isRequired,
    shown: PropTypes.string,
    onShow: PropTypes.func.isRequired,
    onFlip: PropTypes.func.isRequired,
};

module.exports = VersionSwitch;

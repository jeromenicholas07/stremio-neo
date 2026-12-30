// Which version of the film to show: as downloaded, or at one of the qualities
// of AI Enhance. It stays open, to go back and forth and compare.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { t } = require('i18next');
const Option = require('../SpeedMenu/Option');
const styles = require('./styles');

const VersionsMenu = ({ className, versions, shown, onShow }) => {
    const onMouseDown = React.useCallback((event) => {
        event.nativeEvent.versionsMenuClosePrevented = true;
    }, []);
    return (
        <div className={classnames(className, styles['versions-menu-container'])} onMouseDown={onMouseDown}>
            <div className={styles['title']}>{t('PLAYER_VERSION', 'Version')}</div>
            <div className={styles['options-container']}>
                {versions.map(({ id, name }) => (
                    <Option key={id} className={styles['option']} value={id} label={name} selected={id === shown} onSelect={onShow} />
                ))}
            </div>
        </div>
    );
};

VersionsMenu.propTypes = {
    className: PropTypes.string,
    versions: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string })).isRequired,
    shown: PropTypes.string,
    onShow: PropTypes.func.isRequired,
};

module.exports = VersionsMenu;

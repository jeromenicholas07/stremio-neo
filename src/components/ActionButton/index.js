// A round button with an icon, for what can be done with one line of a list.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { default: Button } = require('stremio/components/Button');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const styles = require('./styles');

// The app's icon set has none for these.
const DRAWN = {
    pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
    folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
};

const ActionButton = ({ className, title, icon, href, tabIndex, disabled, onClick }) => (
    <Button className={classnames(className, styles['action-button'], { [styles['accent']]: icon === 'enhance' })} title={title} aria-label={title} href={href} tabIndex={tabIndex} disabled={disabled} aria-disabled={disabled} onClick={onClick}>
        {
            icon === 'enhance' ?
                <EnhanceIcon className={styles['icon']} />
                :
                DRAWN[icon] ?
                    <svg className={styles['icon']} viewBox={'0 0 24 24'} aria-hidden={true}><path fill={'currentColor'} d={DRAWN[icon]} /></svg>
                    :
                    <Icon className={styles['icon']} name={icon} />
        }
    </Button>
);

ActionButton.propTypes = {
    className: PropTypes.string,
    title: PropTypes.string.isRequired,
    // A name from the app's icon set, 'pause', 'folder' or 'enhance'.
    icon: PropTypes.string.isRequired,
    href: PropTypes.string,
    tabIndex: PropTypes.number,
    disabled: PropTypes.bool,
    onClick: PropTypes.func,
};

module.exports = ActionButton;

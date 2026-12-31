// "AI Enhance" at the bottom left of a title's page: opens and closes its card
// above the streams. Not there where no such work is possible at all.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { Button } = require('stremio/components');
const EnhanceIcon = require('stremio/components/EnhanceIcon');
const { useRemasterEngine } = require('stremio/services/remaster');
const styles = require('./styles');

const EnhanceButton = ({ className, open, onToggle }) => {
    const engine = useRemasterEngine();
    if (engine === null || engine.unfit === 'no-card') return null;
    return (
        <Button
            className={classnames(className, styles['enhance-button'], { [styles['open']]: open })}
            title={open ? 'Close AI Enhance' : 'Have an AI redraw a poor copy, or make a clean film 4K'}
            aria-expanded={open}
            onClick={onToggle}
        >
            <EnhanceIcon className={styles['icon']} />
            <span className={styles['name']}>AI Enhance</span>
        </Button>
    );
};

EnhanceButton.propTypes = {
    className: PropTypes.string,
    open: PropTypes.bool,
    onToggle: PropTypes.func.isRequired,
};

module.exports = EnhanceButton;

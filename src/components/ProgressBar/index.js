// How far something is, as a thin bar.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const styles = require('./styles');

const ProgressBar = ({ className, percent, accent }) => (
    <div
        className={classnames(className, styles['progress-bar'], { [styles['accent']]: accent })}
        role={'progressbar'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
    >
        <div className={styles['fill']} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
);

ProgressBar.propTypes = {
    className: PropTypes.string,
    percent: PropTypes.number.isRequired,
    // In AI Enhance's color.
    accent: PropTypes.bool,
};

module.exports = ProgressBar;

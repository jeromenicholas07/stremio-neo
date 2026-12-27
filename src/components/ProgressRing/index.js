// The ring around a round button that shows how far something is.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const styles = require('./styles');

const RADIUS = 15;
const LENGTH = 2 * Math.PI * RADIUS;

// `percent`: null while that is not known, which turns.
const ProgressRing = ({ percent }) => (
    <svg className={classnames(styles['ring'], { [styles['turning']]: percent === null })} viewBox={'0 0 36 36'}>
        <circle className={styles['track']} cx={18} cy={18} r={RADIUS} />
        <circle
            className={styles['bar']}
            cx={18}
            cy={18}
            r={RADIUS}
            strokeDasharray={LENGTH}
            strokeDashoffset={LENGTH * (1 - Math.max(percent === null ? 25 : percent, 3) / 100)}
        />
    </svg>
);

ProgressRing.propTypes = { percent: PropTypes.number };

module.exports = ProgressRing;

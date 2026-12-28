// The wand that stands for "AI Enhance" everywhere, drawn in the line style of
// the app's own icons.

const React = require('react');
const PropTypes = require('prop-types');

const EnhanceIcon = ({ className }) => (
    <svg className={className} viewBox={'0 0 24 24'} fill={'none'} stroke={'currentColor'} strokeWidth={1.8} strokeLinecap={'round'} strokeLinejoin={'round'} aria-hidden={true}>
        <path d={'M3.6 17.9 14 7.5a1.7 1.7 0 0 1 2.5 2.5L6.1 20.4a1.75 1.75 0 0 1-2.5-2.5z'} />
        <path d={'M11.7 9.8l2.5 2.5'} />
        <path d={'M19.6 2.7v3.4M17.9 4.4h3.4M20.3 12.6v2.8M18.9 14h2.8M9.3 3v2.8M7.9 4.4h2.8'} />
    </svg>
);

EnhanceIcon.propTypes = { className: PropTypes.string };

module.exports = EnhanceIcon;

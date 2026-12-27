// The sparkle that stands for "4K Enhance" everywhere.

const React = require('react');
const PropTypes = require('prop-types');

const EnhanceIcon = ({ className }) => (
    <svg className={className} viewBox={'0 0 24 24'} aria-hidden={true}>
        <path fill={'currentColor'} d={'M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9z'} />
        <path fill={'currentColor'} d={'M18.5 13l.95 2.55L22 16.5l-2.55.95L18.5 20l-.95-2.55L15 16.5l2.55-.95z'} />
    </svg>
);

EnhanceIcon.propTypes = { className: PropTypes.string };

module.exports = EnhanceIcon;

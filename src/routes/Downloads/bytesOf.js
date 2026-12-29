// What a download takes on this PC now, with its enhanced versions.

const { levelsOf } = require('stremio/services/remaster');

const bytesOf = (item) => (item.status === 'done' ? item.size || 0 : item.received) + levelsOf(item).reduce((sum, { ready, size }) => sum + (ready ? size : 0), 0);

module.exports = bytesOf;

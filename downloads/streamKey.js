// Names one file among an episode's streams, the same way in the engine and in
// the interface, so "already tried this one" means the same thing to both.
// Never contains an address: direct links carry account keys.

function streamKey(stream) {
    if (!stream || typeof stream !== 'object') return '';
    if (typeof stream.infoHash === 'string') {
        return `${stream.infoHash.toLowerCase()}:${Number.isInteger(stream.fileIdx) ? stream.fileIdx : ''}`;
    }
    const hints = stream.behaviorHints || {};
    const name = hints.filename || stream.filename || `${stream.name || ''} ${stream.title || stream.description || ''}`;
    const size = hints.videoSize || stream.videoSize || '';
    return `${String(name).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 200)}|${size}`;
}

module.exports = streamKey;

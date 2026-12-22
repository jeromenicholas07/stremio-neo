// A stream object in the form a player link carries it.
// stremio-core's Stream::encode: serde_json → deflate → standard base64.
async function encodeStreamForCore(streamObj) {
    const json = JSON.stringify(streamObj);
    const compressed = await new Response(
        new Blob([json]).stream().pipeThrough(new CompressionStream('deflate'))
    ).arrayBuffer();
    let binary = '';
    for (const byte of new Uint8Array(compressed)) binary += String.fromCharCode(byte);
    return btoa(binary);
}

module.exports = encodeStreamForCore;

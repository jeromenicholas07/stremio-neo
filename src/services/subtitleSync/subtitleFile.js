// Copyright (C) 2017-2026 Smart code 203358507

// A downloaded subtitle file as cues ({ start, end, text }, in ms) for the sync.

function parseTimestamp(timestamp) {
    const parts = timestamp.replace(',', '.').split(':');
    const seconds = parseFloat(parts.pop());
    const minutes = parseInt(parts.pop() || '0', 10);
    const hours = parseInt(parts.pop() || '0', 10);
    return (hours * 3600 + minutes * 60 + seconds) * 1000;
}

function parseSRT(text) {
    const cues = [];
    const blocks = text.trim().replace(/\r\n/g, '\n').split(/\n\n+/);

    for (const block of blocks) {
        const lines = block.split('\n');
        const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
        if (timeLineIndex === -1) continue;

        const [startStr, endStr] = lines[timeLineIndex].split('-->').map((s) => s.trim());
        const textContent = lines.slice(timeLineIndex + 1).join(' ')
            .replace(/<[^>]+>/g, '')
            .replace(/\{[^}]+\}/g, '')
            .trim();

        if (textContent) {
            cues.push({
                start: parseTimestamp(startStr),
                end: parseTimestamp(endStr),
                text: textContent,
            });
        }
    }

    return cues;
}

function parseWebVTT(text) {
    const cues = [];
    const content = text.replace(/\r\n/g, '\n');
    const blocks = content.split(/\n\n+/);

    for (const block of blocks) {
        const lines = block.split('\n');
        const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
        if (timeLineIndex === -1) continue;

        const [startStr, endStr] = lines[timeLineIndex].split('-->').map((s) => s.trim().split(' ')[0]);
        const textContent = lines.slice(timeLineIndex + 1).join(' ')
            .replace(/<[^>]+>/g, '')
            .replace(/\{[^}]+\}/g, '')
            .trim();

        if (textContent) {
            cues.push({
                start: parseTimestamp(startStr),
                end: parseTimestamp(endStr),
                text: textContent,
            });
        }
    }

    return cues;
}

// SubStation Alpha: "Dialogue: layer,start,end,style,name,l,r,v,effect,text".
function parseASS(text) {
    const cues = [];
    for (const line of text.split('\n')) {
        const match = line.match(/^\s*Dialogue\s*:\s*[^,]*,([^,]*),([^,]*),(?:[^,]*,){6}(.*)$/i);
        if (!match) continue;
        const content = match[3].replace(/\{[^}]*\}/g, '').replace(/\\[Nnh]/g, ' ').trim();
        if (content) cues.push({ start: parseTimestamp(match[1].trim()), end: parseTimestamp(match[2].trim()), text: content });
    }
    return cues;
}

function parseSubtitles(text) {
    const trimmed = text.replace(/^\ufeff/, '').trim();
    if (/^\[Script Info\]/i.test(trimmed)) {
        return parseASS(trimmed);
    }
    if (trimmed.startsWith('WEBVTT')) {
        return parseWebVTT(trimmed);
    }
    return parseSRT(trimmed);
}

function decode(buffer) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        // An old file. Accents may come out wrong, which the sync can bear.
        return new TextDecoder('windows-1252').decode(buffer);
    }
}

/**
 * @param {{ url?: string | null, fallbackUrl?: string, buffer?: ArrayBuffer }} track - as the video library lists it
 * @returns {Promise<Array<{ start: number, end: number, text: string }>>} ms, in order
 */
async function loadCues(track, signal) {
    if (track.buffer) return parseSubtitles(decode(track.buffer));
    let lastError = new Error('No subtitle address');
    for (const url of [track.url, track.fallbackUrl]) {
        if (typeof url !== 'string') continue;
        try {
            const response = await fetch(url, { signal });
            if (!response.ok) throw new Error(`The subtitles could not be read (${response.status})`);
            const cues = parseSubtitles(decode(await response.arrayBuffer()));
            if (cues.length > 0) return cues.sort((a, b) => a.start - b.start);
            lastError = new Error('The subtitles are empty');
        } catch (error) {
            if (signal && signal.aborted) throw error;
            lastError = error;
        }
    }
    throw lastError;
}

module.exports = { parseSubtitles, loadCues };

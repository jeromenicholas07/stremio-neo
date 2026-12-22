// What a download needs besides the video to be watched with no internet: the
// title's details, and subtitles.

const langs = require('langs');
const { serves, askAddon } = require('./streams');

// Three-letter code for whatever an add-on calls a language ("en", "eng",
// "English", "pt-br").
function languageCode(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    const plain = text.toLowerCase().split(/[-_]/)[0];
    const found = plain.length === 2 ? langs.where('1', plain)
        : plain.length === 3 ? langs.where('2', plain) || langs.where('2B', plain) || langs.where('2T', plain) || langs.where('3', plain)
            : langs.where('name', text[0].toUpperCase() + text.slice(1).toLowerCase());
    return found ? found['2'] : /^[a-z]{3}$/.test(plain) ? plain : null;
}

/** A title's details from the first add-on that has them, or null. */
async function fetchMeta(addons, type, id) {
    for (const addon of (addons || []).filter((candidate) => serves(candidate, 'meta', type, id))) {
        const answer = await askAddon(addon, `meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}`);
        if (answer && answer.meta && typeof answer.meta.name === 'string') return answer.meta;
    }
    return null;
}

// Tried in turn for one language: a link may be dead, or not lead to subtitles.
const MAX_PER_LANGUAGE = 5;

// Some add-ons route subtitles through Stremio's own server on this PC; the
// engine fetches the file itself, so it needs the address inside. It can't
// open the archives that server can.
function directUrl(url) {
    try {
        const parsed = new URL(url);
        const from = /^(?:127\.0\.0\.1|localhost)$/.test(parsed.hostname) ? parsed.searchParams.get('from') : null;
        const direct = from || url;
        const usable = /^https?:\/\//i.test(direct) && !/^https?:\/\/(?:127\.|localhost)/i.test(direct)
            && !/\.(?:zip|rar|7z|gz)$/i.test(new URL(direct).pathname);
        return usable ? direct : null;
    } catch {
        return null;
    }
}

/**
 * The best subtitles for a finished download in each wanted language.
 * @returns {Promise<Array<{ lang: string, url: string, others: string[] }> | null>} null when
 *   no add-on answered
 */
async function fetchSubtitles(addons, item, languages) {
    const wanted = Array.from(new Set((languages || []).map(languageCode).filter(Boolean)));
    const asked = (addons || []).filter((addon) => serves(addon, 'subtitles', item.type, item.videoId));
    if (wanted.length === 0 || asked.length === 0) return [];
    const about = new URLSearchParams();
    if (item.videoHash) about.set('videoHash', item.videoHash);
    if (item.size) about.set('videoSize', String(item.size));
    const name = item.stream.filename || item.sourceName;
    if (name) about.set('filename', name);
    const path = `subtitles/${encodeURIComponent(item.type)}/${encodeURIComponent(item.videoId)}/${String(about).replace(/\+/g, '%20')}`;
    const answers = await Promise.all(asked.map((addon) => askAddon(addon, path)));
    if (answers.every((answer) => answer === null)) return null;
    const offered = answers.flatMap((answer) => (answer && Array.isArray(answer.subtitles) ? answer.subtitles : []))
        .map((subtitles) => ({ lang: languageCode(subtitles.lang), url: directUrl(subtitles.url) }))
        .filter(({ lang, url }) => lang && url);
    // Add-ons list the best match first.
    return wanted.map((lang) => {
        const [url, ...others] = Array.from(new Set(offered.filter((entry) => entry.lang === lang).map((entry) => entry.url))).slice(0, MAX_PER_LANGUAGE);
        return url ? { lang, url, others } : null;
    }).filter(Boolean);
}

module.exports = { languageCode, fetchMeta, fetchSubtitles, directUrl };

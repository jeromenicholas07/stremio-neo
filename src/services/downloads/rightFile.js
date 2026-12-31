// Whether a file on offer is the film or episode wanted, going by its name.
// Nobody looks at the list before an automatic download, and add-ons do mix in
// other episodes, shows with a similar name and recordings from a cinema.

const { detectIsForeign, detectQuality } = require('../../common/autoPick');
const { sizeOf } = require('../skipSegments/neighbours');

// Above 8 Mbit/s, or 20 in 4K, an episode takes several times the space for
// little gain.
const MAX_BYTES_PER_MINUTE = 60 * 1024 * 1024;
const MAX_BYTES_PER_MINUTE_4K = 150 * 1024 * 1024;

const FLAGS = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;
// Several languages in one file: often not English first.
const SEVERAL_LANGUAGES = /\b(?:multi|dual|rus|ukr|lat|cze|hun|fra|fre|ger|por|spa|jpn|hin|tam|tel)\b/;
const CINEMA = /\b(?:hd)?(?:cam|camrip|ts|tsrip|telesync|telecine)\b/;
const THREE_D = /\b(?:3d|hsbs|half sbs|h sbs)\b/;
const NOT_THE_VIDEO = /\b(?:sample|trailer|featurette|deleted scenes|behind the scenes)\b/;
// With more against it than this, a file isn't worth the guess.
const MAX_DOUBTS = 2;

// "Two.and.a.Half.Men" and "Two and a Half Men" become the same.
const plain = (text) => ` ${String(text || '').normalize('NFD').replace(/[\u0300-\u036f'’`]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

// Every episode a name states, as [season, first, last]. Only the forms that
// can't mean anything else: S01E02, 1x02, "Season 1 Episode 2".
function episodesIn(text) {
    const found = [];
    const add = (season, first, last) => {
        const [from, to] = [Number(first), Number(last)];
        found.push([Number(season), from, last && to > from ? to : from]);
    };
    for (const [, season, first, last] of text.matchAll(/(?<![a-z0-9])s(\d{1,3})[ ._-]*ep?(\d{1,3})(?:[ ._-]*(?:e|-)[ ._-]*e?(\d{1,3}))?(?![\dpx])/gi)) add(season, first, last);
    for (const [, season, first, last] of text.matchAll(/(?<![\w.])(\d{1,2})x(\d{2})(?:-(\d{2}))?(?!\d)/gi)) add(season, first, last);
    for (const [, season, first, last] of text.matchAll(/\bseason[ ._-]*(\d{1,2})[ ._,-]+(?:episodes?|ep)[ ._-]*(\d{1,3})(?: ?(?:to|-) ?(\d{1,3})(?![\dpx]))?/gi)) add(season, first, last);
    return found;
}

/** Whether a file's name says it was recorded in a cinema. Its own title says nothing: there is a film called "Cam". */
const fromCinema = (name, title) => CINEMA.test(title ? plain(name).split(plain(title)).join(' ') : plain(name));

/**
 * @param {object} stream - as an add-on gives it
 * @param {{ type: string, name?: string, year?: string, season?: number,
 *   episode?: number, runtime?: number }} want - what is known of the film or
 *   episode; `runtime` in minutes
 * @param {{ englishOnly?: boolean }} [options]
 * @returns {number|null} null: certainly not it. Otherwise how much speaks
 *   against it, 0 being a sure one
 */
function doubtsAbout(stream, want, { englishOnly = true } = {}) {
    const description = stream.description || stream.title || '';
    const [torrent] = description.split('\n');
    const file = String((stream.behaviorHints && stream.behaviorHints.filename) || '').replace(/\.[a-z0-9]{2,4}$/i, '');
    const name = want.name ? plain(want.name) : null;
    // Its own title says nothing about a file: "1917", "Cam", "The French Dispatch".
    const without = (text) => (name === null ? plain(text) : plain(text).replace(name, ' '));
    const label = file || torrent;
    const rest = without(label);
    const years = (rest.match(/\b(?:19|20)\d{2}\b/g) || []).map(Number);
    const started = Number(want.year) || null;
    let doubts = 0;

    const episodes = episodesIn(label);
    if (want.type === 'series') {
        const own = episodes.filter(([season, first, last]) => season === want.season && first <= want.episode && want.episode <= last);
        if (episodes.length > 0 && own.length === 0) return null;
        if (episodes.length === 0 || own.every(([, first, last]) => first !== last)) doubts += 1;
        // Likely an older show with the same name, though some are filed under
        // the year of their pilot. Later years are when an episode was aired.
        if (started && years.length > 0 && years.every((year) => year < started - 1)) doubts += 3;
    } else {
        if (episodes.length > 0) return null;
        if (started && years.length > 0 && !years.some((year) => Math.abs(year - started) <= 1)) return null;
        if (CINEMA.test(rest) || THREE_D.test(rest)) return null;
        // Telecine, or just as often "theatrical cut".
        if (/\btc\b/.test(rest)) doubts += 1;
    }

    // An episode's number still says something under another name; a film has
    // nothing else.
    if (name !== null && !plain(file).includes(name) && !plain(torrent).includes(name)) doubts += want.type === 'series' ? 2 : 3;
    if (NOT_THE_VIDEO.test(rest)) doubts += 3;
    // "4K" that a computer made up from a lower quality.
    const both = `${rest} ${without(torrent)}`;
    if (/upscal(?:e|ed|er|ing)\b/.test(both) || (detectQuality(stream).startsWith('4k') && /\bai\b/.test(both))) doubts += 3;
    if (englishOnly) {
        const text = `${without(stream.name)} ${without(description)} ${without(file)}`;
        const flags = `${stream.name || ''} ${description}`.match(FLAGS) || [];
        const others = SEVERAL_LANGUAGES.test(text) || flags.some((flag) => detectIsForeign({ description: flag }))
            || detectIsForeign({ description: text.replace(/\b(?:eng|english)\b/g, ' ') });
        if (others) doubts += 2;
    }
    const size = sizeOf(stream);
    const most = detectQuality(stream).startsWith('4k') ? MAX_BYTES_PER_MINUTE_4K : MAX_BYTES_PER_MINUTE;
    if (size !== null && want.runtime > 0 && size > want.runtime * most) doubts += 1;
    return doubts;
}

module.exports = { fromCinema, doubtsAbout, MAX_DOUBTS };

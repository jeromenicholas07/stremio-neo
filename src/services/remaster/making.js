// Watching a film that AI Enhance is still working on. The engine plays it from
// a file that fills up as the AI goes on (downloads/growing.js); here is what
// the player has to know about that.

const { levelsOf, statusText, aboutText } = require('./text');

const ADDRESS = /^(http:\/\/127\.0\.0\.1:\d+\/file\/[^/]+\/making\/([a-z]+)\/)[^/]+$/;
// This close to the end of what is made, a jump ahead goes no further.
const EDGE_MS = 5000;
// A stop so close before it is because of it.
const NEAR_MS = 15000;
const STANDS_MS = 100;

/** The level a stream is of while it is made; null for any other stream. */
function levelIn(stream) {
    const found = stream && typeof stream.url === 'string' ? ADDRESS.exec(stream.url) : null;
    return found ? found[2] : null;
}

/**
 * How far it is made: `{ until, waitsAt, note }`, in ms of the film. `until` is
 * null once all of it is there, `waitsAt` is where the player has to wait, and
 * `note` says until when.
 */
function madeOf(item, engine, id) {
    const level = levelsOf(item).find((other) => other.level === id);
    if (!level || !level.early) return { until: null, waitsAt: null, note: null };
    const { until, waitsAt, next } = level.early;
    return { until, waitsAt, note: noteOf(level, next, item, engine) };
}

function noteOf(level, next, item, engine) {
    if (level.status === 'paused') return 'Enhancing is paused. Resume it in Downloads to watch on.';
    if (level.status === 'working' && level.reason === null) return `The next part is still being enhanced.${next !== null ? ` It goes on in ${next < 50 ? 'less than a minute' : aboutText(next)}.` : ''}`;
    const status = statusText(level, item, engine);
    return level.status === 'error' ? status : `${status}. The film goes on after that.`;
}

/** Where a jump to `time` ends up, from `now`. */
const within = ({ until }, time, now) => (until === null ? time : Math.min(time, Math.max(until - EDGE_MS, now || 0)));

/** Where to begin, having watched up to `time` before: where nothing is made yet, there is only the beginning. */
const beginAt = ({ until }, time) => (until === null || time <= until ? time : 0);

/** Why the player stands still, when that is because it has caught up with the AI. */
const noteAt = ({ waitsAt, note }, time) => (waitsAt !== null && typeof time === 'number' && time >= waitsAt - NEAR_MS ? note : null);

/**
 * Whether the player stands where what is made ends. It says so itself, but not
 * always: hardly has it gone to another version there, it takes itself for playing.
 */
const standsAt = ({ waitsAt }, time) => waitsAt !== null && typeof time === 'number' && Math.abs(time - waitsAt) <= STANDS_MS;

/** The same film with only its sound, all of it: for lining up subtitles. */
const soundOf = (stream) => ({ ...stream, url: `${ADDRESS.exec(stream.url)[1]}listen.mkv` });

module.exports = { levelIn, madeOf, within, beginAt, noteAt, standsAt, soundOf };

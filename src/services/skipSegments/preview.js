// Whether what follows the credits is a preview of the next episode: HBO's
// "next on" closes Curb Your Enthusiasm's files with 32 s of clips, talking
// all through, which looks just like a scene after the credits (Rick and
// Morty) and is nothing to wait for. A preview is cut from the next episode,
// so its lines are heard there word for word, in several places; a scene of
// this episode is not (measured on both shows: 10 to 25 s of Curb's clips
// found in 3 to 7 places, nothing but the network's jingle for the others).

const { isReadable, sizeOf, pickReferenceStreams } = require('./neighbours');
const { detectIsForeign } = require('../../common/autoPick');

// Clips are a few seconds long; music under a preview raises the error rate
// of what matches.
const CLIP_MATCH = { minSeconds: 2.5, windowSeconds: 1.5, maxResults: 8 };
const CLIP_BIT_ERROR_RATE = 0.32;
// This much of it found, in at least two places that are not one stretch
// running on: a theme or a jingle both episodes play is one place.
const FOUND_SECONDS = 8;
const PLACES = 2;
const SAME_PLACE_SECONDS = 5;

/**
 * @param {Array<{ startA: number, seconds: number, at: number, bitErrorRate: number }>} matches -
 *   stretches of the scene heard in the next episode: where in the scene, how
 *   long, and `at` where in the episode
 */
function isPreview(matches) {
    const heard = matches.filter((match) => match.bitErrorRate <= CLIP_BIT_ERROR_RATE);
    const places = [];
    for (const match of heard) {
        const shift = match.at - match.startA;
        if (!places.some((other) => Math.abs(other - shift) <= SAME_PLACE_SECONDS)) places.push(shift);
    }
    return places.length >= PLACES && heard.reduce((sum, match) => sum + match.seconds, 0) >= FOUND_SECONDS;
}

/**
 * Which of the scenes after the credits are the preview: those with a line
 * in the next episode, once there are enough in all. A fade can split a
 * preview in two, and one piece alone may hold a single line that matches; a
 * scene of this episode before the preview has none.
 *
 * @param {Array} matches - as for isPreview, in one stretch over all scenes
 * @param {Array<{ from: number, to: number }>} scenes - seconds in the file
 * @param {number} from - where that stretch starts in the file
 */
function previewsAmong(matches, scenes, from) {
    if (!isPreview(matches)) return [];
    const heard = matches.filter((match) => match.bitErrorRate <= CLIP_BIT_ERROR_RATE);
    return scenes.filter((scene) => heard.some((match) => from + match.startA < scene.to && from + match.startA + match.seconds > scene.from));
}

// All of the next episode may have to be read, so not a file above about
// 10 Mbit/s, nor one with its sound squeezed too far to match.
const MOST_BYTES_PER_SECOND = 1.25e6;
const LEAST_BYTES_PER_SECOND = 0.05e6;

// A debrid host can answer with a short error clip: then the next one.
const FILES = 3;

/**
 * The files of the next episode to listen to, best first: the release being
 * played if it is not too big, then the smallest. Always in the same
 * language: a dub shares no line with the preview.
 *
 * @param {Array} streams - raw streams of the next episode from the addon
 * @param {object} like - the stream the preview is in
 * @param {number} duration - seconds of this episode, about as long
 */
function pickNextStreams(streams, like, duration) {
    // An addon's raw streams say it in the title, core's in the description.
    const foreign = (stream) => detectIsForeign({ name: stream.name, description: stream.description || stream.title });
    const readable = (streams || []).filter((stream) => {
        const rate = sizeOf(stream) / duration;
        return isReadable(stream) && foreign(stream) === foreign(like) && rate >= LEAST_BYTES_PER_SECOND && rate <= MOST_BYTES_PER_SECOND;
    });
    const group = like.behaviorHints && like.behaviorHints.bingeGroup;
    const same = (stream) => Boolean(group) && Boolean(stream.behaviorHints) && stream.behaviorHints.bingeGroup === group;
    const bySize = pickReferenceStreams(readable, { limit: readable.length });
    return bySize.filter(same).concat(bySize.filter((stream) => !same(stream))).slice(0, FILES);
}

module.exports = {
    CLIP_MATCH,
    isPreview,
    previewsAmong,
    pickNextStreams,
};

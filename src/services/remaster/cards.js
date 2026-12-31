// How fast a graphics card is for this, against the one the times were measured
// on: until Neo has tried it. It goes by what a card can calculate (trillions of
// steps a second, NVIDIA's own figures), which is how image AIs compare within a
// tenth or so. The largest cards gain a little less than that. A laptop's card is
// a smaller one of the same name, and how fast depends on the power the laptop
// gives it: about the middle of what NVIDIA states.

const REFERENCE = 43.9; // RTX 5070 Ti
const LARGE = 0.85;
// With 8 GB the AI has to do it in a way that takes less memory (ai/guard.py).
const LITTLE = { memory: 10, slower: 0.85 };
// Cards from before the RTX 40 have no products in 8 bits: Best and Ultra take longer (ai/kernels/eight.py).
const OLDER = { series: /^[23]0/, levels: ['best', 'ultra'], slower: 0.65 };

const DESKTOP = {
    '2060 SUPER': 7.2, '2060': 6.5, '2070 SUPER': 9.1, '2070': 7.5, '2080 Ti': 13.4, '2080 SUPER': 11.2, '2080': 10.1,
    '3050': 9.1, '3060 Ti': 16.2, '3060': 12.7, '3070 Ti': 21.7, '3070': 20.3, '3080 Ti': 34.1, '3080': 29.8, '3090 Ti': 40, '3090': 35.6,
    '4060 Ti': 22.1, '4060': 15.1, '4070 Ti SUPER': 44.1, '4070 Ti': 40.1, '4070 SUPER': 35.5, '4070': 29.1, '4080 SUPER': 52.2, '4080': 48.7, '4090': 82.6,
    '5050': 13.2, '5060 Ti': 23.7, '5060': 19.2, '5070 Ti': 43.9, '5070': 30.9, '5080': 56.3, '5090': 104.8,
};
const LAPTOP = {
    '3070 Ti': 16, '3070': 16, '3080 Ti': 20, '3080': 19,
    '4060': 13, '4070': 17, '4080': 29, '4090': 34,
    '5050': 11, '5060': 14, '5070 Ti': 23, '5070': 18, '5080': 30, '5090': 36,
};

/** "RTX 4070 Ti SUPER" of the driver's "NVIDIA GeForce RTX 4070 Ti SUPER"; null when it isn't such a card. */
function modelOf({ name }) {
    const found = /\bRTX (\d{4}(?: Ti)?(?: SUPER)?)\b/i.exec(name || '');
    return found ? { model: found[1].replace(/ti/i, 'Ti').replace(/super/i, 'SUPER'), laptop: /laptop|max-q|mobile/i.test(name) } : null;
}

/** At a level, 1 is as fast as an RTX 5070 Ti; null for a card that isn't known, such as one newer than this. */
function powerOf(card, level) {
    const found = card ? modelOf(card) : null;
    const steps = found ? (found.laptop ? LAPTOP : DESKTOP)[found.model] : undefined;
    if (!steps) return null;
    const times = steps / REFERENCE;
    const older = OLDER.series.test(found.model) && OLDER.levels.includes(level);
    return (times > 1 ? times ** LARGE : times) * (card.memory < LITTLE.memory ? LITTLE.slower : 1) * (older ? OLDER.slower : 1);
}

/** What to call it: "RTX 4070 Laptop". */
function shortName(card) {
    const { model, laptop } = modelOf(card);
    return `RTX ${model}${laptop ? ' Laptop' : ''}`;
}

module.exports = { powerOf, shortName };

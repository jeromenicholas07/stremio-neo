// Copyright (C) 2017-2026 Smart code 203358507

// What Neo's pages expect from the engine, where a newer one returns something
// else. Every state passes through here, so the pages don't have to know which
// engine they run on. scripts/compare-engines.js finds what belongs here.

const CONSTANTS = require('stremio/common/CONSTANTS');

// Since 0.6x a link to continue a video ends in ?position=<seconds>, meant for
// players outside Stremio. Neo's player resumes from the library, and the code
// here that reads or extends these links doesn't expect anything after them.
const withoutPosition = (item) => typeof item?.deepLinks?.player === 'string' && item.deepLinks.player.includes('?position=') ?
    { ...item, deepLinks: { ...item.deepLinks, player: item.deepLinks.player.replace(/\?position=\d+$/, '') } }
    :
    item;

const ADAPT = {
    // Rows on Home come with 50 titles instead of 10: five times the cards.
    board: (state) => ({
        ...state,
        catalogs: state.catalogs.map((catalog) => catalog.content?.type === 'Ready' && Array.isArray(catalog.content.content) ?
            { ...catalog, content: { ...catalog.content, content: catalog.content.content.slice(0, CONSTANTS.CATALOG_PREVIEW_SIZE) } }
            :
            catalog),
    }),
    continue_watching_preview: (state) => ({ ...state, items: state.items.map(withoutPosition) }),
    continue_watching: (state) => ({ ...state, catalog: state.catalog.map(withoutPosition) }),
    library: (state) => ({ ...state, catalog: state.catalog.map(withoutPosition) }),
};

const adaptState = (model, state) => state && model in ADAPT ? ADAPT[model](state) : state;

module.exports = adaptState;

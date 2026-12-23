// Copyright (C) 2017-2026 Smart code 203358507

const adaptState = require('../src/services/Core/adaptState');

describe('adaptState', () => {
    it('keeps ten titles in a Home row, and rows that are loading or failed as they are', () => {
        const titles = Array.from({ length: 50 }, (_, id) => ({ id }));
        const loading = { content: { type: 'Loading' } };
        const failed = { content: { type: 'Err', content: { type: 'EmptyContent' } } };
        const state = { selected: null, catalogs: [{ title: 'Popular', content: { type: 'Ready', content: titles } }, loading, failed, { content: null }] };
        const board = adaptState('board', state);
        expect(board.catalogs[0]).toEqual({ title: 'Popular', content: { type: 'Ready', content: titles.slice(0, 10) } });
        expect(board.catalogs.slice(1)).toEqual([loading, failed, { content: null }]);
        expect(state.catalogs[0].content.content).toHaveLength(50);
    });

    it('takes the position off links that continue a video', () => {
        const link = '#/player/eAEB%2F/https%3A%2F%2Fa/https%3A%2F%2Fb/series/tt1/tt1%3A1%3A1';
        const items = [
            { _id: 'tt1', deepLinks: { player: `${link}?position=600`, metaDetailsStreams: '#/detail/series/tt1/tt1%3A1%3A1' } },
            { _id: 'tt2', deepLinks: { player: null, metaDetailsStreams: '#/detail/movie/tt2/tt2' } },
        ];
        for (const [model, key] of [['continue_watching_preview', 'items'], ['continue_watching', 'catalog'], ['library', 'catalog']]) {
            expect(adaptState(model, { [key]: items })[key]).toEqual([
                { _id: 'tt1', deepLinks: { player: link, metaDetailsStreams: '#/detail/series/tt1/tt1%3A1%3A1' } },
                items[1],
            ]);
        }
    });

    it('leaves everything else alone', () => {
        const ctx = { profile: {} };
        expect(adaptState('ctx', ctx)).toBe(ctx);
        expect(adaptState('board', null)).toBe(null);
    });
});

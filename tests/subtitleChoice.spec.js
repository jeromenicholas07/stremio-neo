// Copyright (C) 2017-2026 Smart code 203358507

const { chooseSubtitles, hasOpened } = require('../src/routes/Player/subtitleChoice');

const embedded = (id, lang, label = '') => ({ id: `EMBEDDED_${id}`, lang, label, embedded: true });
const extra = (id, lang = 'eng') => ({ id: `addon_${id}`, lang, label: `https://subs/${id}`, embedded: false });

const state = (patch) => ({ saved: null, language: 'eng', opened: false, embedded: [], extra: [], ...patch });

describe('chooseSubtitles', () => {
    it('waits for the file when downloaded subtitles arrive first', () => {
        // Since the engine update of December 2026 the add-ons answer while
        // the video is still opening. Taking theirs then is what replaced
        // the embedded subtitles.
        expect(chooseSubtitles(state({ extra: [extra(1)] }))).toBe(null);
    });

    it('takes the embedded subtitles once the file is open', () => {
        const choice = chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'dan'), embedded(3, 'eng')], extra: [extra(1)] }));
        expect(choice).toEqual({ id: 'EMBEDDED_3', embedded: true, settled: true });
    });

    it('takes the embedded subtitles when they arrive first', () => {
        expect(chooseSubtitles(state({ embedded: [embedded(1, 'eng')] })).id).toBe('EMBEDDED_1');
    });

    it('takes downloaded subtitles when the open file has none in the language, but stays open to better', () => {
        const choice = chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'dan')], extra: [extra(1, 'fre'), extra(2)] }));
        expect(choice).toEqual({ id: 'addon_2', embedded: false, settled: false });
    });

    it('matches two-letter and three-letter language codes', () => {
        expect(chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'en')], extra: [extra(1)] })).id).toBe('EMBEDDED_1');
        expect(chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'en-US')], extra: [extra(1)] })).id).toBe('EMBEDDED_1');
    });

    it('recognises a track by its name when the file gives no language', () => {
        expect(chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'Track 1', 'English (SDH)')], extra: [extra(1)] })).id).toBe('EMBEDDED_1');
        expect(chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'Track 1', '')], extra: [extra(1)] })).id).toBe('addon_1');
    });

    it('passes over forced and commentary tracks when there is a full one', () => {
        const tracks = [embedded(1, 'eng', 'English (Forced)'), embedded(2, 'eng', 'Commentary'), embedded(3, 'eng', 'English')];
        expect(chooseSubtitles(state({ opened: true, embedded: tracks })).id).toBe('EMBEDDED_3');
    });

    it('does not let a forced track stand in for full downloaded subtitles', () => {
        const choice = chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'eng', 'Forced')], extra: [extra(1)] }));
        expect(choice.id).toBe('addon_1');
    });

    it('goes back to the track picked last time', () => {
        const both = { opened: true, embedded: [embedded(1, 'eng'), embedded(2, 'eng')], extra: [extra(1), extra(2)] };
        expect(chooseSubtitles(state({ ...both, saved: { id: 'EMBEDDED_2', embedded: true } }))).toEqual({ id: 'EMBEDDED_2', embedded: true, settled: true });
        expect(chooseSubtitles(state({ ...both, saved: { id: 'addon_2', embedded: false } }))).toEqual({ id: 'addon_2', embedded: false, settled: true });
    });

    it('uses the default when the track picked last time is not in this file', () => {
        // The next episode is often another release, with its tracks in another order.
        const tracks = [embedded(1, 'eng'), embedded(3, 'spa')];
        expect(chooseSubtitles(state({ opened: true, embedded: tracks, saved: { id: 'EMBEDDED_9', embedded: true } })).id).toBe('EMBEDDED_1');
        expect(chooseSubtitles(state({ opened: true, embedded: tracks, saved: { id: 'EMBEDDED_3', embedded: true, language: 'eng' } })).id).toBe('EMBEDDED_1');
    });

    it('stays open while a downloaded track picked last time has not arrived', () => {
        const saved = { id: 'addon_9', embedded: false };
        expect(chooseSubtitles(state({ opened: true, embedded: [embedded(1, 'eng')], saved }))).toEqual({ id: 'EMBEDDED_1', embedded: true, settled: false });
    });

    it('knows an opening file from an open one', () => {
        // What the Shell's player reports before mpv has opened the file.
        expect(hasOpened({ audioTracks: [], duration: undefined })).toBe(false);
        expect(hasOpened({ audioTracks: [], duration: null })).toBe(false);
        expect(hasOpened({ audioTracks: [{ id: 'EMBEDDED_1' }], duration: undefined })).toBe(true);
        expect(hasOpened({ audioTracks: [], duration: 1000 })).toBe(true);
    });

    it('chooses nothing without a language or a match', () => {
        expect(chooseSubtitles(state({ opened: true, language: null, embedded: [embedded(1, 'eng')] }))).toBe(null);
        expect(chooseSubtitles(state({ opened: true, extra: [extra(1, 'fre')] }))).toBe(null);
    });
});

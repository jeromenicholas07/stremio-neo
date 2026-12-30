// Going from one version of a film to another while it plays.
const { versionsOf, addressOf, optionsOf, inOrder, fullName } = require('../src/services/remaster/versions');
const createPlayerShellTransport = require('../src/services/Shell/playerShellTransport');

const at = (rest) => `http://127.0.0.1:12472/file/abc/${rest}`;
const original = { url: at('Film.mkv') };
const enhanced = (level) => ({ url: at(`remastered/Film%20%5BEnhanced%20${level}%5D.mkv`) });
const making = { url: at('making/best/Film%20%5BEnhanced%20Best%5D.mkv') };
const level = (id, patch) => ({ level: id, status: 'done', ready: true, play: enhanced(id), ...patch });
const item = (levels, patch) => ({ status: 'done', play: levels.length > 0 ? levels[0].play : original, playOriginal: levels.length > 0 ? original : null, remasters: levels, ...patch });

describe('the versions of what plays', () => {
    test('the one that plays comes first, then the original and the finished levels', () => {
        const film = item([level('quick'), level('standard')]);
        expect(versionsOf(film, enhanced('standard')).map(({ id }) => id)).toEqual(['standard', 'original', 'quick']);
        expect(inOrder(versionsOf(film, enhanced('standard'))).map(fullName)).toEqual(['Original', 'Enhanced, Quick', 'Enhanced, Standard']);
    });

    test('one that is still being made can be compared, but not gone to from another', () => {
        const film = { ...item([level('quick')]), remasters: [level('quick'), level('best', { status: 'working', ready: false, play: making })] };
        expect(versionsOf(film, making).map(({ id }) => id)).toEqual(['best', 'original', 'quick']);
        expect(versionsOf(film, enhanced('quick')).map(({ id }) => id)).toEqual(['quick', 'original']);
    });

    test('the original opened by itself is just a film', () => {
        expect(versionsOf(item([level('quick'), level('standard')]), original)).toEqual([]);
    });

    test('there is nothing to choose with one version, or for a stream', () => {
        expect(versionsOf(item([]), original)).toEqual([]);
        expect(versionsOf(null, original)).toEqual([]);
        expect(versionsOf(item([level('quick')]), { url: 'https://example.com/film.mkv' })).toEqual([]);
        expect(versionsOf(item([level('quick')]), { infoHash: 'a'.repeat(40) })).toEqual([]);
        // It doesn't begin at zero: the two would be apart.
        expect(versionsOf(item([level('quick')], { playOriginal: { url: at('Film.ts') } }), enhanced('quick'))).toEqual([]);
    });

    test('mpv gets them as one film, of the others only the picture', () => {
        const address = addressOf(versionsOf(item([level('quick')]), enhanced('quick')));
        const [first, second] = [enhanced('quick').url, original.url];
        expect(address).toBe(`edl://!no_chapters;!no_clip;%${first.length}%${first};!new_stream;!no_chapters;!no_clip;!delay_open,media_type=video,codec=h264;%${second.length}%${second}`);
    });

    test('one that is still being made is read only a little ahead', () => {
        const making = { url: 'http://127.0.0.1:12472/file/abc/making/quick/Film.mkv' };
        expect(optionsOf(versionsOf(item([]), making))).toBe('cache-secs=8');
        expect(optionsOf(versionsOf(item([level('quick')]), enhanced('quick')))).toBe(null);
    });
});

describe('the player’s bridge to the Shell', () => {
    const shell = () => {
        const listeners = {};
        const sent = [];
        return { sent, tell: (event, args) => (listeners[event] || []).forEach((listener) => listener(args)), send: (event, args) => sent.push([event, args]), on: (event, listener) => { (listeners[event] = listeners[event] || []).push(listener); }, off: () => { /* not needed */ } };
    };

    test('opens all versions in place of the one, and forgets a chosen picture before the next film', () => {
        const transport = shell();
        const player = createPlayerShellTransport(transport, { open: (url) => ({ url: url === 'a' ? 'edl://a+b' : url, options: null }) });
        player.send('mpv-command', ['loadfile', 'a', 'replace', '-1', 'start=+60']);
        expect(transport.sent).toEqual([['mpv-command', ['loadfile', 'edl://a+b', 'replace', '-1', 'start=+60']]]);
        createPlayerShellTransport.choosePicture(transport, 2);
        player.send('mpv-command', ['loadfile', 'c']);
        player.send('mpv-command', ['loadfile', 'c']);
        expect(transport.sent.slice(1)).toEqual([['mpv-set-prop', ['vid', '2']], ['mpv-set-prop', ['vid', 'auto']], ['mpv-command', ['loadfile', 'c']], ['mpv-command', ['loadfile', 'c']]]);
    });

    test('where that can’t be opened the film plays by itself', () => {
        const transport = shell();
        const plain = jest.fn();
        const ended = jest.fn();
        const player = createPlayerShellTransport(transport, { open: () => ({ url: 'edl://a+b', options: 'cache-secs=8' }), onPlain: plain });
        player.on('mpv-event-ended', ended);
        player.send('mpv-command', ['loadfile', 'a', 'replace', '-1', 'start=+60']);
        expect(transport.sent).toEqual([['mpv-command', ['loadfile', 'edl://a+b', 'replace', '-1', 'start=+60,cache-secs=8']]]);
        player.send('mpv-command', ['loadfile', 'a']);
        expect(transport.sent[1]).toEqual(['mpv-command', ['loadfile', 'edl://a+b', 'replace', '-1', 'cache-secs=8']]);
        transport.tell('mpv-event-ended', { reason: 'error', error: { message: 'no' } });
        expect(plain).toHaveBeenCalledTimes(1);
        expect(ended).not.toHaveBeenCalled();
        expect(transport.sent[transport.sent.length - 1]).toEqual(['mpv-command', ['loadfile', 'a']]);
        // A second time it is the film's own fault.
        transport.tell('mpv-event-ended', { reason: 'error', error: { message: 'no' } });
        expect(ended).toHaveBeenCalledTimes(1);
    });
});

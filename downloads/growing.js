// A film that can be watched while the AI is still at it (remaster.js).
//
// The player gets one ordinary Matroska file, as long as the finished film,
// with every sound track and all subtitles. It is never written to the disk: it
// is put together while it is read, from the finished pieces of picture
// (00000.mkv, ...) and the rest of the film (beside.mkv, made once).
//
// It consists of parts of ten seconds. Each begins with a frame that can be
// shown without those before it (worker.py sees to that), and has the same large
// room in the file, whatever is in it. So the index at the beginning is right
// before the parts exist, and the player can jump anywhere. The room left over
// is an empty element, which players jump over: it costs nothing.
//
//   head | part 0, empty rest | part 1, empty rest | ...
//
// Reading a part that isn't made yet waits. Meanwhile a tiny packet without a
// picture comes twice a second. Without it the player would hang in that read
// and couldn't even jump back to what is there.

const fsp = require('fs/promises');
const path = require('path');

const PART_SECONDS = 10;
const PART_BYTES = 2 ** 29;
// So much of the film has to be there before it can be started.
const HEAD_MS = 3 * 60 * 1000;
// A player that has run dry gets this much at once: a few longer stops rather
// than one after every piece. As long as it hasn't, it gets each part right away.
const HELD_PARTS = 6;
const DRY_MS = 3000;
const BEAT_MS = 500;
const CHUNK = 256 * 1024;
// The picture's track, out of the way of those in beside.mkv.
const PICTURE = 126;
const CLUSTER_MS = 2000;
// A block says its time in 16 bits, counted from its cluster's.
const FARTHEST_MS = 32768;
const SLACK_MS = 5000; // and may be a little before it

const ID = {
    header: 0x1a45dfa3, segment: 0x18538067,
    info: 0x1549a966, scale: 0x2ad7b1, duration: 0x4489, muxer: 0x4d80, writer: 0x5741,
    tracks: 0x1654ae6b, track: 0xae, number: 0xd7, uid: 0x73c5, kind: 0x83,
    attachments: 0x1941a469,
    cues: 0x1c53bb6b, cue: 0xbb, cueTime: 0xb3, cuePlace: 0xb7, cueTrack: 0xf7, cuePosition: 0xf1,
    cluster: 0x1f43b675, time: 0xe7, block: 0xa3, group: 0xa0, blockInGroup: 0xa1,
    empty: 0xec,
};

// ─── Matroska ────────────────────────────────────────────────────────────

function idBytes(id) {
    const bytes = [];
    for (let left = id; left > 0; left = Math.floor(left / 256)) bytes.unshift(left % 256);
    return Buffer.from(bytes);
}

// Always in eight bytes: how long the head is doesn't depend on what is in it.
function sizeBytes(size) {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(size) + (1n << 56n));
    return bytes;
}

function element(id, ...content) {
    return Buffer.concat([idBytes(id), sizeBytes(content.reduce((sum, { length }) => sum + length, 0)), ...content]);
}

function number(value) {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(value));
    return bytes;
}

function decimal(value) {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleBE(value);
    return bytes;
}

/** The element that begins at `at`: its content is from `from` to `to`. null when there isn't a whole beginning of one. */
function elementAt(bytes, at) {
    if (at >= bytes.length) return null;
    const idLength = Math.clz32(bytes[at]) - 23;
    if (idLength > 4 || at + idLength >= bytes.length) return null;
    const id = bytes.readUIntBE(at, idLength);
    const first = bytes[at + idLength];
    const sizeLength = Math.clz32(first) - 23;
    if (sizeLength > 8 || at + idLength + sizeLength > bytes.length) return null;
    let size = first & (0xff >> sizeLength);
    for (let i = 1; i < sizeLength; i++) size = size * 256 + bytes[at + idLength + i];
    const from = at + idLength + sizeLength;
    // All ones: it doesn't say how long it is.
    const open = size === 2 ** (7 * sizeLength) - 1;
    return { id, start: at, from, to: open ? Infinity : from + size };
}

function* elementsIn(bytes, from, to) {
    let at = from;
    while (at < to) {
        const found = elementAt(bytes, at);
        if (found === null || found.to > to) return;
        yield found;
        at = found.to;
    }
}

const valueOf = (bytes, { from, to }) => {
    let value = 0;
    for (let i = from; i < to; i++) value = value * 256 + bytes[i];
    return value;
};

/**
 * The blocks in a cluster's content: when each is shown (ms), and where it is.
 * `start` to `end` is the whole element, `clock` where in it the block's own
 * time stands.
 */
function blocksOf(bytes, from, to) {
    const blocks = [];
    let time = 0;
    for (const child of elementsIn(bytes, from, to)) {
        if (child.id === ID.time) time = valueOf(bytes, child);
        if (child.id !== ID.block && child.id !== ID.group) continue;
        const block = child.id === ID.block ? child : [...elementsIn(bytes, child.from, child.to)].find(({ id }) => id === ID.blockInGroup);
        if (!block) continue;
        const clock = block.from + Math.clz32(bytes[block.from]) - 23;
        blocks.push({ at: time + bytes.readInt16BE(clock), start: child.start, end: child.to, clock });
    }
    return blocks;
}

// What a file has besides its clusters, and where those are.
async function readLayout(file) {
    const handle = await fsp.open(file, 'r');
    try {
        const { size } = await handle.stat();
        const read = async (from, to) => {
            const bytes = Buffer.alloc(Math.max(0, Math.min(to, size) - from));
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
            return bytes.subarray(0, bytesRead);
        };
        const found = { header: null, tracks: [], attachments: null, clusters: [] };
        let at = 0;
        while (at < size) {
            const bytes = await read(at, at + 64);
            const top = elementAt(bytes, 0);
            if (top === null) break;
            const to = Math.min(size, at + top.to);
            if (top.id === ID.segment) {
                at += top.from;
                continue;
            }
            if (top.id === ID.header) found.header = await read(at, to);
            else if (top.id === ID.attachments) found.attachments = await read(at, to);
            else if (top.id === ID.tracks) {
                const tracks = await read(at + top.from, to);
                for (const track of elementsIn(tracks, 0, tracks.length)) if (track.id === ID.track) found.tracks.push(tracks.subarray(track.start, track.to));
            } else if (top.id === ID.cluster) {
                // Among the first things in it, after a checksum.
                const time = [...elementsIn(bytes, top.from, bytes.length)].find(({ id }) => id === ID.time);
                found.clusters.push({ time: time ? valueOf(bytes, time) : 0, from: at + top.from, to });
            }
            at = to;
        }
        return found;
    } finally {
        await handle.close();
    }
}

// The picture's track as its first piece has it, under its own number.
function pictureTrack(track) {
    const { from, to } = elementAt(track, 0);
    const kept = [...elementsIn(track, from, to)].filter(({ id }) => id !== ID.number && id !== ID.uid).map(({ start, to: end }) => track.subarray(start, end));
    return element(ID.track, element(ID.number, number(PICTURE)), element(ID.uid, number(PICTURE)), ...kept);
}

// The numbers of the sound tracks, as they stand before each of their blocks.
function soundsOf(tracks) {
    return tracks.flatMap((track) => {
        const { from, to } = elementAt(track, 0);
        const own = [...elementsIn(track, from, to)];
        const value = (id) => own.filter((one) => one.id === id).map((one) => valueOf(track, one))[0];
        return value(ID.kind) === 2 && value(ID.number) < 127 ? [value(ID.number)] : [];
    });
}

// A frame's worth of nothing: only the mark that another one begins. The same as sound,
// only the mark that a block ends: who compares versions may take nothing but that from
// this film, and would otherwise hang here, deaf to any jump, until there is more.
function beat(at, sounds) {
    const packet = Buffer.from([0x80 | PICTURE, 0, 0, 0x80, 0, 0, 0, 3, 0x46, 0x01, 0x50]);
    return element(ID.cluster, element(ID.time, number(Math.max(0, at))), element(ID.block, packet),
        ...sounds.map((track) => element(ID.block, Buffer.from([0x80 | track, 0, 0, 0x80, 0xe0]))));
}

// The last few of something that is slow to make.
class Recent {
    constructor(most) {
        this.most = most;
        this.known = new Map();
    }

    get(key, make) {
        const before = this.known.get(key);
        this.known.delete(key);
        const value = before || make();
        this.known.set(key, value);
        if (!before) value.catch(() => this.known.delete(key));
        if (this.known.size > this.most) this.known.delete(this.known.keys().next().value);
        return value;
    }
}

// ─── The film ────────────────────────────────────────────────────────────

class GrowingFilm {
    /**
     * @param {string} work - the job's folder, with the pieces in it
     * @param {{ rate: number, frames: number, late: number, seconds: number, part: number }} about -
     *   the film (study.js), and how many frames there are to a part
     * @param {{ beside: boolean, now?: () => number, beatMs?: number }} options
     *   `beside`: whether there is sound or anything else besides the picture
     */
    constructor(work, about, { beside, now = Date.now, beatMs = BEAT_MS }) {
        this.work = work;
        this.about = about;
        this.beside = beside;
        this.now = now;
        this.beatMs = beatMs;
        // How many frames each finished piece has.
        this.pieces = [];
        this.made = 0;
        this.whole = false;
        // Gone: nobody gets any more of it.
        this.closed = false;
        this.readers = 0;
        this.usedAt = 0;
        this.waiting = new Set();
        // About where in the film the player is: from where it began to read, it
        // can't be further than the time since then.
        this.position = { from: 0, since: 0 };
        this.layout = null;
        this.rest();
        this.count = Math.max(1, Math.ceil(about.frames / about.part));
    }

    get size() { return this.layout === null ? 0 : this.layout.head.length + this.count * PART_BYTES; }
    /** How far it can be played, in ms. */
    get until() { return this.whole ? this.length : this.beginOf(Math.min(this.count - 1, Math.floor(this.made / this.about.part))); }
    get canStart() { return this.layout !== null && (this.whole || this.until >= HEAD_MS); }
    /** Where the player has to wait, and up to where it is to be made for it to go on, in ms; null while it doesn't. */
    get wait() { return [...this.waiting].pop() || null; }

    /** How long the film is, in ms. */
    get length() { return Math.max(this.timeOf(this.about.frames), Math.round((this.about.seconds || 0) * 1000)); }

    /** When a frame is shown, in ms. */
    timeOf(frame) { return Math.round((frame / this.about.rate + this.about.late) * 1000); }
    beginOf(part) { return this.timeOf(part * this.about.part); }

    /** Nobody reads it just now: nothing of it needs to stay in memory. */
    rest() {
        this.pictures = new Recent(2);
        this.others = new Recent(24);
        this.parts = new Recent(3);
    }

    /** Looks at what there is by now. */
    async look() {
        const saved = JSON.parse(await fsp.readFile(path.join(this.work, 'pieces.json'), 'utf8'));
        const made = saved.frames.reduce((sum, count) => sum + count, 0);
        // Pieces are only ever added.
        if (made < this.made) return;
        if (this.layout === null && made > 0) this.layout = await this.layOut();
        this.pieces = saved.frames;
        this.made = made;
        this.whole = saved.whole === true;
    }

    async layOut() {
        const [picture, beside] = await Promise.all([readLayout(this.pieceFile(0)), this.beside ? readLayout(path.join(this.work, 'beside.mkv')) : { tracks: [], attachments: null, clusters: [] }]);
        const info = element(ID.info, element(ID.scale, number(1000000)), element(ID.muxer, Buffer.from('Neo')), element(ID.writer, Buffer.from('Neo')),
            element(ID.duration, decimal(this.length)));
        this.sounds = soundsOf(beside.tracks);
        const before = [info, element(ID.tracks, pictureTrack(picture.tracks[0]), ...beside.tracks), ...(beside.attachments ? [beside.attachments] : [])];
        const cues = (first) => element(ID.cues, ...Array.from({ length: this.count }, (_, part) => element(ID.cue, element(ID.cueTime, number(Math.max(0, this.beginOf(part)))),
            element(ID.cuePlace, element(ID.cueTrack, number(PICTURE)), element(ID.cuePosition, number(first + part * PART_BYTES))))));
        // Places are counted from the beginning of the segment's content.
        const inside = before.reduce((sum, { length }) => sum + length, 0) + cues(0).length;
        const segment = Buffer.concat([idBytes(ID.segment), sizeBytes(inside + this.count * PART_BYTES)]);
        return { head: Buffer.concat([picture.header, segment, ...before, cues(inside)]), clusters: beside.clusters };
    }

    pieceFile(index) { return path.join(this.work, `${String(index).padStart(5, '0')}.mkv`); }

    picture(index) {
        return this.pictures.get(index, async () => {
            const bytes = await fsp.readFile(this.pieceFile(index));
            const blocks = [];
            const segment = [...elementsIn(bytes, 0, bytes.length)].find(({ id }) => id === ID.segment);
            for (const { id, from, to } of elementsIn(bytes, segment.from, segment.to)) if (id === ID.cluster) blocks.push(...blocksOf(bytes, from, to));
            return { bytes, blocks };
        });
    }

    // Which piece a frame is in, and which of its frames it is.
    placeOf(frame) {
        let index = 0;
        let left = frame;
        while (left >= this.pieces[index]) left -= this.pieces[index++];
        return { index, inside: left };
    }

    isReady(part) { return this.whole || part < this.count - 1 && this.made >= (part + 1) * this.about.part; }

    /** What is in a part, without the empty rest. */
    contentOf(part) { return this.parts.get(part, () => this.putTogether(part)); }

    async putTogether(part) {
        const first = Math.min(this.made, part * this.about.part);
        const last = part === this.count - 1;
        const end = last ? this.made : Math.min(this.made, first + this.about.part);
        const blocks = [];
        for (let frame = first; frame < end;) {
            const { index, inside } = this.placeOf(frame);
            const { bytes, blocks: pictures } = await this.picture(index);
            const stop = Math.min(this.pieces[index], inside + end - frame);
            for (let i = inside; i < stop && i < pictures.length; i++) {
                const { clock, end: to } = pictures[i];
                // Its number changes, so its beginning is written anew.
                const from = clock - 1;
                blocks.push({ at: this.timeOf(frame + i - inside), order: 0, write: (time) => {
                    const block = Buffer.concat([idBytes(ID.block), sizeBytes(to - from), bytes.subarray(from, to)]);
                    block[9] = 0x80 | PICTURE;
                    block.writeInt16BE(time, 10);
                    return block;
                } });
            }
            frame += stop - inside;
        }
        const from = part === 0 ? -Infinity : this.beginOf(part);
        const to = last ? Infinity : this.beginOf(part + 1);
        for (const cluster of this.layout.clusters) {
            if (cluster.time <= from - FARTHEST_MS || cluster.time >= to + SLACK_MS) continue;
            const { bytes, blocks: others } = await this.besideAt(cluster);
            for (const { at, start, end: stop, clock } of others) {
                if (at < from || at >= to) continue;
                blocks.push({ at, order: 1, write: (time) => {
                    const block = Buffer.from(bytes.subarray(start, stop));
                    block.writeInt16BE(time, clock - start);
                    return block;
                } });
            }
        }
        blocks.sort((a, b) => a.at - b.at || a.order - b.order);
        const clusters = [];
        for (let i = 0; i < blocks.length;) {
            const time = Math.max(0, blocks[i].at);
            const own = [];
            while (i < blocks.length && blocks[i].at - time < CLUSTER_MS) own.push(blocks[i].write(blocks[i++].at - time));
            clusters.push(element(ID.cluster, element(ID.time, number(time)), ...own));
        }
        const content = Buffer.concat(clusters);
        if (content.length > PART_BYTES - 2 * CHUNK) throw new Error('part too large');
        return content;
    }

    besideAt({ from, to }) {
        return this.others.get(from, async () => {
            const handle = await fsp.open(path.join(this.work, 'beside.mkv'), 'r');
            try {
                const bytes = Buffer.alloc(to - from);
                await handle.read(bytes, 0, bytes.length, from);
                return { bytes, blocks: blocksOf(bytes, 0, bytes.length) };
            } finally {
                await handle.close();
            }
        });
    }

    // ─── Reading it ──────────────────────────────────────────────────────

    /**
     * Writes the bytes from `start` to `end` into a response. What isn't made
     * yet is waited for.
     */
    async send(response, start, end) {
        let gone = false;
        const onClose = () => { gone = true; };
        response.on('close', onClose);
        response.on('error', onClose);
        this.readers++;
        this.usedAt = this.now();
        let left = end - start + 1;
        // Not more at once than the reader takes.
        const write = async (bytes) => {
            for (let at = 0; at < bytes.length && left > 0 && !gone; at += CHUNK) {
                const chunk = bytes.subarray(at, Math.min(bytes.length, at + CHUNK, at + left));
                left -= chunk.length;
                if (response.write(chunk)) continue;
                await new Promise((resolve) => {
                    const go = () => {
                        response.off('drain', go);
                        response.off('close', go);
                        resolve();
                    };
                    response.on('drain', go);
                    response.on('close', go);
                });
            }
        };
        try {
            const { head } = this.layout;
            await write(head.subarray(Math.min(start, head.length)));
            const from = Math.max(0, start - head.length);
            const first = Math.floor(from / PART_BYTES);
            // From the beginning, or a jump: anything else goes on where the last answer ended.
            if (start === 0 || (start >= head.length && from % PART_BYTES === 0)) this.playsFrom(start === 0 ? 0 : this.beginOf(first) + PART_SECONDS * 500);
            for (let part = first, at = from % PART_BYTES; part < this.count && left > 0 && !gone && !this.closed; part++, at = 0) {
                await this.sendPart(part, at, write, () => gone, part === first && start > 0);
            }
            if (left === 0) response.end();
            else response.destroy();
        } catch (error) {
            response.destroy();
            throw error;
        } finally {
            response.off('close', onClose);
            this.readers--;
            this.usedAt = this.now();
        }
    }

    playsFrom(place) { this.position = { from: place, since: this.now() }; }

    async sendPart(part, from, write, gone, jumped) {
        // The end is always empty: whoever only looks at the end of the file
        // (for its fingerprint) doesn't wait for the film.
        const rest = PART_BYTES - CHUNK;
        let extra = 0;
        if (from < rest && !this.isReady(part)) extra = await this.waitFor(part, from === 0 ? write : null, gone, jumped);
        if (gone() || this.closed) return;
        const content = from < rest ? await this.contentOf(part) : null;
        // The empty rest is shorter by what came while waiting, so the reader
        // is where the next part begins again.
        const empty = PART_BYTES - (content ? content.length : 0) - extra - 11;
        const pieces = content ? [content, Buffer.concat([Buffer.from([ID.empty]), sizeBytes(empty)])] : [];
        let skip = from;
        for (const bytes of pieces) {
            await write(bytes.subarray(Math.min(skip, bytes.length)));
            skip = Math.max(0, skip - bytes.length);
        }
        const nothing = Buffer.alloc(CHUNK);
        for (let to = (content ? empty : PART_BYTES - 2) - skip; to > 0 && !gone(); to -= CHUNK) await write(nothing.subarray(0, Math.min(CHUNK, to)));
        // One more empty element: a jump over the rest never leads beyond the end of the file.
        await write(Buffer.from([ID.empty, 0x80]).subarray(Math.max(0, from - (PART_BYTES - 2))));
    }

    // Until enough of it is there to go on for a while. Returns how many bytes
    // it sent meanwhile.
    async waitFor(part, write, gone, jumped) {
        const place = { at: this.beginOf(part), for: 0 };
        const isDry = () => this.position.from + this.now() - this.position.since >= place.at - DRY_MS;
        const isEnough = () => {
            const enough = Math.min(this.count - 1, isDry() ? part + HELD_PARTS - 1 : part);
            place.for = enough === this.count - 1 ? this.length : this.beginOf(enough + 1);
            return this.isReady(enough);
        };
        // The player leaves out any picture before the place it jumped to, but
        // begins to read up to ten seconds earlier, for the subtitles.
        const sign = beat(this.beginOf(jumped ? part + 2 : part), this.sounds);
        let sent = 0;
        this.waiting.add(place);
        try {
            while (!isEnough() && !gone() && !this.closed) {
                await new Promise((resolve) => setTimeout(resolve, this.beatMs));
                if (write === null || isEnough() || gone()) continue;
                await write(sign);
                sent += sign.length;
            }
        } finally {
            this.waiting.delete(place);
        }
        if (isDry()) this.playsFrom(place.at);
        return sent;
    }
}

module.exports = { GrowingFilm, element, number, decimal, elementsIn, blocksOf, readLayout, PART_SECONDS, PART_BYTES, HEAD_MS, HELD_PARTS, ID };

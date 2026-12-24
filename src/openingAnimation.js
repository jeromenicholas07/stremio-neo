// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation: particles rush in, gather into a twisting ribbon
// and unfold into Neo's logo. Each is a piece of that logo: it lands as a small
// tile, cools to black and closes up with the ones around it, in front of a light
// that shines through whatever is still open. The black logo with the light behind
// it then stays until Neo is ready.
//
// Runs in a worker of its own on a canvas handed over by index.html, because the
// page is busy reading and starting the app for the whole time this plays. The
// build puts this file into index.html as text, so it needs nothing else loaded.
//
// Messages in:  { canvas }           set up, draw nothing yet
//               { width, height }    the canvas size in pixels
//               { start: true }      begin
//               { at: seconds }      hold still at one moment, for looking at it
// Messages out: 'drawn' at the first picture, 'failed' if it can't be drawn.

// The moments of the animation, in seconds. index.html waits for CLOSED_AT + 0.35.
const RIBBON_AT = 0.52;
const FLAT_AT = 1.36;
const CLOSED_AT = 1.6; // the last tile is in, no light comes through anymore

// The logo as in assets/images/stremio_custom_logo.svg, in its units, around its
// middle: a square of 318 with corners of 51 on its point, and the play button as a
// triangle with corners of 11. There is no line around it, unlike in the icon.
const HALF_DIAGONAL = 204;
const SIDE = 318;
const TILES = 80; // along one side
const TILE = SIDE / TILES;
const LOGO_SHAPE = `
    float diamond(vec2 p) {
        vec2 q = abs(vec2(p.x + p.y, p.y - p.x) * 0.70710678) - 108.0;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 51.0;
    }
    float play(vec2 p) {
        vec2 a = vec2(-25.0, 70.0), b = vec2(64.0, 10.0), c = vec2(-25.0, -50.0);
        vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
        vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
        vec2 q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
        vec2 q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
        float s = sign(e0.x * e2.y - e0.y * e2.x);
        vec2 d = min(min(vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
        return -sqrt(d.x) * sign(d.y) - 11.0;
    }
    float inside(float d) { return clamp(0.5 - d * pixels, 0.0, 1.0); }
`;

// Everything fades out before the edges of the screen, into pure black: on an
// OLED those pixels are off. `at` runs from -1 to 1 both ways.
const VIGNETTE = `
    float vignette(vec2 at) {
        // Between an oval and the shape of the screen, so that neither shows
        float away = pow(pow(abs(at.x), 2.6) + pow(abs(at.y), 2.6), 1.0 / 2.6);
        return pow(1.0 - smoothstep(0.32, 0.985, away), 1.25);
    }
`;

const PARTICLE_VERTEX = `
    precision highp float;
    ${VIGNETTE}
    attribute vec4 target; // where it belongs in the logo, what it is, how big
    attribute vec4 seed;
    uniform float time;
    uniform float ghost;   // 0 is the particle, 1 to 12 its trail
    uniform vec2 view;     // half the canvas, in the logo's units
    uniform float pixels;  // per unit
    uniform sampler2D rays;
    uniform float strength;
    varying vec3 glowing;  // its own light
    varying float solid;   // how much it blocks what is behind it
    varying float tile;    // 0 a round particle, 1 a piece of the logo
    varying vec2 home;
    varying float across;  // its size, in the logo's units

    float ease(float from, float to, float t) {
        float x = clamp((t - from) / (to - from), 0.0, 1.0);
        return 1.0 - pow(1.0 - x, 3.0);
    }

    void main() {
        float t = max(time - ghost * 0.0055, 0.0);
        home = target.xy;
        vec2 place = home / ${HALF_DIAGONAL}.0;
        float dust = step(2.5, target.z); // 0 the logo, 2 its play button, 3 dust

        // Scattered through a tunnel around the middle, some close to the eye
        float angle = seed.x * 6.2831853;
        float reach = 0.35 + 3.6 * pow(seed.y, 0.7);
        vec3 far = vec3(cos(angle) * reach * 1.7, sin(angle) * reach, mix(1.8, -2.55, pow(seed.z, 1.6)));

        // The logo wound up into a ribbon; it unwinds from the right
        float unwound = smoothstep(0.0, 1.0, (t - ${RIBBON_AT} - 0.22 * (0.5 - 0.5 * place.x)) / (${FLAT_AT} - ${RIBBON_AT} - 0.22));
        float turn = (1.0 - unwound) * (2.5 - 2.3 * place.x);
        float wide = mix(1.95, 1.0, ease(0.1, ${FLAT_AT}, t));
        vec3 ribbon = vec3(place.x * wide, place.y * cos(turn), place.y * sin(turn) * 0.8);
        // Still loose while it gathers
        float loose = pow(1.0 - clamp(t / (${FLAT_AT} - 0.2), 0.0, 1.0), 2.0);
        ribbon += (seed.zxy - 0.5) * vec3(3.4, 2.1, 1.6) * loose;

        float arrived = 1.0 - pow(1.0 - clamp((t + 0.05 - 0.1 * seed.w) / (0.86 + 0.2 * seed.w), 0.0, 1.0), 2.3);
        vec3 p = mix(far, ribbon, arrived);
        // Dust hangs in the light and drifts away from it
        p = mix(p, vec3(far.xy * (0.5 + 0.1 * exp(-3.0 * t) + 0.012 * t), 0.6), dust);

        // When it locks into place: from the right as well, in patches, so that
        // the last openings are holes that light breaks through
        float patches = 0.5 + 0.25 * (sin(home.x * 0.047 + 1.3) * sin(home.y * 0.061 - 0.6) + sin((home.x + home.y) * 0.031 + 2.1));
        float locks = ${FLAT_AT} - 0.11 - 0.11 * place.x + 0.17 * mix(seed.w, patches, 0.66);

        tile = smoothstep(locks - 0.17, locks + 0.05, t) * (1.0 - dust);
        solid = smoothstep(locks - 0.42, locks - 0.1, t) * (1.0 - dust);
        // Not quite in line until then
        p.xy += (seed.xz - 0.5) * ${(TILE * 1.7 / HALF_DIAGONAL).toFixed(4)} * (1.0 - smoothstep(locks - 0.14, locks, t)) * (1.0 - dust);

        float near = 3.0 / max(3.0 + p.z, 0.3);
        gl_Position = vec4(p.xy * ${HALF_DIAGONAL}.0 * near / view, 0.0, 1.0);
        float blur = clamp((near - 1.7) * 0.5, 0.0, 1.0); // out of focus up close
        float settled = smoothstep(${RIBBON_AT}, ${FLAT_AT}, t);
        float size = target.w * near * mix(1.35, 1.0, settled) * (1.0 + blur * 2.2);
        // Tiles end a little larger than their place, which closes the seams
        size = mix(size, ${(TILE * Math.SQRT2).toFixed(4)} * near + 2.0 * smoothstep(locks - 0.04, locks + 0.05, t) / pixels, tile);
        gl_PointSize = clamp(size * pixels, 1.0, 180.0);
        across = gl_PointSize / pixels;

        // Dark red and dark purple, mixed, with more purple towards the top left
        float purple = smoothstep(0.4, 0.6, fract(seed.y * 37.0) + 0.3 * (place.y - place.x) * settled);
        vec3 tint = mix(vec3(0.66, 0.02, 0.075), vec3(0.3, 0.045, 0.62), purple) * (0.7 + 0.6 * seed.x);
        // Those of the play button turn white on the way
        if (target.z > 1.5 && dust < 0.5) tint = mix(tint, vec3(1.0), 0.88 * smoothstep(0.75, 1.2, t));

        float shown = smoothstep(0.0, 0.12, time) * (1.0 - blur * 0.72);
        // Light adds up where they crowd together
        shown *= 1.0 - 0.82 * smoothstep(0.22, 0.6, t) * (1.0 - smoothstep(0.86, 1.2, t));
        // It cools to black as it locks into place, a few of them later than the rest
        float ember = min(0.3 * pow(seed.z, 6.0), ${CLOSED_AT + 0.06} - locks);
        if (target.z < 1.5) shown *= 1.0 - smoothstep(locks - 0.24 + ember, locks - 0.03 + ember, t);
        // The white ones give way to the piece they show, which may end within them
        else if (dust < 0.5) shown *= 1.0 - smoothstep(0.6, 1.0, tile);
        shown *= vignette(gl_Position.xy);
        // The trail only shows on what moves; still, it would just add light
        if (ghost > 0.5) {
            shown *= 0.4 * (1.0 - ghost / 13.0) * (1.0 - settled);
            solid = 0.0;
            tile = 0.0;
        }
        glowing = tint * shown;
        if (dust > 0.5) {
            float lit = texture2D(rays, gl_Position.xy * 0.5 + 0.5).r;
            glowing = glowing * 0.3 * (1.0 - smoothstep(0.9, 1.5, t)) + vec3(1.0, 0.85, 0.95) * min(lit * lit * strength * 2.5, 0.6) * seed.w * seed.w * vignette(gl_Position.xy);
        }
    }
`;

const PARTICLE_FRAGMENT = `
    precision highp float;
    varying vec3 glowing;
    varying float solid;
    varying float tile;
    varying vec2 home;
    varying float across;
    uniform float pixels;
    ${LOGO_SHAPE}
    void main() {
        vec2 q = gl_PointCoord - 0.5;
        float dot = 1.0 - smoothstep(0.32, 0.5, length(q));
        float square = clamp((0.5 - abs(q.x) - abs(q.y)) * 0.70710678 * across * pixels + 0.5, 0.0, 1.0);
        // A tile shows its own piece of the logo
        vec2 at = home + vec2(q.x, -q.y) * across;
        float shape = mix(dot, square, tile) * mix(1.0, inside(diamond(at)), min(tile * 3.0, 1.0));
        vec3 color = mix(glowing, vec3(1.0), inside(play(at)) * min(tile * 1.7, 1.0));
        gl_FragColor = vec4(color, solid) * shape;
    }
`;

const SCREEN_VERTEX = `
    attribute vec2 corner;
    uniform vec2 view;
    uniform vec2 cover; // how far from the middle it is drawn, in the logo's units
    varying vec2 at;
    void main() {
        at = corner * cover;
        gl_Position = vec4(at / view, 0.0, 1.0);
    }
`;

// The light behind the logo, before anything is in front of it: strongest in the
// middle, and uneven all around, which is what makes its beams.
const LIGHT = `
    precision highp float;
    varying vec2 at;
    uniform float time;
    uniform float pixels;
    uniform vec2 view;
    uniform vec2 lamp; // where it is, in the logo's units
    ${LOGO_SHAPE}
    float random(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
        vec2 cell = floor(p), f = fract(p);
        f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(random(cell), random(cell + vec2(1.0, 0.0)), f.x), mix(random(cell + vec2(0.0, 1.0)), random(cell + 1.0), f.x), f.y);
    }
    float light(vec2 p) {
        vec2 from = p - lamp;
        float away = length(from);
        vec2 way = from / max(away, 1.0); // around a circle, so there is no seam
        float broad = noise(way * 2.2 + vec2(time * 0.16, 4.0));
        float middle = noise(way * 6.5 + vec2(9.0, -time * 0.24));
        float fine = noise(way * 17.0 + vec2(time * 0.3, 21.0));
        float beams = smoothstep(0.15, 0.85, broad * 0.36 + middle * 0.4 + fine * 0.24);
        float even = exp(-away * away / 9000.0);
        return exp(-away * away / 52000.0) * mix(0.16 + 1.05 * beams, 1.0, even);
    }
`;

const MASK_FRAGMENT = `
    ${LIGHT}
    uniform float closed;
    void main() {
        gl_FragColor = vec4(vec3(light(at) * (1.0 - closed * inside(diamond(at)))), 1.0);
    }
`;

// Smears the light away from the lamp, so that it streams past what is in front of
// it. Three times over, each with longer steps: as good as 512 steps at once.
const STREAM_FRAGMENT = `
    precision highp float;
    varying vec2 at;
    uniform sampler2D rays;
    uniform vec2 view;
    uniform vec2 lamp;
    uniform float stride;
    void main() {
        float sum = 0.0, weights = 0.0;
        for (int i = 0; i < 8; i++) {
            float back = float(i) * stride;
            float weight = exp(-back * 1.1);
            sum += weight * texture2D(rays, (lamp + (at - lamp) * exp(-back)) / view * 0.5 + 0.5).r;
            weights += weight;
        }
        gl_FragColor = vec4(vec3(sum / weights), 1.0);
    }
`;

const GLOW_FRAGMENT = `
    ${LIGHT}
    ${VIGNETTE}
    uniform sampler2D rays;
    uniform float strength;
    uniform float spill; // 0 behind the tiles, more is the light that spills over them
    void main() {
        float streams = texture2D(rays, at / view * 0.5 + 0.5).r;
        float close = exp(-max(diamond(at), 0.0) / 75.0);
        float bright = spill > 0.0 ? streams * spill : (light(at) * 1.35 + streams * 2.0) * strength * (0.3 + 1.2 * close);
        // White where it is strong; violet to the top left and red to the bottom
        // right where it thins out, like the particles
        float violet = smoothstep(-0.8, 0.8, dot(at / max(length(at), 1.0), vec2(-0.7, 0.7)));
        vec3 thin = mix(vec3(0.66, 0.022, 0.08), vec3(0.33, 0.04, 0.66), violet);
        vec3 color = 1.0 - exp(-mix(thin, vec3(1.0, 0.94, 0.98), smoothstep(0.2, 1.1, bright)) * bright * 2.1);
        color *= vignette(at / view);
        // A little grain, or the long soft falls would show steps. None on black.
        color += (random(at + time) - 0.5) / 255.0 * smoothstep(0.0, 2.0 / 255.0, color);
        gl_FragColor = vec4(color, 0.0);
    }
`;

const LOGO_FRAGMENT = `
    precision highp float;
    varying vec2 at;
    uniform float pixels;
    ${LOGO_SHAPE}
    void main() {
        float white = inside(play(at));
        gl_FragColor = vec4(vec3(white), max(inside(diamond(at)), white));
    }
`;

/** The logo cut into tiles, in rows along its sides: [x, y, kind, size] each, y up. */
function logoTiles() {
    const corners = [[-25, 70], [64, 10], [-25, -50]];
    const inPlay = (x, y) => {
        const sides = corners.map(([ax, ay], index) => {
            const [bx, by] = [corners[(index + 1) % 3][0] - ax, corners[(index + 1) % 3][1] - ay];
            const along = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by)));
            return { out: bx * (y - ay) - by * (x - ax) > 0, away: Math.hypot(x - ax - along * bx, y - ay - along * by) };
        });
        return sides.every(({ out }) => !out) || sides.some(({ away }) => away < 11 - TILE / 2);
    };
    const points = [];
    for (let row = 0; row < TILES; row++) {
        for (let column = 0; column < TILES; column++) {
            const u = (column + 0.5) * TILE - SIDE / 2;
            const v = (row + 0.5) * TILE - SIDE / 2;
            // Outside the round corners there is nothing to show
            if (Math.hypot(Math.max(Math.abs(u) - 108, 0), Math.max(Math.abs(v) - 108, 0)) > 51 + TILE * 0.71) continue;
            const x = (u - v) * Math.SQRT1_2;
            const y = (u + v) * Math.SQRT1_2;
            points.push([x, y, inPlay(x, y) ? 2 : 0, 3]);
        }
    }
    return points;
}

function createScene(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL');
    // Finer steps than a screen has, for the long soft falls of the light
    const fine = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
    const program = (vertex, fragment) => {
        const built = gl.createProgram();
        [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].forEach(([type, source]) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
            gl.attachShader(built, shader);
        });
        gl.linkProgram(built);
        if (!gl.getProgramParameter(built, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(built));
        const places = {};
        return {
            built,
            /** Sets the ones it has: a number, or a pair. */
            set: (values) => Object.entries(values).forEach(([name, value]) => {
                if (!(name in places)) places[name] = gl.getUniformLocation(built, name);
                if (Array.isArray(value)) gl.uniform2f(places[name], ...value);
                else gl.uniform1f(places[name], value);
            }),
        };
    };
    const buffer = (values) => {
        const made = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, made);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
        return made;
    };
    const feed = ({ built }, name, from, count) => {
        const place = gl.getAttribLocation(built, name);
        gl.bindBuffer(gl.ARRAY_BUFFER, from);
        gl.enableVertexAttribArray(place);
        gl.vertexAttribPointer(place, count, gl.FLOAT, false, 0, 0);
    };
    const picture = () => {
        const made = { texture: gl.createTexture(), frame: gl.createFramebuffer() };
        gl.bindTexture(gl.TEXTURE_2D, made.texture);
        [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]
            .forEach(([name, value]) => gl.texParameteri(gl.TEXTURE_2D, name, value));
        gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.texture, 0);
        return made;
    };

    const tiles = logoTiles();
    const DUST = 900;
    const points = [...tiles, ...Array.from({ length: DUST }, () => [0, 0, 3, 1.2 + Math.random() * 1.2])];
    const targets = buffer(points.flat());
    const seeds = buffer(points.flatMap(() => [Math.random(), Math.random(), Math.random(), Math.random()]));
    const corners = buffer([-1, -1, 1, -1, -1, 1, 1, 1]);
    const particles = program(PARTICLE_VERTEX, PARTICLE_FRAGMENT);
    const mask = program(SCREEN_VERTEX, MASK_FRAGMENT);
    const stream = program(SCREEN_VERTEX, STREAM_FRAGMENT);
    const glow = program(SCREEN_VERTEX, GLOW_FRAGMENT);
    const logo = program(SCREEN_VERTEX, LOGO_FRAGMENT);
    let [front, back] = [picture(), picture()];
    let small = null;
    const TRAIL = 12;
    const RAYS_HEIGHT = 540; // the light is soft: it needs no more than this
    const step = (from, to, value) => {
        const x = Math.max(0, Math.min(1, (value - from) / (to - from)));
        return x * x * (3 - 2 * x);
    };

    return (time, width, height) => {
        if (!small || canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
            const scale = Math.min(1, RAYS_HEIGHT / Math.min(width, height));
            small = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
            [front, back].forEach(({ texture }) => {
                gl.bindTexture(gl.TEXTURE_2D, texture);
                gl.texImage2D(gl.TEXTURE_2D, 0, fine ? gl.RGBA16F : gl.RGBA8, ...small, 0, gl.RGBA, fine ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
            });
        }
        // How big the logo is, against the shorter side
        const pixels = Math.min(width, height) * 0.4 / (2 * HALF_DIAGONAL);
        const view = [width / 2 / pixels, height / 2 / pixels];
        const closed = time >= CLOSED_AT + 0.05;

        // The light rises behind the ribbon, is strongest as the last gaps close,
        // then rests, breathing slowly. The lamp moves across, so its beams swing.
        const surge = Math.exp(-(((time - CLOSED_AT + 0.04) / 0.16) ** 2));
        const calm = step(CLOSED_AT, CLOSED_AT + 0.5, time);
        const breath = 0.09 * calm * Math.sin((time - CLOSED_AT) * 1.9);
        const strength = step(0.82, CLOSED_AT - 0.12, time) * (0.92 + 0.45 * surge + breath);
        const swing = (time - CLOSED_AT) * 0.55;
        const lamp = [46 * Math.sin(swing + 0.5) - 60 * (1 - step(0.7, CLOSED_AT, time)), 26 * Math.cos(swing * 0.8)];
        const scene = { view, time, lamp, strength };

        const into = (target, [w, h], scale) => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target && target.frame);
            gl.viewport(0, 0, w, h);
            scene.pixels = pixels * scale;
        };
        const fill = (what, more = {}, cover = view) => {
            gl.useProgram(what.built);
            feed(what, 'corner', corners, 2);
            what.set({ ...scene, cover, ...more });
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };
        const drawParticles = (first, count, trail = 0) => {
            gl.useProgram(particles.built);
            feed(particles, 'target', targets, 4);
            feed(particles, 'seed', seeds, 4);
            for (let ghost = trail; ghost >= 0; ghost--) {
                particles.set({ ...scene, ghost });
                gl.drawArrays(gl.POINTS, first, count);
            }
        };

        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        if (strength > 0) {
            // What the light looks like from the front, tiles in its way and all
            gl.disable(gl.BLEND);
            into(front, small, small[1] / height);
            fill(mask, { closed: closed ? 1 : 0 });
            if (!closed) {
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
                gl.bindTexture(gl.TEXTURE_2D, null);
                drawParticles(0, tiles.length);
                gl.disable(gl.BLEND);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            }
            [1.7 / 512, 1.7 / 64, 1.7 / 8].forEach((stride) => {
                into(back, small, small[1] / height);
                gl.bindTexture(gl.TEXTURE_2D, front.texture);
                fill(stream, { stride });
                [front, back] = [back, front];
            });
        }

        into(null, [width, height], 1);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.bindTexture(gl.TEXTURE_2D, front.texture);
        if (strength > 0) fill(glow, { spill: 0 });
        if (!closed) {
            drawParticles(0, points.length, time < FLAT_AT ? TRAIL : 0);
            // Light coming through the gaps spills over the tiles around them
            const spill = 0.75 * strength * (1 - step(CLOSED_AT - 0.22, CLOSED_AT + 0.04, time));
            if (spill > 0) fill(glow, { spill });
        } else {
            // By now the tiles look exactly like this
            fill(logo, {}, [HALF_DIAGONAL + 8, HALF_DIAGONAL + 8]);
            drawParticles(tiles.length, DUST);
        }
    };
}

let draw = null;
let size = null;
let begun = false;
let began = null;
let held = null;
let last = null;
let slow = 0;

// A graphics card that can't keep up gets fewer pixels to fill.
const SLOW_MS = 28;
const SLOW_FRAMES = 5;
const LESS = 0.6;

function frame(now) {
    // Behind the app's own logo the page has no size yet
    if (size.width > 0 && size.height > 0) {
        if (began === null) {
            began = now;
            self.postMessage('drawn');
        }
        if (last !== null && now - last > SLOW_MS) slow++;
        last = now;
        const detail = slow >= SLOW_FRAMES ? LESS : 1;
        draw(held !== null ? held : (now - began) / 1000, Math.round(size.width * detail), Math.round(size.height * detail));
    }
    self.requestAnimationFrame(frame);
}

self.onmessage = ({ data }) => {
    try {
        if (data.width !== undefined) size = { width: data.width, height: data.height };
        if (data.at !== undefined) held = data.at;
        if (data.canvas) {
            draw = createScene(data.canvas);
            // Everything is made ready the first time it is drawn, which would show
            // as a stutter. Do it now, tiny, and end on the black of the beginning.
            [CLOSED_AT + 0.4, FLAT_AT - 0.1, 0].forEach((time) => draw(time, 64, 36));
        }
        if (data.start && !begun) {
            begun = true;
            self.requestAnimationFrame(frame);
        }
    } catch (error) {
        console.error('[openingAnimation]', error);
        self.postMessage('failed');
    }
};

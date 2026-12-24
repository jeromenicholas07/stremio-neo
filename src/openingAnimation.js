// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation: particles rush in, gather into a twisting ribbon
// and unfold into Neo's logo, black with light breaking out from behind it, which
// stays until Neo is ready.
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

// The moments of the animation, in seconds. index.html waits for LOGO_AT + 0.45.
const RIBBON_AT = 0.52;
const FLAT_AT = 1.42;
const LOGO_AT = 1.6;

// The logo as in assets/images/stremio_custom_logo.svg, in its units, around its
// middle: a square of 300 with corners of 42 on its point, half of its line of 18
// outside that, and the play button as a triangle with corners of 11. The line
// isn't drawn here: the light behind the logo shows its edge.
const HALF_DIAGONAL = 204;
const LOGO_SHAPE = `
    float diamond(vec2 p) {
        vec2 q = abs(vec2(p.x + p.y, p.y - p.x) * 0.70710678) - 108.0;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 42.0;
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
    ${VIGNETTE}
    attribute vec4 target; // where it belongs in the logo, what it is, how big
    attribute vec4 seed;
    uniform float time;
    uniform float ghost;   // 0 is the particle, 1 to 12 its trail
    uniform vec2 view;     // half the canvas, in the logo's units
    uniform float pixels;  // per unit
    varying vec4 color;

    float ease(float from, float to, float t) {
        float x = clamp((t - from) / (to - from), 0.0, 1.0);
        return 1.0 - pow(1.0 - x, 3.0);
    }

    void main() {
        float t = max(time - ghost * 0.0055, 0.0);
        vec2 home = target.xy / ${HALF_DIAGONAL}.0;
        float kind = target.z; // 0 the diamond, 2 the play button, 3 dust

        // Scattered through a tunnel around the middle, some close to the eye
        float angle = seed.x * 6.2831853;
        float reach = 0.35 + 3.6 * pow(seed.y, 0.7);
        vec3 far = vec3(cos(angle) * reach * 1.7, sin(angle) * reach, mix(1.8, -2.55, pow(seed.z, 1.6)));

        // The logo wound up into a ribbon; it unwinds from the right
        float unwound = smoothstep(0.0, 1.0, (t - ${RIBBON_AT} - 0.22 * (0.5 - 0.5 * home.x)) / (${FLAT_AT} - ${RIBBON_AT} - 0.22));
        float turn = (1.0 - unwound) * (2.5 - 2.3 * home.x);
        float wide = mix(1.95, 1.0, ease(0.1, ${FLAT_AT}, t));
        vec3 ribbon = vec3(home.x * wide, home.y * cos(turn), home.y * sin(turn) * 0.8);
        // Still loose while it gathers
        float loose = pow(1.0 - clamp(t / (${FLAT_AT} - 0.2), 0.0, 1.0), 2.0);
        ribbon += (seed.zxy - 0.5) * vec3(3.4, 2.1, 1.6) * loose;

        float arrived = 1.0 - pow(1.0 - clamp((t + 0.05 - 0.1 * seed.w) / (0.86 + 0.2 * seed.w), 0.0, 1.0), 2.3);
        vec3 p = mix(far, ribbon, arrived);
        float dust = step(2.5, kind);
        p = mix(p, vec3(far.xy * (0.55 + 0.1 * exp(-3.0 * t)), 0.6), dust);

        float near = 3.0 / max(3.0 + p.z, 0.3);
        gl_Position = vec4(p.xy * ${HALF_DIAGONAL}.0 * near / view, 0.0, 1.0);
        float blur = clamp((near - 1.7) * 0.5, 0.0, 1.0); // out of focus up close
        float settled = smoothstep(${RIBBON_AT}, ${FLAT_AT}, t);
        float size = target.w * near * mix(1.35, 1.0, settled) * (1.0 + blur * 2.2);
        gl_PointSize = clamp(size * pixels, 1.0, 180.0);

        // Dark red and dark purple, mixed, with more purple towards the top left.
        // Only the play button is white.
        float purple = smoothstep(0.4, 0.6, fract(seed.y * 37.0) + 0.3 * (home.y - home.x) * settled);
        vec3 tint = mix(vec3(0.66, 0.02, 0.075), vec3(0.3, 0.045, 0.62), purple) * (0.7 + 0.6 * seed.x);
        color.rgb = kind > 1.5 && kind < 2.5 ? mix(tint, vec3(1.0), 0.88 * smoothstep(0.75, 1.2, t)) : tint;

        float shown = smoothstep(0.0, 0.12, time) * (1.0 - blur * 0.72);
        shown *= mix(1.0, 0.3, dust);
        // Light adds up where they crowd together
        shown *= 1.0 - 0.82 * smoothstep(0.22, 0.6, t) * (1.0 - smoothstep(0.86, 1.26, t));
        // The trail only shows on what moves; still, it would just add light
        shown *= vignette(gl_Position.xy);
        color.a = ghost > 0.5 ? shown * 0.4 * (1.0 - ghost / 13.0) * (1.0 - settled) : shown;
    }
`;

const PARTICLE_FRAGMENT = `
    precision mediump float;
    varying vec4 color;
    void main() {
        float edge = 1.0 - smoothstep(0.32, 0.5, length(gl_PointCoord - 0.5));
        gl_FragColor = vec4(color.rgb * color.a * edge, 0.0);
    }
`;

const LOGO_VERTEX = `
    attribute vec2 corner;
    uniform vec2 view;
    uniform vec2 cover; // how far from the middle it is drawn, in the logo's units
    varying vec2 at;
    void main() {
        at = corner * cover;
        gl_Position = vec4(at / view, 0.0, 1.0);
    }
`;

const LOGO_FRAGMENT = `
    precision highp float;
    varying vec2 at;
    uniform float time;
    uniform float pixels;
    uniform float layer; // 0 the glow, under the particles; 1 the logo, over them
    uniform vec2 view;
    ${VIGNETTE}
    ${LOGO_SHAPE}
    float inside(float d) { return clamp(0.5 - d * pixels, 0.0, 1.0); }
    float random(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
        vec2 cell = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(random(cell), random(cell + vec2(1.0, 0.0)), f.x), mix(random(cell + vec2(0.0, 1.0)), random(cell + 1.0), f.x), f.y);
    }
    // How bright the light is in one direction: broad beams with fine ones in them,
    // drifting slowly. Taken around a circle, so there is no seam.
    float beams(vec2 way, float t) {
        float broad = noise(way * 3.1 + vec2(t * 0.22, 4.0));
        float middle = noise(way * 9.0 + vec2(9.0, -t * 0.3));
        float fine = noise(way * 27.0 + vec2(t * 0.45, 17.0));
        return smoothstep(0.3, 0.86, broad * 0.5 + middle * 0.33 + fine * 0.17);
    }
    void main() {
        float d = diamond(at) - 9.0;
        if (layer < 0.5) {
            float away = max(d, 0.0);
            float behind = smoothstep(-1.0, 1.0, d); // the logo is in front of it
            vec2 way = at / max(length(at), 1.0);
            float beam = beams(way, time);
            // It breaks out as the logo closes, flares, then calms down
            float broken = smoothstep(${FLAT_AT} - 0.16, ${LOGO_AT}, time);
            float since = (time - ${LOGO_AT} - 0.02) / 0.17;
            float flare = exp(-since * since);
            float reach = (45.0 + 330.0 * beam) * (0.35 + 0.65 * broken + 0.5 * flare);
            float rays = beam * exp(-away / reach) * (0.42 + 0.5 * flare);
            float edge = 0.95 * exp(-away / 3.6) + 0.42 * exp(-away / 15.0) + 0.14 * exp(-away / 70.0);
            float breath = 1.0 - 0.14 * (0.5 - 0.5 * cos(max(time - ${LOGO_AT} - 0.3, 0.0) * 2.4));
            // White at the logo, cooling to violet and red further out
            vec3 cool = mix(vec3(0.62, 0.45, 1.0), vec3(1.0, 0.36, 0.44), noise(way * 2.0 + 31.0));
            vec3 light = vec3(1.0) * edge + mix(vec3(1.0), cool, smoothstep(0.0, 230.0, away)) * rays;
            light *= behind * broken * breath * vignette(at / view);
            // A little grain, or the long soft falls would show steps. None on black.
            light += (random(at + time) - 0.5) / 255.0 * smoothstep(0.0, 2.0 / 255.0, light);
            gl_FragColor = vec4(light, 0.0);
        } else {
            float shown = smoothstep(${FLAT_AT} - 0.02, ${LOGO_AT} + 0.1, time);
            float white = inside(play(at));
            gl_FragColor = vec4(vec3(white), max(inside(d), white)) * shown;
        }
    }
`;

/** Spreads points evenly over the logo: [x, y, kind, size] each, y up. */
function logoPoints(random) {
    const clampTo = (value) => Math.max(0, Math.min(1, value));
    const diamond = (x, y) => {
        const qx = Math.abs((x + y) * Math.SQRT1_2) - 108;
        const qy = Math.abs((y - x) * Math.SQRT1_2) - 108;
        return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 42;
    };
    const corners = [[-25, 70], [64, 10], [-25, -50]];
    const play = (x, y) => {
        let distance = Infinity;
        let within = true;
        corners.forEach(([ax, ay], index) => {
            const [bx, by] = corners[(index + 1) % 3];
            const along = clampTo(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2));
            distance = Math.min(distance, Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay)));
            if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) > 0) within = false;
        });
        return (within ? -distance : distance) - 11;
    };
    const points = [];
    const fill = (step, size, kind, belongs) => {
        for (let y = -HALF_DIAGONAL; y <= HALF_DIAGONAL; y += step) {
            for (let x = -HALF_DIAGONAL; x <= HALF_DIAGONAL; x += step) {
                if (belongs(x, y)) points.push([x + (random() - 0.5) * 0.8, y + (random() - 0.5) * 0.8, kind, size]);
            }
        }
    };
    fill(3.5, 3, 0, (x, y) => diamond(x, y) < 8 && play(x, y) > 3);
    fill(3.1, 3, 2, (x, y) => play(x, y) < -1);
    for (let i = 0; i < 900; i++) points.push([0, 0, 3, 1.5 + random() * 1.2]);
    return points;
}

function createScene(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL');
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
        return { built, at: (name) => gl.getUniformLocation(built, name) };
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

    const points = logoPoints(Math.random);
    const targets = buffer(points.flat());
    const seeds = buffer(points.flatMap(() => [Math.random(), Math.random(), Math.random(), Math.random()]));
    const corners = buffer([-1, -1, 1, -1, -1, 1, 1, 1]);
    const particles = program(PARTICLE_VERTEX, PARTICLE_FRAGMENT);
    const logo = program(LOGO_VERTEX, LOGO_FRAGMENT);
    const TRAIL = 12;

    return (time, width, height) => {
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        // How big the logo is, against the shorter side
        const pixels = Math.min(width, height) * 0.4 / (2 * HALF_DIAGONAL);
        const view = [width / 2 / pixels, height / 2 / pixels];
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);

        const drawLogo = (layer) => {
            gl.useProgram(logo.built);
            feed(logo, 'corner', corners, 2);
            gl.uniform2f(logo.at('view'), view[0], view[1]);
            gl.uniform1f(logo.at('time'), time);
            gl.uniform1f(logo.at('pixels'), pixels);
            gl.uniform1f(logo.at('layer'), layer);
            // The light fills the screen, the logo is just the logo
            gl.uniform2f(logo.at('cover'), ...(layer === 0 ? view : [HALF_DIAGONAL + 8, HALF_DIAGONAL + 8]));
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };

        gl.blendFunc(gl.ONE, gl.ONE);
        if (time > FLAT_AT - 0.16) drawLogo(0);
        gl.useProgram(particles.built);
        feed(particles, 'target', targets, 4);
        feed(particles, 'seed', seeds, 4);
        gl.uniform2f(particles.at('view'), view[0], view[1]);
        gl.uniform1f(particles.at('time'), time);
        gl.uniform1f(particles.at('pixels'), pixels);
        for (let ghost = time < FLAT_AT ? TRAIL : 0; ghost >= 0; ghost--) {
            gl.uniform1f(particles.at('ghost'), ghost);
            gl.drawArrays(gl.POINTS, 0, points.length);
        }
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        if (time > FLAT_AT - 0.02) drawLogo(1);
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
        if (data.canvas) draw = createScene(data.canvas);
        if (data.start && !begun) {
            begun = true;
            self.requestAnimationFrame(frame);
        }
    } catch (error) {
        console.error('[openingAnimation]', error);
        self.postMessage('failed');
    }
};

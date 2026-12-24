// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation: particles rush in, gather into a twisting ribbon
// and unfold into Neo's logo, which then glows until Neo is ready.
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

// The moments of the animation, in seconds. index.html waits for LOGO_AT + 0.25.
const RIBBON_AT = 0.52;
const FLAT_AT = 1.42;
const LOGO_AT = 1.6;

// The logo as in assets/images/stremio_custom_logo.svg, in its units, around its
// middle: a square of 300 with corners of 42 on its point, a line of 18, and the
// play button as a triangle with corners of 11.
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

const PARTICLE_VERTEX = `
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
        float kind = target.z; // 0 inside, 1 outline, 2 play button, 3 dust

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
        float size = target.w * near * mix(1.5, 1.0, settled) * (1.0 + blur * 2.2);
        gl_PointSize = clamp(size * pixels, 1.0, 180.0);

        // Neo's red, brighter at the top; the outline and play button turn white
        vec3 red = mix(vec3(0.55, 0.0, 0.1), vec3(1.0, 0.15, 0.14), clamp(home.y * 0.55 + 0.5 + (seed.y - 0.5) * 0.5, 0.0, 1.0));
        red = mix(red, vec3(1.0, 0.35, 0.2), step(0.93, seed.x) * 0.7);
        float white = kind > 1.5 ? 0.9 : smoothstep(${FLAT_AT} - 0.35, ${LOGO_AT}, t);
        color.rgb = kind > 0.5 && kind < 2.5 ? mix(red, vec3(1.0), white) : red;

        float shown = smoothstep(0.0, 0.12, time) * (1.0 - blur * 0.72);
        shown *= mix(1.0, 0.3, dust);
        // Light adds up where they crowd together
        shown *= 1.0 - 0.66 * smoothstep(0.28, 0.62, t) * (1.0 - smoothstep(0.9, 1.24, t));
        // The trail only shows on what moves; still, it would just add light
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
    varying vec2 at;
    void main() {
        at = corner * view;
        gl_Position = vec4(corner, 0.0, 1.0);
    }
`;

const LOGO_FRAGMENT = `
    precision highp float;
    varying vec2 at;
    uniform float time;
    uniform float pixels;
    uniform float layer; // 0 the glow, under the particles; 1 the logo, over them
    ${LOGO_SHAPE}
    float inside(float d) { return clamp(0.5 - d * pixels, 0.0, 1.0); }
    void main() {
        float d = diamond(at);
        if (layer < 0.5) {
            float grown = smoothstep(${FLAT_AT} - 0.22, ${LOGO_AT}, time);
            float breath = 1.0 - 0.32 * smoothstep(0.0, 1.0, 0.5 - 0.5 * cos(max(time - ${LOGO_AT} - 0.2, 0.0) * 2.6));
            float light = 0.6 * exp(-max(d, 0.0) / 26.0) + 0.2 * exp(-max(d, 0.0) / 95.0);
            gl_FragColor = vec4(vec3(0.9, 0.035, 0.08) * light * grown * breath, 0.0);
        } else {
            float shown = smoothstep(${FLAT_AT} - 0.02, ${LOGO_AT} + 0.12, time);
            float line = inside(abs(d) - 9.0);
            float white = max(line, inside(play(at)));
            gl_FragColor = vec4(vec3(white), max(inside(d - 9.0), white)) * shown;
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
    fill(4.6, 4.4, 0, (x, y) => diamond(x, y) < -10 && play(x, y) > 4);
    fill(4.2, 4.6, 1, (x, y) => Math.abs(diamond(x, y)) < 8);
    fill(4.2, 4.4, 2, (x, y) => play(x, y) < -1);
    for (let i = 0; i < 700; i++) points.push([0, 0, 3, 2.2 + random() * 1.6]);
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
        gl.clearColor(0.016, 0.012, 0.014, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);

        const drawLogo = (layer) => {
            gl.useProgram(logo.built);
            feed(logo, 'corner', corners, 2);
            gl.uniform2f(logo.at('view'), view[0], view[1]);
            gl.uniform1f(logo.at('time'), time);
            gl.uniform1f(logo.at('pixels'), pixels);
            gl.uniform1f(logo.at('layer'), layer);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };

        gl.blendFunc(gl.ONE, gl.ONE);
        drawLogo(0);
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
        drawLogo(1);
    };
}

let draw = null;
let size = null;
let begun = false;
let began = null;
let held = null;

function frame(now) {
    // Behind the app's own logo the page has no size yet
    if (size.width > 0 && size.height > 0) {
        if (began === null) {
            began = now;
            self.postMessage('drawn');
        }
        draw(held !== null ? held : (now - began) / 1000, size.width, size.height);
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

// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation. Two streams of fine grains, one dark purple and one
// dark red, sweep in from the sides like silk, curl around each other and settle as
// Neo's logo, where the grains melt together into one smooth, shining surface. The
// play button lights up where the streams met. From there outwards the shine draws
// back and leaves the logo black, and as it slips over the edge it becomes a mild
// glow: the same silk, now behind the logo. That stays until Neo is ready.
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

// The moments of the animation, in seconds. index.html waits for CALM_AT.
const FIRST_AT = 0.58; // the streams meet: the first grains are in place, in the middle
const LAST_AT = 1.1; // and the last ones, at the tips
const DARKEN_AT = 1.06; // the shine starts to draw back from the play button
const GLOW_AT = 1.32; // some of it shows behind the logo
const BLACK_AT = 1.62; // all of it has left the logo
const CALM_AT = 2.2; // the glow has spread out

const HALF_DIAGONAL = 204; // of the logo, in the units of its file
const GRAINS = 22000;
const ROOM = 98891 / GRAINS; // the logo's area, shared out among them
const RAYS_HEIGHT = 540; // the glow is soft: it needs no more pixels than this

const START = `#version 300 es
    precision highp float;
    uniform float time;
    uniform vec2 view;    // half the canvas, in the logo's units
    uniform float pixels; // per unit
`;

// The logo as in assets/images/stremio_custom_logo.svg, in its units, around its
// middle: a square of 318 with corners of 51 on its point, and the play button as a
// triangle with corners of 11. There is no line around it, unlike in the icon.
const SHAPE = `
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

// What the grains, the surface they become and the glow have in common, so that
// each can turn into the next. Places are in half diagonals of the logo here.
const SILK = `
    const vec2 ALONG = vec2(0.2588, -0.9659); // from the purple side to the red one
    const vec3 PURPLE = vec3(0.40, 0.07, 0.86);
    const vec3 RED = vec3(0.86, 0.03, 0.13);
    vec2 turned(vec2 p, float angle) {
        float s = sin(angle), c = cos(angle);
        return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    }
    // Below 0 is purple, above it red. They meet in a curve, like yin and yang.
    float sway(vec2 h) { return dot(h, ALONG) + 0.3 * sin(3.0 * dot(h, vec2(-ALONG.y, ALONG.x))); }
    // When the grain that belongs here is in place, and when it has melted
    float landing(vec2 h) { return ${FIRST_AT} + ${(LAST_AT - FIRST_AT).toFixed(3)} * pow(mix(abs(dot(h, ALONG)), length(h), 0.6), 0.9); }
    float melting(vec2 h) { float lands = landing(h); return smoothstep(lands + 0.02, lands + 0.3, time); }
    // 1 where the logo still shines, 0 where it is black. It turns black from the
    // play button to the edge, and its shape changes from the one to the other.
    float shining(vec2 h, float late) {
        float a = max(play(h * ${HALF_DIAGONAL}.0), 0.0), b = max(-diamond(h * ${HALF_DIAGONAL}.0), 0.0);
        float x = clamp((time - ${DARKEN_AT}) / ${(BLACK_AT - DARKEN_AT).toFixed(3)}, 0.0, 1.0);
        float front = 1.4 * mix(x, x * x * (3.0 - 2.0 * x), 0.6);
        return smoothstep(front - 0.4, front, a / max(a + b, 0.001) + late);
    }
    // The silk itself, with folds that wander. "least" is how bright it is between them.
    vec3 silk(vec2 h, float t, float least) {
        float a = dot(h, ALONG), c = dot(h, vec2(-ALONG.y, ALONG.x));
        vec3 tint = mix(PURPLE, RED, smoothstep(-0.5, 0.5, sway(h)));
        vec2 q = vec2(a + 0.16 * sin(c * 4.0 - t * 1.6), c + 0.2 * sin(a * 3.4 + t * 1.9));
        float fold = 0.5 + 0.5 * sin(q.y * 8.0 + 2.2 * sin(q.x * 2.1 - t * 1.3) - t * 1.4);
        return tint * mix(least, 1.21, pow(fold, 3.0)) + vec3(1.0, 0.5, 0.72) * 0.22 * pow(fold, 9.0);
    }
`;

// Each grain is a short streak: from where it was a moment ago to where it is now.
const GRAIN_VERTEX = `${START}${SHAPE}${SILK}
    layout(location = 0) in vec2 home; // where it belongs in the logo
    layout(location = 1) in vec4 seed;
    out vec3 glowing;
    out vec2 from;           // the middle of the streak
    flat out float streak;   // its length
    flat out float softness; // its width, more or less
    flat out float melts;

    // Where it is at a moment, in the logo's units, and how close to the eye
    vec3 place(float t, out float toGo, out float facing) {
        // The two streams are the same one, mirrored through the middle
        float side = sway(home) + 0.1 * (seed.w - 0.5) < 0.0 ? -1.0 : 1.0;
        vec2 h = home * side;
        float along = dot(h, ALONG), across = dot(h, vec2(-ALONG.y, ALONG.x));
        toGo = 3.9 * pow(max(landing(home) - t, 0.0), 1.55) * (0.9 + 0.2 * seed.x);
        float far = smoothstep(0.0, 2.0, toGo);

        // A stream comes in from the side and curls around the middle
        float curl = exp(-toGo / 1.15);
        vec2 outward = turned(ALONG, 1.62 * (1.0 - curl));
        float apart = along + toGo;
        vec2 onward = normalize(outward + apart * 1.41 * curl * vec2(-outward.y, outward.x));
        onward = normalize(mix(outward, onward, smoothstep(0.0, 0.8, toGo)));
        // It is a ribbon: slender, twisted, and opening up as it lands
        float twist = 1.9 * toGo / (1.0 + 0.25 * toGo) + 0.5 * far * sin(across * 4.0 + toGo * 1.5);
        float width = mix(1.0, 0.5, smoothstep(0.0, 0.9, toGo)) * (1.0 - 0.45 * far);
        vec3 p = vec3(outward * apart, 0.12 * toGo * exp(-0.35 * toGo));
        p += across * width * vec3(vec2(-onward.y, onward.x) * cos(twist), sin(twist));
        // It ripples, and a few grains stray from it
        p += 0.13 * far * vec3(sin(p.y * 2.1 + t * 2.0 + 1.0), sin(p.x * 1.7 - t * 1.6), sin(p.x * 1.3 + p.y * 1.9 + t));
        p += (seed.zwx - 0.5) * vec3(2.4, 1.7, 1.7) * (0.03 + pow(seed.y, 12.0)) * far;

        p *= side;
        p.yz = turned(p.yz, 0.42 * smoothstep(0.0, 2.4, toGo));
        p.x *= 1.0 + 0.12 * far;
        facing = abs(cos(twist));
        float near = 3.0 / max(3.0 + p.z, 0.4);
        return vec3(p.xy * near * ${HALF_DIAGONAL}.0, near);
    }

    void main() {
        float toGo, facing, unused, unused2;
        vec3 now = place(time, toGo, facing);
        vec3 before = place(max(time - 0.018, 0.0), unused, unused2);
        melts = melting(home);

        vec2 path = now.xy - before.xy;
        streak = length(path);
        vec2 way = streak > 0.001 ? path / streak : vec2(1.0, 0.0);
        // Out of focus close to the eye, and wider and wider as it melts
        softness = max(mix(0.62, 1.35, melts) * now.z * (1.0 + 2.2 * max(now.z - 1.25, 0.0)), 0.55 / pixels);
        float reach = softness * 2.4;
        vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
        from = corner * vec2(streak * 0.5 + reach, reach);
        vec2 at = (now.xy + before.xy) * 0.5 + way * from.x + vec2(-way.y, way.x) * from.y;
        gl_Position = vec4(at / view, 0.0, 1.0);

        float flying = smoothstep(0.0, 1.0, toGo);
        glowing = silk(home, time, 0.26) * mix(1.0, 0.35 + 0.9 * pow(facing, 3.0), flying) * (0.75 + 0.5 * seed.z);
        // Now and then one catches the light
        float glint = step(0.965, seed.w) * pow(0.5 + 0.5 * sin(time * 11.0 + seed.y * 60.0), 6.0);
        glowing += (glowing * 2.0 + vec3(0.5, 0.25, 0.4)) * glint * smoothstep(0.05, 0.6, toGo);
        // Its light is spread over its size, so that together they are as bright as
        // the surface, which takes over as they melt
        glowing *= ${ROOM.toFixed(4)} / (6.2832 * softness * softness + 2.5066 * streak * softness);
        glowing *= (1.0 + 0.6 * flying) * (1.0 - 0.85 * melts) * shining(home, 0.12 * (seed.w - 0.5));
        // The streams fade out towards their ends
        glowing *= (1.0 - smoothstep(1.1, 4.0, toGo)) * smoothstep(0.0, 0.12, time);
    }
`;

const GRAIN_FRAGMENT = `${START}${SHAPE}
    in vec3 glowing;
    in vec2 from;
    flat in float streak;
    flat in float softness;
    flat in float melts;
    out vec4 color;
    void main() {
        vec2 d = vec2(max(abs(from.x) - streak * 0.5, 0.0), from.y) / softness;
        // Cut to the logo's edge once it is part of it
        float cut = mix(1.0, inside(diamond(gl_FragCoord.xy / pixels - view)), smoothstep(0.0, 0.3, melts));
        color = vec4(glowing * max(exp(-0.5 * dot(d, d)) - 0.056, 0.0) * cut, 0.0);
    }
`;

const SCREEN_VERTEX = `${START}
    out vec2 at; // in the logo's units
    void main() {
        vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
        at = corner * view;
        gl_Position = vec4(corner, 0.0, 1.0);
    }
`;

const SHRINK_FRAGMENT = `${START}
    in vec2 at;
    uniform sampler2D image;
    out vec4 color;
    void main() {
        vec2 uv = at / view * 0.5 + 0.5, one = 1.0 / vec2(textureSize(image, 0));
        color = 0.25 * (texture(image, uv + one) + texture(image, uv - one) + texture(image, uv + vec2(one.x, -one.y)) + texture(image, uv + vec2(-one.x, one.y)));
    }
`;

// The silk behind the logo, which is where the glow comes from
const BEHIND = `
    uniform float flow; // the time, but slowing down
    vec3 behind(vec2 p) { return silk(p / ${HALF_DIAGONAL}.0 * 0.9, flow, 0.5) * exp(-dot(p, p) / 70000.0); }
`;

const MASK_FRAGMENT = `${START}${SHAPE}${SILK}${BEHIND}
    in vec2 at;
    out vec4 color;
    void main() { color = vec4(behind(at) * (1.0 - inside(diamond(at))), 1.0); }
`;

// Smears the light away from the lamp, so that it streams out from behind the logo.
// Three times over, each with longer steps: as good as 512 steps at once.
const STREAM_FRAGMENT = `${START}
    in vec2 at;
    uniform sampler2D image;
    uniform vec2 lamp;
    uniform float stride;
    out vec4 color;
    void main() {
        vec3 sum = vec3(0.0);
        float weights = 0.0;
        for (int i = 0; i < 8; i++) {
            float back = float(i) * stride;
            float weight = exp(-back * 1.1);
            sum += weight * textureLod(image, (lamp + (at - lamp) * exp(-back)) / view * 0.5 + 0.5, 0.0).rgb;
            weights += weight;
        }
        color = vec4(sum / weights, 1.0);
    }
`;

const PICTURE_FRAGMENT = `${START}${SHAPE}${SILK}${BEHIND}
    in vec2 at;
    uniform sampler2D grains;
    uniform sampler2D haze;  // the grains again, small and in ever softer sizes
    uniform sampler2D rays;
    uniform float building;  // 1 while there is anything but the glow to draw
    uniform float glow;      // how strong it is
    uniform float reach;     // and how far it goes
    out vec4 color;

    // Everything fades out before the edges of the screen, into pure black: on an
    // OLED those pixels are off
    float vignette(vec2 p) {
        // Between an oval and the shape of the screen, so that neither shows
        float away = pow(pow(abs(p.x), 2.6) + pow(abs(p.y), 2.6), 1.0 / 2.6);
        return pow(1.0 - smoothstep(0.32, 0.985, away), 1.25);
    }
    // Reads between the pixels of a small picture without its squares showing
    vec3 softly(vec2 uv, float level) {
        vec2 size = vec2(textureSize(haze, int(level)));
        vec2 p = uv * size - 0.5, f = fract(p);
        p -= f;
        vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
        vec2 g0 = w0 + w1, g1 = 1.0 - g0;
        vec2 h0 = (p - 0.5 + w1 / g0) / size, h1 = (p + 1.5 + w3 / g1) / size;
        return g0.y * (g0.x * textureLod(haze, h0, level).rgb + g1.x * textureLod(haze, vec2(h1.x, h0.y), level).rgb)
            + g1.y * (g0.x * textureLod(haze, vec2(h0.x, h1.y), level).rgb + g1.x * textureLod(haze, h1, level).rgb);
    }
    // Any brightness to what a screen can show. The color stays, until it gets very bright.
    vec3 film(vec3 light) {
        float most = max(light.r, max(light.g, light.b)), shown = 1.0 - exp(-most);
        return mix(light * shown / max(most, 0.0001), vec3(shown), 0.45 * smoothstep(1.0, 6.0, most));
    }
    float random(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    void main() {
        vec2 uv = at / view * 0.5 + 0.5, h = at / ${HALF_DIAGONAL}.0;
        float edge = diamond(at), button = play(at), logo = inside(edge), fade = vignette(at / view);
        vec3 shown = vec3(0.0);
        if (building > 0.0) {
            vec3 light = texelFetch(grains, ivec2(gl_FragCoord.xy), 0).rgb;
            light += 0.2 * softly(uv, 1.0) + 0.26 * softly(uv, 3.0) + 0.28 * softly(uv, 5.0);
            if (logo > 0.0) {
                vec3 surface = silk(h, time, 0.26);
                light += surface * melting(h) * shining(h, 0.0) * logo;
                // The play button: a spark in the middle that grows into its shape,
                // and is white in the middle first
                float lit = smoothstep(${(FIRST_AT + 0.02).toFixed(2)}, 1.24, time);
                float blur = 24.0 * pow(1.0 - lit, 1.4) + 0.5 / pixels;
                float deep = mix(36.0 - 0.8 * length(at - vec2(4.0, 10.0)), -button, smoothstep(0.1, 0.75, lit));
                float fill = smoothstep(-blur, blur, deep - 32.0 * (1.0 - lit)) * smoothstep(0.0, 0.35, lit);
                float heat = smoothstep(0.0, 1.0, lit * 2.0 - 1.0 + clamp(deep / 38.0, 0.0, 1.0) * (1.0 - lit));
                light += (surface * 1.4 + vec3(1.0, 0.42, 0.6) * 0.9 * lit) * fill + 5.0 * fill * heat;
                light += vec3(1.0, 0.55, 0.7) * 0.16 * lit * exp(-max(button, 0.0) / 13.0) * (1.0 - smoothstep(1.2, ${BLACK_AT}, time));
            }
            shown = film(light * fade);
        }
        if (glow > 0.0) {
            vec3 near = behind(at), streams = texture(rays, uv).rgb;
            // Pearly right behind the logo, where it is strongest
            vec3 pearl = vec3(0.13, 0.104, 0.1235) * dot(near + streams * 1.5, vec3(1.0)) * exp(-max(edge, 0.0) / 34.0);
            vec3 halo = film((near * 1.45 + streams * 2.5 + pearl) * glow * exp(-max(edge, 0.0) / reach));
            // A little of it creeps over the edge, or the logo would look cut out
            shown += halo * mix(1.0, 0.3 * exp(edge / 5.0), logo) * fade;
        }
        shown = mix(shown, vec3(1.0), inside(button) * smoothstep(1.15, 1.5, time));
        // A little noise, or the long soft falls would show steps. None on black.
        shown += (random(at + time) - 0.5) / 255.0 * smoothstep(0.0, 2.0 / 255.0, shown);
        color = vec4(shown, 1.0);
    }
`;

/** Where the grains belong: spread like the seeds of a sunflower. [x, y, four seeds] each. */
function logoGrains() {
    const values = [];
    const spacing = Math.sqrt(ROOM / Math.PI) / HALF_DIAGONAL;
    for (let n = 0; ; n++) {
        const out = spacing * Math.sqrt(n + 0.5);
        if (out > 1) return new Float32Array(values);
        const x = out * Math.cos(n * 2.39996323);
        const y = out * Math.sin(n * 2.39996323);
        const u = Math.abs(x + y) * Math.SQRT1_2 * HALF_DIAGONAL - 108;
        const v = Math.abs(y - x) * Math.SQRT1_2 * HALF_DIAGONAL - 108;
        const outside = Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - 51;
        if (outside < -0.5) values.push(x, y, Math.random(), Math.random(), Math.random(), Math.random());
    }
}

function createScene(canvas) {
    // Not without a graphics card: the plain logo is better than a slideshow
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    if (!gl) throw new Error('no WebGL');
    // Light adds up far beyond what a screen can show, and falls off very softly
    const fine = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');

    /** A function that starts using it, with these values: a number, a pair or a picture each. */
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
        return (values) => {
            gl.useProgram(built);
            Object.entries(values).forEach(([name, value]) => {
                if (!(name in places)) places[name] = gl.getUniformLocation(built, name);
                if (Array.isArray(value)) gl.uniform2f(places[name], ...value);
                else if (typeof value === 'object') gl.uniform1i(places[name], value.unit);
                else gl.uniform1f(places[name], value);
            });
        };
    };

    /** Something to draw into and to read from later. Each stays in a unit of its own. */
    const picture = (unit, smaller) => {
        const made = { unit, frame: gl.createFramebuffer() };
        const texture = gl.createTexture();
        made.resize = (width, height) => {
            Object.assign(made, { width, height });
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, fine ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA, fine ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smaller ? gl.LINEAR_MIPMAP_NEAREST : gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        };
        return made;
    };

    const values = logoGrains();
    const grainList = gl.createVertexArray();
    gl.bindVertexArray(grainList);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    [[0, 2, 0], [1, 4, 8]].forEach(([place, count, offset]) => {
        gl.enableVertexAttribArray(place);
        gl.vertexAttribPointer(place, count, gl.FLOAT, false, 24, offset);
        gl.vertexAttribDivisor(place, 1);
    });
    const noList = gl.createVertexArray();

    const useGrains = program(GRAIN_VERTEX, GRAIN_FRAGMENT);
    const useShrink = program(SCREEN_VERTEX, SHRINK_FRAGMENT);
    const useMask = program(SCREEN_VERTEX, MASK_FRAGMENT);
    const useStream = program(SCREEN_VERTEX, STREAM_FRAGMENT);
    const usePicture = program(SCREEN_VERTEX, PICTURE_FRAGMENT);
    const grains = picture(0);
    const haze = picture(1, true);
    let [front, back] = [picture(2), picture(3)];
    let sized = false;

    const step = (from, to, value) => {
        const x = Math.max(0, Math.min(1, (value - from) / (to - from)));
        return x * x * (3 - 2 * x);
    };

    return (time, width, height) => {
        if (!sized || canvas.width !== width || canvas.height !== height) {
            sized = true;
            canvas.width = width;
            canvas.height = height;
            const scale = Math.min(1, RAYS_HEIGHT / Math.min(width, height));
            const small = [width, height].map((side) => Math.max(1, Math.round(side * scale)));
            grains.resize(width, height);
            [haze, front, back].forEach((each) => each.resize(...small));
        }
        // How big the logo is, against the shorter side. It comes a little closer all the time.
        const pixels = Math.min(width, height) * 0.4 / (2 * HALF_DIAGONAL) * (1 - 0.045 * Math.exp(-time / 1.1));
        const view = [width / 2 / pixels, height / 2 / pixels];

        const drawInto = (target) => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target && target.frame);
            gl.viewport(0, 0, target ? target.width : width, target ? target.height : height);
            return { time, view, pixels: target ? pixels * target.height / height : pixels };
        };
        const fill = () => {
            gl.bindVertexArray(noList);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };

        const building = time < BLACK_AT + 0.05;
        if (building) {
            const scene = drawInto(grains);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            useGrains(scene);
            gl.bindVertexArray(grainList);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, values.length / 6);
            gl.disable(gl.BLEND);

            useShrink({ ...drawInto(haze), image: grains });
            fill();
            gl.activeTexture(gl.TEXTURE0 + haze.unit);
            gl.generateMipmap(gl.TEXTURE_2D);
        }

        // The glow starts close to the logo, then spreads out and gets milder. After
        // that it breathes, and the silk behind the logo moves on ever more slowly.
        const spread = step(GLOW_AT, CALM_AT, time);
        const breath = 0.06 * step(CALM_AT, CALM_AT + 0.6, time) * Math.sin((time - CALM_AT) * 1.7);
        const glow = step(GLOW_AT, GLOW_AT + 0.3, time) * (1 - 0.3 * spread) * (1 + breath);
        const since = Math.max(0, time - BLACK_AT);
        const flow = time - 0.62 * (since - 0.8 * (1 - Math.exp(-since / 0.8)));
        if (glow > 0) {
            const swing = (time - BLACK_AT) * 0.4;
            const lamp = [34 * Math.sin(swing + 0.5), 20 * Math.cos(swing * 0.8)];
            useMask({ ...drawInto(front), flow });
            fill();
            [1.7 / 512, 1.7 / 64, 1.7 / 8].forEach((stride) => {
                useStream({ ...drawInto(back), image: front, lamp, stride });
                fill();
                [front, back] = [back, front];
            });
        }

        usePicture({ ...drawInto(null), grains, haze, rays: front, building: building ? 1 : 0, glow, reach: 24 + 110 * spread, flow });
        fill();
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
            [BLACK_AT - 0.1, 0].forEach((time) => draw(time, 64, 36));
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

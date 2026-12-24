// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation. A small sun wakes up in the middle of the dark, and
// thousands of grains, purple and red, come flying in from everywhere. They throw
// shadows in its light, and land as Neo's logo, in no order at all. Each one becomes
// the piece of the logo that belongs there: it flattens, gleams once more and turns
// over like a sequin, and its other side is black, or white in the play button. Every
// piece takes a little of the light away, which breaks through wherever it is still
// open, until the logo hides all of it. Only a few mild rays are left around it, because
// black can't be seen on black. That stays until Neo is ready.
//
// This is version 2. In version 1 two streams melted into shining silk, which then
// glowed behind the logo: commit fa57e479f.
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
const FIRST_AT = 0.3; // the first grain is in place
const LAST_AT = 1.34; // and the last one
const TURN = 0.3; // how long a grain takes to become its piece of the logo
const CLOSED_AT = LAST_AT + TURN + 0.06; // the logo is whole
const CALM_AT = 1.9; // nothing changes anymore, except that the rays drift

const HALF_DIAGONAL = 204; // of the logo, in the units of its file
const GRAINS = 22000;
const ROOM = 98891 / GRAINS; // the logo's area, shared out among them
const SOFT_HEIGHT = 540; // haze, shafts and shadows are soft: they need no more pixels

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

const COLORS = `
    // The silk the grains are made of: purple on one side of the logo, red on the other,
    // with folds that wander. Places are in half diagonals of the logo here.
    vec2 turned(vec2 p, float angle) {
        float s = sin(angle), c = cos(angle);
        return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    }
    vec3 silk(vec2 h) {
        const vec2 ALONG = vec2(0.2588, -0.9659); // from the purple side to the red one
        float a = dot(h, ALONG), c = dot(h, vec2(-ALONG.y, ALONG.x));
        vec3 tint = mix(vec3(0.40, 0.07, 0.86), vec3(0.86, 0.03, 0.13), smoothstep(-0.5, 0.5, a + 0.3 * sin(3.0 * c)));
        vec2 q = vec2(a + 0.16 * sin(c * 4.0 - time * 1.6), c + 0.2 * sin(a * 3.4 + time * 1.9));
        float fold = 0.5 + 0.5 * sin(q.y * 8.0 + 2.2 * sin(q.x * 2.1 - time * 1.3) - time * 1.4);
        return tint * mix(0.26, 1.21, pow(fold, 3.0)) + vec3(1.0, 0.5, 0.72) * 0.22 * pow(fold, 9.0);
    }
    // The play button turns from this to white
    const vec3 ROSE = vec3(1.5, 0.95, 1.1);
    const vec3 WHITE = vec3(3.2);
    // For its edge: half of a pixel's white has to look like half, and not like most of it
    float evenly(float part) { return -log(1.0 - 0.9592 * part) / 3.2; }
`;

const GRAIN = `
    layout(location = 0) in vec2 home;   // where it belongs in the logo
    layout(location = 1) in vec4 seed;
    layout(location = 2) in vec4 start;  // where it comes from: x, y, how near, and how it curls in
    layout(location = 3) in float lands; // when it is in place

    // Where it is at a moment, in the logo's units, and how close to the eye. It still
    // has 1 to go when it comes into the light, and 0 once it is in place.
    vec3 place(float t, out float toGo, out float lit) {
        float x = max(lands - t, 0.0) / 0.72;
        toGo = x * (0.3 + 0.7 * x);
        float air = min(toGo, 1.0);
        vec3 p = vec3(home + turned(start.xy - home, start.w * toGo) * toGo, start.z * air);
        // They drift in currents, not each on its own, and shine in waves
        p.xy += 0.26 * air * vec2(sin(p.y * 2.4 + t * 1.7 + 1.0) + 0.5 * sin(p.x * 3.1 - t), sin(p.x * 2.1 - t * 1.5) + 0.5 * sin(p.y * 3.7 + t * 1.2));
        lit = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(p.x * 2.6 + p.y * 3.3 + 1.5 * sin(p.y * 1.9 - t * 1.4) + t * 1.1), 2.0);
        float near = 3.0 / max(3.0 + p.z, 0.4);
        return vec3(p.xy * near * ${HALF_DIAGONAL}.0, near);
    }
    // It flattens first, from 0 to 0.3, and then turns over
    float turning() { return clamp((time - lands + 0.05) / ${TURN}, 0.0, 1.0); }
    float side(float turn) { return cos(3.14159 * smoothstep(0.2, 1.0, turn)); }
`;

// In flight each grain is a short streak of light: from where it was a moment ago to
// where it is now. In place it is a small disc.
const GRAIN_VERTEX = `${START}${SHAPE}${COLORS}${GRAIN}
    out vec2 from;           // the middle of the streak
    out vec2 off;            // the middle of the disc: outwards from the logo's, and across
    flat out vec3 glowing;   // the color of the streak
    flat out float streak;   // its length
    flat out float softness; // its width, more or less
    flat out vec3 shining;   // the color of the disc's first side
    flat out float disc;     // 0 is all streak, 1 is all disc
    flat out float radius;
    flat out float facing;   // 1 is its first side, 0 its edge, -1 the side of the logo

    void main() {
        float toGo, lit, unused, unused2;
        vec3 now = place(time, toGo, lit);
        vec3 before = place(max(time - 0.018, 0.0), unused, unused2);

        vec2 path = now.xy - before.xy;
        streak = length(path);
        vec2 way = streak > 0.001 ? path / streak : vec2(1.0, 0.0);
        // Out of focus close to the eye
        softness = max(0.62 * now.z * (1.0 + 2.2 * max(now.z - 1.25, 0.0)), 0.55 / pixels);
        float turn = turning();
        disc = smoothstep(0.0, 0.3, turn);
        radius = mix(0.8, 1.5, smoothstep(0.0, 0.4, turn)) + 0.4 / pixels; // in the end it touches its neighbours
        facing = side(turn);

        float reach = max(softness * 2.4, disc > 0.0 ? radius + 1.0 / pixels : 0.0);
        vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
        from = corner * vec2(streak * 0.5 + reach, reach);
        vec2 at = (now.xy + before.xy) * 0.5 + way * from.x + vec2(-way.y, way.x) * from.y;
        gl_Position = vec4(at / view, 0.0, 1.0);
        vec2 outwards = normalize(home);
        off = vec2(dot(at - now.xy, outwards), dot(at - now.xy, vec2(-outwards.y, outwards.x)));

        vec3 color = silk(home);
        float flying = smoothstep(0.0, 0.35, toGo);
        glowing = color * mix(1.0, 1.5 * lit, flying) * (0.75 + 0.5 * seed.z);
        // Now and then one catches the light
        float glint = step(0.965, seed.w) * pow(0.5 + 0.5 * sin(time * 11.0 + seed.y * 60.0), 6.0);
        glowing += (glowing * 2.0 + vec3(0.5, 0.25, 0.4)) * glint * smoothstep(0.05, 0.6, toGo);
        // Its light is spread over its size, so that together they are as bright as silk
        glowing *= ${ROOM.toFixed(4)} / (6.2832 * softness * softness + 2.5066 * streak * softness) * (1.0 + 0.6 * flying);
        // Far out they are lost in the dark
        glowing *= (1.0 - smoothstep(0.9, 2.2, toGo)) * smoothstep(0.0, 0.2, time);
        // The disc gleams as it tilts, and gets dark as it turns away
        float gleam = exp(-pow((facing - 0.55) / 0.28, 2.0));
        shining = color * (0.92 + 0.16 * seed.z) * (smoothstep(-0.1, 0.9, facing) + 1.5 * gleam) + vec3(0.18, 0.084, 0.124) * gleam;
    }
`;

const GRAIN_FRAGMENT = `${START}${SHAPE}${COLORS}
    in vec2 from;
    in vec2 off;
    flat in vec3 glowing;
    flat in float streak;
    flat in float softness;
    flat in vec3 shining;
    flat in float disc;
    flat in float radius;
    flat in float facing;
    out vec4 color; // its light, and how much it hides of what is behind it
    void main() {
        vec2 d = vec2(max(abs(from.x) - streak * 0.5, 0.0), from.y) / softness;
        color = vec4(glowing * max(exp(-0.5 * dot(d, d)) - 0.056, 0.0), 0.0);
        if (disc <= 0.0) return;
        // Seen from the side it is narrow
        float open = max(abs(facing), 0.08);
        float cover = clamp(0.5 + (radius - length(vec2(off.x / open, off.y))) * open * pixels, 0.0, 1.0);
        // It never sticks out of the logo, and its other side is what the logo has here
        vec2 at = gl_FragCoord.xy / pixels - view;
        cover *= inside(diamond(at));
        vec3 side = facing > 0.0 ? shining : mix(ROSE, WHITE, smoothstep(0.0, -1.0, facing)) * evenly(inside(play(at)));
        color = mix(color, vec4(side, 1.0) * cover, disc);
    }
`;

// The same grains again, small: how much of the light each one takes away. In red those
// in place, in green those in the air.
const SHADE_VERTEX = `${START}${COLORS}${GRAIN}
    out vec2 from;
    flat out vec2 takes;
    flat out float radius;
    void main() {
        float toGo, unused;
        vec3 now = place(time, toGo, unused);
        float flying = smoothstep(0.02, 0.1, toGo), turn = turning();
        float size = mix(1.5, 1.7, flying) * now.z;
        radius = max(size, 0.9 / pixels);
        takes = vec2(1.3 * max(abs(side(turn)), 0.08) * smoothstep(0.0, 0.3, turn), 0.8 * flying * (1.0 - smoothstep(0.7, 1.6, toGo)));
        takes = min(takes * min(1.0, size * size / (radius * radius)), 1.0);
        from = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (radius + 1.0 / pixels);
        gl_Position = vec4((now.xy + from) / view, 0.0, 1.0);
    }
`;

const SHADE_FRAGMENT = `${START}
    in vec2 from;
    flat in vec2 takes;
    flat in float radius;
    out vec4 color;
    void main() { color = vec4(takes * clamp(0.5 + (radius - length(from)) * pixels, 0.0, 1.0), 0.0, 0.0); }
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
        // Only what flies has a haze. The pieces are solid.
        color.rgb *= 1.0 - color.a;
    }
`;

// The sun, in the very middle: a small bright heart, and a skirt that falls off quickly
const SUN = `
    float heart(float away) { return 2.7 * pow(1.0 + away * away / 260.0, -1.6); }
    float skirt(float away) { return 0.42 * exp(-away / 40.0) + 0.17 * exp(-away / 110.0); }
`;

// What comes through between the pieces, in red, and what is in the way of it, in green
const LEAK_FRAGMENT = `${START}${SHAPE}${SUN}
    in vec2 at;
    uniform sampler2D shade;
    uniform float closing;
    out vec4 color;
    void main() {
        vec2 taken = texture(shade, at / view * 0.5 + 0.5).rg;
        float away = length(at), open = 1.0 - max(taken.r, closing * inside(diamond(at)));
        // Where the pieces are far apart much more gets through, or there would be fog and no shafts
        color = vec4((heart(away) + skirt(away)) * pow(open, 2.0), taken.g, 0.0, 1.0);
    }
`;

// Smears both away from the middle: the one into shafts of light, the other into shadows.
// Three times over, each with longer steps: as good as 512 steps at once.
const STREAM_FRAGMENT = `${START}
    in vec2 at;
    uniform sampler2D image;
    uniform float stride;
    out vec4 color;
    void main() {
        vec3 sum = vec3(0.0);
        float weights = 0.0;
        for (int i = 0; i < 8; i++) {
            float back = float(i) * stride;
            float weight = exp(-back * 0.9);
            sum += weight * textureLod(image, at * exp(-back) / view * 0.5 + 0.5, 0.0).rgb;
            weights += weight;
        }
        color = vec4(sum / weights, 1.0);
    }
`;

const PICTURE_FRAGMENT = `${START}${SHAPE}${COLORS}${SUN}
    in vec2 at;
    uniform sampler2D grains;
    uniform sampler2D haze;    // the grains again, small and in ever softer sizes
    uniform sampler2D streams; // shafts and shadows
    uniform float building;    // 1 until the logo is whole
    uniform float closing;     // the last seams between the pieces go from 0 to 1
    uniform float strength;    // of the sun
    uniform float around;      // how much of it is left outside the logo
    uniform float through;     // how much brighter it is seen between the pieces: the eye
    uniform float shafts;      //     gets used to the dark, as less and less of it is left
    uniform float settled;     // the shafts go from their own places to those of the rays
    uniform float leaving;     // and fade out, as the logo closes
    uniform float staying;     // the rays that are left around the logo in the end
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
    float noise(vec2 p) {
        vec2 cell = floor(p), f = fract(p);
        f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(random(cell), random(cell + vec2(1.0, 0.0)), f.x), mix(random(cell + vec2(0.0, 1.0)), random(cell + 1.0), f.x), f.y);
    }
    // White where it is bright, golden where it thins out
    vec3 daylight(float bright) {
        vec3 golden = mix(vec3(1.0, 0.89, 0.76), vec3(1.0, 0.87, 0.68), smoothstep(0.1, 0.6, bright));
        return mix(golden, vec3(1.0, 0.96, 0.89), smoothstep(0.4, 1.6, bright)) * bright;
    }
    // Rays, from 0 to 1, that drift slowly. Without them light this mild would look like
    // brown paint next to the white of the play button.
    float rays(vec2 way) {
        // Around a circle, so there is no seam
        float sum = 0.46 * noise(way * 2.4 + vec2(time * 0.1, 4.0)) + 0.36 * noise(way * 7.0 + vec2(9.0, -time * 0.14)) + 0.18 * noise(way * 19.0 + vec2(time * 0.18, 21.0));
        return smoothstep(0.25, 0.8, sum);
    }

    void main() {
        vec2 uv = at / view * 0.5 + 0.5;
        float button = inside(play(at)), logo = inside(diamond(at)), away = length(at);
        float beams = rays(at / max(away, 1.0));
        vec3 seen = vec3(0.0);
        if (building > 0.0) {
            vec4 pieces = texelFetch(grains, ivec2(gl_FragCoord.xy), 0);
            seen = pieces.rgb + 0.2 * softly(uv, 1.0) + 0.26 * softly(uv, 3.0) + 0.28 * softly(uv, 5.0);
            // Seen directly, between the pieces and around them, and as shafts in the air.
            // Those turn into the rays that stay.
            vec2 stream = texture(streams, uv).rg;
            // The seams along the outline never shine: together they would be a bright line
            float hidden = max(pieces.a, settled * (logo - inside(diamond(at) + 3.0)));
            float gap = max(logo - hidden, 0.0), air = (1.0 - logo) * around;
            float bright = heart(away) * (gap + air) + skirt(away) * (gap * through + air);
            float shaft = shafts * mix(1.0, 2.2 * beams, settled) * smoothstep(20.0, 150.0, away) * exp(-away * away / 70000.0);
            bright += stream.r * (1.0 + shaft) * leaving * (1.0 - 0.6 * hidden);
            seen += daylight(bright * strength * exp(-11.0 * stream.g));
        }
        float past = max(away - 140.0, 0.0);
        float behind = 0.14 * exp(-past / 75.0) + 0.42 * beams * exp(-past / (22.0 + 70.0 * beams));
        seen += daylight(behind * staying) * (1.0 - logo);
        vec3 shown = film(seen * vignette(at / view));
        shown = mix(shown, vec3(button), logo * closing);
        // A little noise, or the long soft falls would show steps. None on black.
        shown += (random(at + time) - 0.5) / 255.0 * smoothstep(0.0, 2.0 / 255.0, shown);
        color = vec4(shown, 1.0);
    }
`;

/** All grains: [home x, y, four seeds, start x, y, z, curl, when it lands] each. */
function scatterGrains() {
    // The same every time, so that what was checked is what is shown
    let seed = 5;
    const random = () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const values = [];
    const spacing = Math.sqrt(ROOM / Math.PI) / HALF_DIAGONAL;
    for (let n = 0; ; n++) {
        // They belong all over the logo, spread like the seeds of a sunflower
        const out = spacing * Math.sqrt(n + 0.5);
        if (out > 1) return new Float32Array(values);
        const x = out * Math.cos(n * 2.39996323);
        const y = out * Math.sin(n * 2.39996323);
        const u = Math.abs(x + y) * Math.SQRT1_2 * HALF_DIAGONAL - 108;
        const v = Math.abs(y - x) * Math.SQRT1_2 * HALF_DIAGONAL - 108;
        const outside = Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - 51;
        if (outside > -0.5) continue;
        // They come from every side, though more often from their own, which keeps the
        // two colors apart. The screen is wider than high.
        const angle = Math.atan2(y, x) + 1.5 * (random() + random() + random() - 1.5);
        const far = 2.6 + 1.5 * random();
        // And land in any order: few at first, and the last ones one by one. Some places
        // are a little earlier than others, so that it doesn't look like static.
        const patch = 0.5 + 0.25 * (Math.sin(x * 9 + 2 * Math.sin(y * 5 + 0.4)) + Math.sin(y * 10 - 2 * Math.sin(x * 6 - 1.2)));
        const order = 0.24 * patch + 0.76 * (random() + random()) / 2;
        values.push(x, y, random(), random(), random(), random(),
            Math.cos(angle) * far * 1.25, Math.sin(angle) * far * 0.8, 1.6 * (random() - 0.55), 0.55 + 0.5 * random(),
            FIRST_AT + (LAST_AT - FIRST_AT) * order);
    }
}

function createScene(canvas) {
    // Not without a graphics card: the plain logo is better than a slideshow
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    if (!gl) throw new Error('no WebGL');
    // The light of the grains adds up far beyond what a screen can show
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

    const NUMBERS = 11; // for each grain
    const values = scatterGrains();
    const count = values.length / NUMBERS;
    const grainList = gl.createVertexArray();
    gl.bindVertexArray(grainList);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    [[0, 2, 0], [1, 4, 2], [2, 4, 6], [3, 1, 10]].forEach(([place, size, from]) => {
        gl.enableVertexAttribArray(place);
        gl.vertexAttribPointer(place, size, gl.FLOAT, false, NUMBERS * 4, from * 4);
        gl.vertexAttribDivisor(place, 1);
    });
    const noList = gl.createVertexArray();

    const useGrains = program(GRAIN_VERTEX, GRAIN_FRAGMENT);
    const useShade = program(SHADE_VERTEX, SHADE_FRAGMENT);
    const useShrink = program(SCREEN_VERTEX, SHRINK_FRAGMENT);
    const useLeak = program(SCREEN_VERTEX, LEAK_FRAGMENT);
    const useStream = program(SCREEN_VERTEX, STREAM_FRAGMENT);
    const usePicture = program(SCREEN_VERTEX, PICTURE_FRAGMENT);
    const [grains, haze, shade] = [picture(0), picture(1, true), picture(2)];
    let [front, back] = [picture(3), picture(4)];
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
            const scale = Math.min(1, SOFT_HEIGHT / Math.min(width, height));
            const small = [width, height].map((side) => Math.max(1, Math.round(side * scale)));
            grains.resize(width, height);
            [haze, shade, front, back].forEach((each) => each.resize(...small));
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
        const drawGrains = (use, target, leaves) => {
            const scene = drawInto(target);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, leaves);
            use(scene);
            gl.bindVertexArray(grainList);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
            gl.disable(gl.BLEND);
        };

        const building = time < CLOSED_AT;
        const closing = step(CLOSED_AT - 0.12, CLOSED_AT - 0.02, time);
        if (building) {
            drawGrains(useGrains, grains, gl.ONE_MINUS_SRC_ALPHA);
            useShrink({ ...drawInto(haze), image: grains });
            fill();
            gl.activeTexture(gl.TEXTURE0 + haze.unit);
            gl.generateMipmap(gl.TEXTURE_2D);

            drawGrains(useShade, shade, gl.ONE_MINUS_SRC_COLOR);
            useLeak({ ...drawInto(front), shade, closing });
            fill();
            [2.2 / 512, 2.2 / 64, 2.2 / 8].forEach((stride) => {
                useStream({ ...drawInto(back), image: front, stride });
                fill();
                [front, back] = [back, front];
            });
        }
        usePicture({
            ...drawInto(null), grains, haze, streams: front, building: building ? 1 : 0, closing,
            strength: step(0.04, 0.5, time) * (0.66 + 0.2 * step(0.5, 1, time)),
            around: 1 - step(0.75, 1.5, time),
            through: 1 + 7 * step(0.6, 1.2, time),
            shafts: 24 * step(0.47, 1.1, time),
            settled: step(0.8, 1.1, time),
            leaving: 1 - step(1.25, CLOSED_AT - 0.02, time),
            staying: step(1, 1.65, time),
        });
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
            [1, 0].forEach((time) => draw(time, 64, 36));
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

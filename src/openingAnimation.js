// Copyright (C) 2017-2026 Smart code 203358507

// Draws the opening animation, which moves like the one in Stremio's Mac app. We back out
// of a cloud of thousands of dots, purple and blue, and see that it is a ribbon, twisted
// once in the middle. It swings up to face us while it untwists, and becomes the logo.
// From right to left the dots come to their places, melt together like drops and turn
// black, until only the glow of the ribbon is left behind a black logo. That stays until
// Neo is ready.
//
// This is version 3. Version 1 was two streams of silk, commit fa57e479f, and version 2
// a black logo in front of a sun, commits 745622638 and 5d436a230. The Mac's animation is
// a video that isn't free to use, so nothing of it is in here, only its rhythm.
//
// Runs in a worker of its own on a canvas handed over by index.html, because the
// page is busy reading and starting the app for the whole time this plays. The
// build puts this file into index.html as text, so it needs nothing else loaded.
//
// Messages in:  { canvas }           set up, draw nothing yet
//               { width, height }    the canvas size in pixels
//               { start: true }      begin
//               { behind: true }     the app is being painted behind it now
//               { at: seconds }      hold still at one moment, for looking at it
// Messages out: 'drawn' at the first picture, 'calm' when the logo stands still,
//               'smooth' when that painting is done, 'failed' if it can't be drawn.

// The moments of the animation, in seconds
const CALM_AT = 1.5; // the logo stands still, as far as anyone can see
const FLAT_AT = 1.65; // and now it really does: only the dust drifts on
const SWEEP = 0.12; // the ribbon's right end is in its place so much sooner than its middle, its left end so much later

const HALF_DIAGONAL = 204; // of the logo, in the units of its file
const LOGO_PART = 0.66; // of the window's height
const SPACING = 4.8; // of the dots in the logo, in its units
const DOT = SPACING * 0.53; // half as wide as they are
const DUST = 2000; // specks of it
const SOFT_HEIGHT = 540; // the glow is soft: it needs no more pixels

const START = `#version 300 es
    precision highp float;
    uniform float time;
    uniform vec2 view;    // half the canvas, in the logo's units
    uniform float pixels; // per unit
    const float R = ${HALF_DIAGONAL}.0, DOT = ${DOT.toFixed(3)};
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
`;

const COLORS = `
    // From blue at the bottom of the logo to purple at the top
    vec3 tone(float y) { return mix(vec3(0.0, 0.27, 1.0), vec3(0.45, 0.29, 1.0), smoothstep(-0.85, 0.65, y)); }
    // The glow is a little deeper in color than what glows
    vec3 deeper(vec3 color) { return color - 0.6 * min(color.r, min(color.g, color.b)); }
`;

// How everything moves. Places are in half diagonals of the logo here, from its middle.
const MOTION = `
    const float FAR = 3.0; // how far away from the logo we end up

    // From 0 to 1 between two moments: how gently it starts, and how gently it ends
    float ease(float t, float from, float to, float starts, float ends) {
        return 1.0 - pow(max(1.0 - pow(clamp((t - from) / (to - from), 0.0, 1.0), starts), 0.0), ends);
    }

    // How far away we are. It starts with a rush.
    float away(float t) { return FAR / (1.0 + 2.72 * pow(max(1.0 - t / 1.43, 0.0), 2.2)) - 0.2 * exp(-t / 0.17); }

    // The ribbon doesn't come to its place all at once. Its right end is first, and what is
    // further out follows a little later, like the edge of a petal.
    float clock(float t, vec2 home) { return t + ${SWEEP} * home.x - 0.05 * abs(home.y); }
    // It lies flat at first, seen from its edge, and swings up to face us. It is twisted
    // along its length, less and less.
    float turned(float t, vec2 home) {
        const float THERE = ${(FLAT_AT - SWEEP).toFixed(2)};
        return 1.5708 * (1.0 - ease(clock(t, home), 0.45, THERE, 2.8, 2.4)) - 1.15 * (1.0 - ease(t, 0.3, THERE, 2.0, 2.2)) * home.x;
    }
    // How far it reaches from near to far. Soon only a little, or it would look crooked.
    float depth(float t) { return mix(0.85, 0.12, smoothstep(0.08, 0.85, t)); }

    // Its dots line up, melt together and go black as they come to their places
    float linedUp(float t, vec2 home) { return smoothstep(0.76, 1.09, clock(t, home)); }
    float melted(float t, vec2 home) { return smoothstep(0.85, 1.22, clock(t, home)); }
    float dark(float t, vec2 home) { return smoothstep(0.86, 1.33, clock(t, home)); }

    // Everything fades out before the edges of the screen, into pure black: on an OLED
    // those pixels are off. The shape is the screen's with very round corners. It never
    // reaches the logo.
    float vignette(vec2 p) { return 1.0 - smoothstep(0.8, 1.0, pow(pow(abs(p.x), 4.0) + pow(abs(p.y), 4.0), 0.25)); }
`;

// Each dot is drawn as long as the way it has just come, like in a photograph of something
// fast. In the logo they are discs.
const DOT_VERTEX = `${START}${COLORS}${MOTION}
    layout(location = 0) in vec4 home;    // where it belongs in the logo, what it is part of, and its size
    layout(location = 1) in vec4 scatter; // how far from there it starts, and a number of its own
    const int RIBBON = 0, PLAY = 1, DUST = 2;
    uniform float glowing; // 1 to draw what glows, 0 to draw what is seen in front of that

    out vec2 from;           // the middle of its way: along it, and across
    flat out float way;      // half as long as that
    flat out float radius;
    flat out float softness; // of its edge
    flat out vec4 color;     // and how much it covers
    flat out float strength;

    // Where it is at a moment, and how much bigger it looks there than in the end
    vec3 place(int kind, float t) {
        vec3 p;
        if (kind == DUST) {
            // The dust turns with the ribbon, but much less. Then it only drifts.
            float angle = turned(t, vec2(0.0)) * 0.12;
            vec3 q = scatter.xyz + 0.03 * vec3(sin(t * 0.7 + scatter.w * 40.0), cos(t * 0.6 + scatter.w * 70.0), 0.0);
            p = vec3(q.x, q.y * cos(angle) + q.z * sin(angle), q.z * cos(angle) - q.y * sin(angle));
        } else {
            // Not in rows yet
            vec2 loose = vec2(sin(scatter.w * 91.0), cos(scatter.w * 57.0)) * ${(SPACING * 0.62 / HALF_DIAGONAL).toFixed(5)};
            vec2 h = home.xy + loose * (1.0 - linedUp(t, home.xy));
            float angle = turned(t, h);
            p = vec3(h.x, h.y * cos(angle), -h.y * sin(angle) * depth(t));
            if (kind == RIBBON) {
                float wide = 0.88 * (1.0 - smoothstep(0.08, 0.98, t)) + 0.12 * (1.0 - smoothstep(0.7, 1.2, t));
                p += scatter.xyz * vec3(wide, wide, 1.0 - smoothstep(0.03, 0.88, t));
                // Many start outside the picture, and all go straight for the middle
                p.xy *= 1.0 + 0.44 * exp(-t / 0.2);
            } else {
                // These come closer, while everything else goes away
                float wide = 1.0 - ease(t, 0.45, 1.2, 1.6, 2.4);
                p.xy = p.xy * (1.0 - 0.7 * wide) + scatter.xy * wide;
                p.z += scatter.z * 8.0 * pow(max(1.0 - t, 0.0), 3.0);
            }
        }
        float near = FAR / max(away(t) + p.z, 0.1);
        return vec3(p.xy * near * R, near);
    }

    void main() {
        int kind = int(home.z);
        float open = mix(0.034, 0.024, smoothstep(0.2, 0.8, time)) * (kind == DUST ? 0.5 : 1.0);
        vec3 now = place(kind, time), before = place(kind, time - open);
        float near = now.z;
        vec2 path = now.xy - before.xy;
        float far = length(path);
        vec2 along = far > 0.001 ? path / far : vec2(1.0, 0.0);
        way = far; // it fades in and out, over twice as long

        // Bigger close to the eye, but only while we rush past it. And out of focus there.
        radius = home.w * min(mix(near, 1.0, smoothstep(0.08, 0.7, time)), 14.0);
        softness = 1.0 / pixels + radius * 0.5 * smoothstep(1.8, 5.0, near);
        strength = smoothstep(0.0, 0.2, time) * (1.0 - 0.65 * smoothstep(2.5, 7.0, near)) * (1.0 - smoothstep(10.0, 28.0, near));

        if (kind == DUST) {
            color = vec4(mix(tone(scatter.w * 2.0 - 1.0), vec3(0.6), 0.4), 1.0);
            strength *= mix(0.6, 0.22, smoothstep(0.8, 1.4, time)) * vignette((abs(now.xy) + 1.5 * way + radius + softness) / view); // where its tail ends
        } else {
            // Like a drop it gets wider and softer as it melts
            float melt = melted(time, home.xy);
            float dry = kind == PLAY ? mix(0.5, 0.7, smoothstep(0.6, 1.0, time)) : mix(0.62, 0.8, smoothstep(0.2, 0.78, time));
            radius *= dry + 0.75 * smoothstep(0.0, 0.75, melt);
            softness = mix(softness, DOT * 1.5, smoothstep(0.0, 0.5, melt));
            if (kind == PLAY) strength *= smoothstep(0.1, 0.9, time) * (1.0 - glowing);
            if (glowing > 0.0) {
                color = vec4(deeper(tone(home.y)), 1.0);
                strength *= 1.0 - smoothstep(1.1, 1.6, time); // the ribbon itself glows by then
            } else {
                // Not a color yet. All dots are added up, and PICTURE_FRAGMENT makes the picture
                // of that: how high in the logo they belong, which counts more the closer they
                // are, how much that is, what is white, and what is not.
                float weight = near * near;
                color = kind == PLAY ? vec4(0.0, 0.0, 1.0, 0.0) : vec4((home.y * 0.5 + 0.5) * weight, weight, 0.0, 1.0);
            }
        }
        // Smaller than a pixel is as faint as it is small
        float least = 0.6 / pixels;
        strength *= min(radius / least, 1.0);
        radius = max(radius, least);

        float reach = radius + softness;
        vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
        from = corner * vec2(way + reach, reach);
        vec2 at = (now.xy + before.xy) * 0.5 + along * from.x + vec2(-along.y, along.x) * from.y;
        gl_Position = vec4(at / view, 0.0, 1.0);
    }
`;

const DOT_FRAGMENT = `${START}
    in vec2 from;
    flat in float way;
    flat in float radius;
    flat in float softness;
    flat in vec4 color;
    flat in float strength;
    out vec4 picture; // here and in all others: the color times how much it covers, and that
    // How much of the light has come in before it was there
    float passed(float x) {
        x = clamp(x / max(way, 0.0001), -1.0, 1.0);
        return 0.5 + 0.5 * x + sin(x * 3.1415927) / 6.2831853;
    }
    void main() {
        // On its way it was here for a part of the time only
        float reach = sqrt(max(radius * radius - from.y * from.y, 0.0));
        float moving = (passed(from.x + reach) - passed(from.x - reach)) * smoothstep(0.0, 1.0, 0.5 + (radius - abs(from.y)) / softness);
        float still = smoothstep(0.0, 1.0, 0.5 + (radius - length(from)) / softness);
        picture = color * strength * mix(still, min(moving * 1.7, 1.0), smoothstep(0.5, 2.0, way * pixels));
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

const FIND = `
    // Which part of the logo is seen at a place of the screen. The ribbon's perspective is so
    // slight that a few rounds are enough to find it.
    vec2 found(vec2 p) {
        float far = away(time), near = FAR / far;
        vec2 home = clamp(p / near, -1.1, 1.1);
        if (home != p / near) return home; // beside it
        for (int i = 0; i < 5; i++) {
            home.x = clamp(p.x / near, -1.1, 1.1);
            float angle = turned(time, home), deep = -sin(angle) * depth(time), facing = cos(angle) - p.y / FAR * deep;
            home.y = clamp(p.y * far / FAR / (abs(facing) < 0.02 ? 0.02 : facing), -1.1, 1.1);
            near = FAR / (far + home.y * deep);
        }
        return home;
    }
`;

// The ribbon itself, for the glow
const RIBBON_FRAGMENT = `${START}${SHAPE}${COLORS}${MOTION}${FIND}
    in vec2 at;
    out vec4 picture;
    void main() {
        vec2 home = found(at / R);
        float cover = clamp(0.5 - diamond(home * R), 0.0, 1.0) * smoothstep(0.03, 0.17, abs(cos(turned(time, home)))) * smoothstep(0.8, 1.5, time);
        picture = vec4(deeper(tone(home.y)) * cover, cover);
    }
`;

const BLUR_FRAGMENT = `${START}
    in vec2 at;
    uniform sampler2D image;
    uniform vec2 stride; // an eighth of how soft it gets, in parts of the picture
    uniform float level; // of the smaller and smaller copies of it
    out vec4 picture;
    void main() {
        vec2 uv = at / view * 0.5 + 0.5;
        vec3 sum = vec3(0.0);
        float weights = 0.0;
        for (int i = -24; i <= 24; i++) {
            float weight = exp(-0.5 * float(i * i) / 64.0);
            sum += weight * textureLod(image, uv + float(i) * stride, level).rgb;
            weights += weight;
        }
        picture = vec4(sum / weights, 1.0);
    }
`;

const PICTURE_FRAGMENT = `${START}${SHAPE}${COLORS}${MOTION}${FIND}
    in vec2 at;
    uniform sampler2D dots;
    uniform sampler2D close; // the glow close to what glows
    uniform sampler2D wide;  // and further away
    out vec4 picture;

    // Reads between the pixels of a small picture without its squares showing
    vec3 softly(sampler2D image, vec2 uv) {
        vec2 size = vec2(textureSize(image, 0));
        vec2 p = uv * size - 0.5, f = fract(p);
        p -= f;
        vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
        vec2 g0 = w0 + w1, g1 = 1.0 - g0;
        vec2 h0 = (p - 0.5 + w1 / g0) / size, h1 = (p + 1.5 + w3 / g1) / size;
        return g0.y * (g0.x * texture(image, h0).rgb + g1.x * texture(image, vec2(h1.x, h0.y)).rgb)
            + g1.y * (g0.x * texture(image, vec2(h0.x, h1.y)).rgb + g1.x * texture(image, h1).rgb);
    }
    float random(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    // How big a part of the ribbon is seen, along it and across
    vec2 spread(vec2 home, float t) { return vec2(1.0, max(cos(turned(t, home)), 0.05)) * FAR / away(t); }
    // The soft dots flow together: wherever they add up to more than a half is inside, and
    // that has a sharp edge. In the end it is the edge of the shape they make, which was at
    // these two distances now and a moment ago. One that moves is as soft as it is fast.
    float flowing(float drops, vec2 edges, float whole, float sharp) {
        vec2 shape = clamp(0.5 - edges / (3.0 * DOT), 0.0, 1.0);
        float full = mix(drops, 0.5 * (shape.x + shape.y), whole);
        float soft = max(max(fwidth(full), whole * abs(shape.x - shape.y)), 0.004);
        return clamp(0.5 + (full - 0.5) / mix(1.0, soft, sharp), 0.0, 1.0);
    }

    void main() {
        vec2 uv = at / view * 0.5 + 0.5;
        vec4 seen = texelFetch(dots, ivec2(gl_FragCoord.xy), 0);
        vec2 home = found(at / R);
        float melt = melted(time, home), whole = smoothstep(0.5, 1.0, melt);
        // What was seen here a moment ago, and how far this has moved since, in dots
        vec2 now = spread(home, time), then = spread(home, time - 0.02), before = home * now / then;
        float moved = length(home * (now - then)) * R / DOT;
        // Dots on their way stay as soft as they are drawn
        float sharp = smoothstep(0.0, 0.5, melt) * (1.0 - smoothstep(0.5, 3.0, moved) * (1.0 - melt));

        // As high in the logo as the dots here belong, or this part of the ribbon
        float high = mix(home.y, seen.r / max(seen.g, 0.0001) * 2.0 - 1.0, min(seen.a * 2.0, 1.0) * (1.0 - melt));
        vec3 color = tone(high) * (1.0 - dark(time, home));
        float ribbon = flowing(seen.a, vec2(diamond(home * R), diamond(before * R)), whole, sharp);
        float button = flowing(seen.b, vec2(play(home * R), play(before * R)), whole, sharp);

        // The cloud hardly glows, or the dark between the dots would be gone. In the end the
        // glow is all that shows the black logo.
        vec3 glow = (0.62 * softly(close, uv) + 0.58 * softly(wide, uv)) * (0.25 + 0.95 * smoothstep(0.35, ${FLAT_AT}, time));
        vec3 shown = mix(mix(glow, color, ribbon), vec3(1.0), button) * vignette(at / view);
        // A little noise, or the long soft falls would show steps. None on black.
        shown += (random(at + time) - 0.5) / 255.0 * smoothstep(0.0, 2.0 / 255.0, shown);
        picture = vec4(shown, max(ribbon, button));
    }
`;

/** All dots, eight numbers each: the two inputs of DOT_VERTEX. First the dust, then what is in front of it. */
function scatterDots() {
    // The same every time, so that what was checked is what is shown
    let seed = 5;
    const random = () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const about = (reach) => reach * (random() + random() + random() - 1.5) / 1.5;
    // The two shapes again, see SHAPE
    const diamond = (x, y) => {
        const u = Math.abs(x + y) * Math.SQRT1_2 - 108;
        const v = Math.abs(y - x) * Math.SQRT1_2 - 108;
        return Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - 51;
    };
    const corners = [[-25, 70], [64, 10], [-25, -50]];
    const play = (x, y) => {
        let distance = Infinity;
        let within = true;
        corners.forEach(([ax, ay], index) => {
            const [bx, by] = corners[(index + 1) % 3];
            const along = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
            distance = Math.min(distance, Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay)));
            if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) > 0) within = false;
        });
        return (within ? -distance : distance) - 11;
    };

    const dust = Array.from({ length: DUST }, () => [0, 0, 2, 0.5 + 0.5 * random(), 7 * (random() - 0.5), 4.6 * (random() - 0.5), 0.2 + 3.6 * random(), random()]);
    const ribbon = [];
    const button = [];
    // The rows go along the logo's edges. Dots next to the edge of a shape move onto it, or
    // it would be ragged until they have melted.
    const fit = (shape, x, y) => {
        const off = shape(x, y) + DOT;
        if (Math.abs(off) > SPACING / 2) return off < 0 ? [x, y] : null;
        const [slopeX, slopeY] = [shape(x + 0.01, y) - shape(x - 0.01, y), shape(x, y + 0.01) - shape(x, y - 0.01)];
        const slope = Math.hypot(slopeX, slopeY);
        return [x - off * slopeX / slope, y - off * slopeY / slope];
    };
    const rows = Math.ceil(HALF_DIAGONAL / SPACING);
    for (let row = -rows; row <= rows; row++) {
        for (let column = -rows; column <= rows; column++) {
            const [u, v] = [(column + 0.5) * SPACING * Math.SQRT1_2, (row + 0.5) * SPACING * Math.SQRT1_2];
            const [inRibbon, inButton] = [diamond, play].map((shape) => fit(shape, u - v, u + v));
            if (inRibbon) ribbon.push([...inRibbon.map((at) => at / HALF_DIAGONAL), 0, DOT, about(0.5), about(0.5), -0.9 + 2.1 * random(), random()]);
            if (inButton) button.push([...inButton.map((at) => at / HALF_DIAGONAL), 1, DOT, about(0.52), about(0.52), 0.7 + 0.6 * random(), random()]);
        }
    }
    // Row by row they would lie on each other like scales
    ribbon.forEach((dot, i) => {
        const other = Math.floor(random() * (i + 1));
        [ribbon[i], ribbon[other]] = [ribbon[other], dot];
    });
    return new Float32Array([...dust, ...ribbon, ...button].flat());
}

function createScene(canvas) {
    // Not without a graphics card: the plain logo is better than a slideshow
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    if (!gl) throw new Error('no WebGL');
    // Finer steps than a screen has, for the long soft falls, and room to add up the dots
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('no fine colors');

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
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smaller ? gl.LINEAR_MIPMAP_NEAREST : gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        };
        return made;
    };

    const NUMBERS = 8; // for each dot
    const values = scatterDots();
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    /** The dots from this one on. */
    const list = (first) => {
        const made = gl.createVertexArray();
        gl.bindVertexArray(made);
        [0, 1].forEach((place) => {
            gl.enableVertexAttribArray(place);
            gl.vertexAttribPointer(place, 4, gl.FLOAT, false, NUMBERS * 4, (first * NUMBERS + place * 4) * 4);
            gl.vertexAttribDivisor(place, 1);
        });
        return made;
    };
    const [dustList, dotList, noList] = [list(0), list(DUST), gl.createVertexArray()];
    const others = values.length / NUMBERS - DUST;

    const useDots = program(DOT_VERTEX, DOT_FRAGMENT);
    const useRibbon = program(SCREEN_VERTEX, RIBBON_FRAGMENT);
    const useBlur = program(SCREEN_VERTEX, BLUR_FRAGMENT);
    const usePicture = program(SCREEN_VERTEX, PICTURE_FRAGMENT);
    const [dots, small, half, close, wide] = [picture(0), picture(1, true), picture(2), picture(3), picture(4)];
    let sized = false;

    const draw = (time, width, height) => {
        if (!sized || canvas.width !== width || canvas.height !== height) {
            sized = true;
            canvas.width = width;
            canvas.height = height;
            const scale = Math.min(1, SOFT_HEIGHT / Math.min(width, height));
            const less = (by) => [width, height].map((side) => Math.max(1, Math.round(side * scale / by)));
            dots.resize(width, height);
            small.resize(...less(1));
            [half, close, wide].forEach((each) => each.resize(...less(4)));
        }
        // Not wider than the window either
        const pixels = Math.min(height, width * 0.9) * LOGO_PART / (2 * HALF_DIAGONAL);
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
        const drawDots = (scene, from, count) => {
            useDots(scene);
            gl.bindVertexArray(from);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        };
        const clear = () => {
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
        };
        const melting = time < FLAT_AT; // after that the dots are the logo
        gl.enable(gl.BLEND);
        // What is seen: all dots added up
        const seen = { ...drawInto(dots), glowing: 0 };
        clear();
        gl.blendFunc(gl.ONE, gl.ONE);
        if (melting) drawDots(seen, dotList, others);
        // What glows
        const lights = { ...drawInto(small), glowing: 1 };
        clear();
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        useRibbon(lights);
        fill();
        if (melting) drawDots(lights, dotList, others);
        gl.disable(gl.BLEND);

        gl.activeTexture(gl.TEXTURE0 + small.unit);
        gl.generateMipmap(gl.TEXTURE_2D);
        // This soft, in the logo's units: across first, then up and down
        const blur = (from, level, to, softness) => {
            const stride = view.map((side) => softness / 8 / (2 * side));
            useBlur({ ...drawInto(half), image: from, level, stride: [stride[0], 0] });
            fill();
            useBlur({ ...drawInto(to), image: half, level: 0, stride: [0, stride[1]] });
            fill();
        };
        blur(small, 2, close, 40);
        blur(close, 0, wide, 92);

        // The dust is behind everything else
        const screen = drawInto(null);
        clear();
        gl.enable(gl.BLEND);
        drawDots({ ...screen, glowing: 0 }, dustList, DUST);
        usePicture({ ...screen, dots, close, wide });
        fill();
        gl.disable(gl.BLEND);
    };

    // Everything is made ready the first time it is drawn, which would show as a stutter.
    // Do it now, tiny, end on the black of the beginning, and wait until that is done.
    [1, 0].forEach((time) => draw(time, 64, 36));
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return draw;
}

let draw = null;
let size = null;
let begun = false;
let clock = 0; // seconds into the animation
let held = null;
let last = null;
let slow = 0;
let calm = false;
let behind = false;
let inTime = null; // since when, while the app is painted behind it

// A graphics card that can't keep up gets fewer pixels to fill.
const SLOW_MS = 28;
const SLOW_FRAMES = 5;
const LESS = 0.6;
// The page is at its busiest while this plays. After a hitch it goes on from where it
// was, and doesn't jump ahead.
const HITCH_MS = 40;
// Painting the app makes a few pictures late. It is done when none was for so long.
const SMOOTH_MS = 80;

function frame(now) {
    // Behind the app's own logo the page has no size yet
    if (size.width > 0 && size.height > 0) {
        const late = last !== null && now - last > SLOW_MS;
        if (last === null) self.postMessage('drawn');
        else clock += Math.min(now - last, HITCH_MS) / 1000;
        if (late && !calm) slow++;
        last = now;
        const detail = slow >= SLOW_FRAMES ? LESS : 1;
        draw(held !== null ? held : clock, Math.round(size.width * detail), Math.round(size.height * detail));
        if (!calm && clock >= CALM_AT) {
            calm = true;
            self.postMessage('calm');
        }
        if (behind) {
            if (late || inTime === null) inTime = now;
            if (now - inTime >= SMOOTH_MS) {
                behind = false;
                self.postMessage('smooth');
            }
        }
    }
    self.requestAnimationFrame(frame);
}

self.onmessage = ({ data }) => {
    try {
        if (data.width !== undefined) size = { width: data.width, height: data.height };
        if (data.at !== undefined) held = data.at;
        if (data.behind) behind = true;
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

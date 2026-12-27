// What turns a poor copy into a clean 4K picture while it plays: one filter
// chain for the player (mpv), run on the graphics card by FFmpeg's libplacebo
// with the shaders below. In order:
//  - a light denoise over time (hqdn3d), on the processor;
//  - noise in brightness: non-local means, averaging pixels whose
//    surroundings look alike, so edges stay;
//  - blotches in color: averaged within what the brightness shows as one
//    surface;
//  - the film's color correction (grade.js), once it is known;
//  - scaling to 4K (ewa_lanczossharp);
//  - detail at three sizes, at 4K, so edges stay smooth: small differences
//    are noise and left alone, large ones are held back against halos;
//  - a little film grain over what the denoise left too smooth.
// Measured on an RTX 5070 Ti: 79 frames a second to 4K, 15 % load at 24.

const { scaleFor } = require('./look');

const LUMA = 'vec3(0.2126,0.7152,0.0722)';
const vec3 = (values) => `vec3(${values.map((value) => value.toFixed(5)).join(',')})`;

const DENOISE = 0.022;
const denoise = (need, dark) => `//!HOOK LUMA
//!BIND HOOKED
//!DESC neo denoise
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float sum=c.r,w=1.0; float p[9]; int n=0;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++) p[n++]=HOOKED_texOff(vec2(i,j)).r;
    for(int y=-3;y<=3;y++)for(int x=-3;x<=3;x++){ if(x==0&&y==0)continue; float d=0.0; n=0;
        for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){ float e=HOOKED_texOff(vec2(x+i,y+j)).r-p[n++]; d+=e*e; }
        float k=exp(-d/${(9 * (DENOISE * (1 + (DENOISE_DARK - 1) * dark)) ** 2).toFixed(8)}); sum+=k*HOOKED_texOff(vec2(x,y)).r; w+=k; }
    c.r=mix(c.r,sum/w,${((SMOOTH + (SMOOTH_DARK - SMOOTH) * dark) * need).toFixed(3)}); return c; }
`;

const colorNoise = (need) => `//!HOOK CHROMA
//!BIND HOOKED
//!BIND LUMA
//!DESC neo color noise
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float l=LUMA_tex(HOOKED_pos).r; vec2 s=vec2(0.0); float w=0.0;
    for(int y=-3;y<=3;y++)for(int x=-3;x<=3;x++){ vec2 q=HOOKED_pos+HOOKED_pt*vec2(x,y)*1.5; vec2 v=HOOKED_tex(q).rg;
        float d=(LUMA_tex(q).r-l)/0.05, e=length(v-c.rg)/0.06; float k=exp(-d*d-e*e-float(x*x+y*y)*0.06); s+=k*v; w+=k; }
    c.rg=mix(c.rg,s/w,${need.toFixed(3)}); return c; }
`;

// ── Ripples ─────────────────────────────────────────────────────────────────
//
// Where the camera's pixels and the screen's nearly line up, rainbow stripes
// run over the picture (moire). They are in the color, wider than any noise,
// and the brightness does not follow them: so the color is averaged ever
// further out, over what the brightness shows as one surface.
const RIPPLE_STEPS = [2, 4, 8];
const RIPPLE_LIGHT = 0.07; // more of a step in brightness is another surface
const RIPPLE_COLOR = 0.1; // and so is more of a step in color
const ripples = (need) => RIPPLE_STEPS.map((step) => `//!HOOK CHROMA
//!BIND HOOKED
//!BIND LUMA
//!DESC neo ripples ${step}
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float l=LUMA_tex(HOOKED_pos).r; vec2 s=vec2(0.0); float w=0.0;
    for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){ vec2 q=HOOKED_pos+HOOKED_pt*vec2(x,y)*${step.toFixed(1)}; vec2 v=HOOKED_tex(q).rg;
        float d=(LUMA_tex(q).r-l)/${RIPPLE_LIGHT.toFixed(3)}, e=length(v-c.rg)/${RIPPLE_COLOR.toFixed(3)}; float k=exp(-d*d-e*e-float(x*x+y*y)*0.35); s+=k*v; w+=k; }
    c.rg=mix(c.rg,s/w,${need.toFixed(3)}); return c; }
`).join('');

// ── Steady light ────────────────────────────────────────────────────────────
//
// A filmed screen pulses: the camera and the projector run at slightly
// different rates. Each frame's brightness is held to that of the frames
// before it, kept in a texture of one pixel. The further off it is, the more
// it is the film's own change (a fade, a cut) and the faster it is followed,
// a cut at once: FFmpeg's deflicker averages over cuts, and got the frames
// around each up to twice too bright.
const PULSE = [0.05, 0.14]; // a pulse up to here; surely the film from there on
const FOLLOW = 0.1; // of a difference taken over with every frame, in a pulse
const steady = `//!TEXTURE NEOSTATE
//!SIZE 1 1
//!FORMAT rgba32f
//!STORAGE
00000000000000000000000000000000

//!HOOK MAIN
//!BIND HOOKED
//!SAVE NEOMEAN
//!WIDTH 32
//!HEIGHT 18
//!COMPONENTS 1
//!DESC neo brightness
vec4 hook(){ float s=0.0; for(int y=0;y<6;y++)for(int x=0;x<6;x++)
    s+=dot(HOOKED_tex(HOOKED_pos+(vec2(x,y)-2.5)/6.0/vec2(32.0,18.0)).rgb,${LUMA}); return vec4(s/36.0); }

//!HOOK MAIN
//!BIND NEOMEAN
//!BIND NEOSTATE
//!SAVE NEOGAIN
//!WIDTH 1
//!HEIGHT 1
//!COMPONENTS 1
//!COMPUTE 1 1
//!DESC neo steady light
void hook(){ float m=0.0; for(int y=0;y<18;y++)for(int x=0;x<32;x++) m+=texelFetch(NEOMEAN_raw,ivec2(x,y),0).r;
    m=max(m/576.0,0.002); float held=imageLoad(NEOSTATE,ivec2(0)).r;
    held=held>0.0?mix(held,m,mix(${FOLLOW},1.0,smoothstep(${PULSE.join(',')},abs(m/held-1.0)))):m; imageStore(NEOSTATE,ivec2(0),vec4(held)); imageStore(out_image,ivec2(0),vec4(held/m)); }

//!HOOK MAIN
//!BIND HOOKED
//!BIND NEOGAIN
//!DESC neo hold the light
vec4 hook(){ vec4 c=HOOKED_tex(HOOKED_pos); return vec4(clamp(c.rgb*texelFetch(NEOGAIN_raw,ivec2(0),0).r,0.0,1.0),c.a); }
`;

// ── The screen, straightened ────────────────────────────────────────────────

// The flat map that lays the unit square on four corners (projective).
function onto([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
    const dx = x0 - x1 + x2 - x3;
    const dy = y0 - y1 + y2 - y3;
    const over = (x1 - x2) * (y3 - y2) - (x3 - x2) * (y1 - y2);
    const g = (dx * (y3 - y2) - (x3 - x2) * dy) / over;
    const h = ((x1 - x2) * dy - dx * (y1 - y2)) / over;
    return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

const straighten = ({ corners }) => {
    const m = onto(corners).map((value) => value.toFixed(7));
    // Bicubic (Catmull-Rom): the picture is resampled here, once more than usual.
    return `//!HOOK MAIN
//!BIND HOOKED
//!DESC neo straighten the screen
vec4 w4(float t){ float a=t*t,b=a*t; return vec4(-0.5*b+a-0.5*t,1.5*b-2.5*a+1.0,-1.5*b+2.0*a+0.5*t,0.5*b-0.5*a); }
vec4 hook(){
    vec2 u=HOOKED_pos; vec3 q=vec3(${m[0]}*u.x+${m[1]}*u.y+${m[2]},${m[3]}*u.x+${m[4]}*u.y+${m[5]},${m[6]}*u.x+${m[7]}*u.y+1.0);
    vec2 p=q.xy/q.z*HOOKED_size-0.5, i=floor(p), f=p-i; vec4 wx=w4(f.x), wy=w4(f.y), s=vec4(0.0);
    for(int y=0;y<4;y++)for(int x=0;x<4;x++) s+=wx[x]*wy[y]*HOOKED_tex((i+vec2(x-1,y-1)+0.5)*HOOKED_pt);
    return clamp(s,0.0,1.0); }
`;
};

const colorCorrection = ({ black, white, gamma, saturation }) => `//!HOOK MAIN
//!BIND HOOKED
//!DESC neo color correction
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos);
    vec3 x=clamp((c.rgb-${vec3(black)})/${vec3(white.map((value, c) => value - black[c]))},0.0,1.35);
    x=pow(x,${vec3(gamma)}); float l=dot(x,${LUMA}); x=l+(x-l)*${saturation.toFixed(4)};
    x=mix(x,x*x*(3.0-2.0*x),0.05*step(x,vec3(1.0)));
    vec3 over=max(x-0.9,0.0); x=min(x,0.9)+over/(1.0+over*6.0);
    return vec4(clamp(x,0.0,1.0),c.a); }
`;

// One direction of a blur of the picture's brightness (the OUTPUT stage has
// brightness and color apart, brightness first).
function blur(name, source, size, vertical) {
    const step = size < 6 ? 1 : 2;
    const reach = [];
    for (let k = step; k <= Math.ceil(size * 2.4); k += step) reach.push(k);
    const weight = (k) => Math.exp(-(k * k) / (2 * size * size));
    const total = 1 + 2 * reach.reduce((sum, k) => sum + weight(k), 0);
    const at = `${source}_pos`;
    const taps = reach.map((k) => `s+=${(weight(k) / total).toFixed(6)}*(${source}_tex(${at}+${k}.0*d).r+${source}_tex(${at}-${k}.0*d).r);`).join('');
    return `//!HOOK OUTPUT
//!BIND ${source}
//!SAVE ${name}
//!COMPONENTS 1
//!DESC neo blur ${name}
vec4 hook(){vec2 d=${vertical ? `vec2(0.0,${source}_pt.y)` : `vec2(${source}_pt.x,0.0)`};float s=${(1 / total).toFixed(6)}*${source}_tex(${at}).r;${taps}return vec4(s);}
`;
}

// ── Taking the blur back out ────────────────────────────────────────────────
//
// The copy is a sharp picture blurred by a lens of about known strength
// (look.js). The sharp one is found step by step: blur the current guess the
// same way, compare with the copy, correct the guess by the difference. A few
// steps bring back what the blur left, not more; small differences are
// noise and stay out, large corrections are eased off, so edges keep a
// lens's smooth shape, and it is done at full size, on the picture's
// brightness: before enlarging, edges came out as little stairs.
const STEPS = 3;
const STEP = 1.0;
const LEFT = 1.0; // the softness of a sharp film, which stays
const NOISE = 0.006;
const HOLD = '4.0';
const DEBLUR = 1;
const SMOOTH = 0.55; // of the noise removed; the rest keeps skin and cloth from looking painted
const SMOOTH_DARK = 0.9; // in a copy that has to be made much brighter, noise with it
const DENOISE_DARK = 1.6; // times as much noise expected there

function lensBlur(name, source, sigma, vertical) {
    const reach = Math.min(16, Math.ceil(sigma * 2.5));
    const weights = Array.from({ length: reach + 1 }, (_, k) => Math.exp(-(k * k) / (2 * sigma * sigma)));
    const total = weights[0] + 2 * weights.slice(1).reduce((sum, value) => sum + value, 0);
    const taps = weights.slice(1).map((value, k) => `s+=${(value / total).toFixed(6)}*(${source}_texOff(${k + 1}.0*d).r+${source}_texOff(-${k + 1}.0*d).r);`).join('');
    return { total: weights[0] / total, taps, axis: vertical ? 'vec2(0.0,1.0)' : 'vec2(1.0,0.0)', name, source };
}

function deblur(softness, scale, need, dark) {
    const sigma = Math.sqrt(Math.max(0, softness * softness - LEFT * LEFT)) * scale;
    if (need === 0 || sigma < 0.8) return '';
    const passes = [`//!HOOK OUTPUT
//!BIND HOOKED
//!SAVE NEOX0
//!COMPONENTS 1
//!DESC neo guess
vec4 hook(){ return vec4(HOOKED_tex(HOOKED_pos).r); }
`];
    for (let i = 0; i < STEPS; i++) {
        const h = lensBlur('NEOH', `NEOX${i}`, sigma, false);
        const v = lensBlur('', 'NEOH', sigma, true);
        passes.push(`//!HOOK OUTPUT
//!BIND NEOX${i}
//!SAVE NEOH
//!COMPONENTS 1
//!DESC neo blur the guess
vec4 hook(){ vec2 d=${h.axis}; float s=${h.total.toFixed(6)}*NEOX${i}_tex(NEOX${i}_pos).r; ${h.taps} return vec4(s); }
`, `//!HOOK OUTPUT
//!BIND HOOKED
//!BIND NEOX${i}
//!BIND NEOH
//!SAVE NEOX${i + 1}
//!COMPONENTS 1
//!DESC neo correct the guess
vec4 hook(){ vec2 d=${v.axis}; float s=${v.total.toFixed(6)}*NEOH_tex(NEOH_pos).r; ${v.taps}
    float e=HOOKED_tex(HOOKED_pos).r-s, q=e*e; return vec4(NEOX${i}_tex(NEOX${i}_pos).r+${STEP.toFixed(2)}*e*q/(q+${((NOISE * (1 + 2 * dark)) ** 2).toFixed(9)})); }
`);
    }
    passes.push(`//!HOOK OUTPUT
//!BIND HOOKED
//!BIND NEOX${STEPS}
//!DESC neo deblurred
vec4 hook(){ vec4 c=HOOKED_tex(HOOKED_pos); float d=NEOX${STEPS}_tex(NEOX${STEPS}_pos).r-c.r;
    c.r=clamp(c.r+d/(1.0+abs(d)*${HOLD})*${(DEBLUR * need * (1 - 0.35 * dark)).toFixed(3)},0.0,1.0); return c; }
`);
    return passes.join('');
}

// ── The last touch, at 4K ───────────────────────────────────────────────────

const FINE = 1.8; // size of the finest detail to lift a little, in 4K pixels
const LIFT = 0.4;
const GRAIN = 0.011;
const finish = (need) => blur('NEOFA', 'HOOKED', FINE, false) + blur('NEOFB', 'NEOFA', FINE, true) + `//!HOOK OUTPUT
//!BIND HOOKED
//!BIND NEOFB
//!DESC neo fine detail and grain
float rnd(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float grain(vec2 p){ return rnd(p)+rnd(p+17.0)-1.0; }
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float x=c.r, e=x-NEOFB_tex(NEOFB_pos).r, q=e*e;
    float d=e*q/(q+0.00003)*${LIFT.toFixed(2)}/(1.0+abs(e)*14.0);
    vec2 t=vec2(float(frame%997)*13.0,float(frame%499)*29.0), p=HOOKED_pos*HOOKED_size/1.6; vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    float n=mix(mix(grain(i+t),grain(i+t+vec2(1.0,0.0)),f.x),mix(grain(i+t+vec2(0.0,1.0)),grain(i+t+vec2(1.0,1.0)),f.x),f.y);
    n*=${GRAIN.toFixed(4)}*(1.0-0.55*x)*smoothstep(0.02,0.14,x);
    c.r=clamp(x+(d+n)*${need.toFixed(3)},0.0,1.0); return c; }
`;

// Before the film has been looked at: some of everything, for a usual copy.
const UNKNOWN = { softness: 1.6, need: 0.6, width: 1920, height: 1080 };

// Nothing to correct: the film's own colors.
const plain = ({ black, white, gamma, saturation }) => saturation === 1 && black.every((value) => value === 0) && white.concat(gamma).every((value) => value === 1);

// How much brighter the copy is made, 0 (hardly) to 1 (over twice): its
// noise and compression blocks come up with the picture.
function darkness(grade) {
    if (!grade) return 0;
    const range = Math.max(...grade.white.map((white, c) => white - grade.black[c]));
    const lifted = 1 / range / (Math.min(...grade.gamma) || 1);
    return Math.min(1, Math.max(0, (lifted - 1.25) / 0.6));
}

function buildShader(grade, look) {
    const { softness, need, width, height } = look || UNKNOWN;
    // The filmed screen is only part of the picture, so it is enlarged more.
    const scale = look && look.screen ? Math.min(3840, 2160 * look.screen.aspect) / (width * (look.screen.corners[1][0] - look.screen.corners[0][0])) : scaleFor(width, height);
    const dark = Math.max(darkness(grade), (look && look.rough) || 0);
    return (need > 0 ? denoise(need, dark) + colorNoise(need) + ripples(need) : '')
        + (need > 0 ? steady : '')
        + (look && look.screen ? straighten(look.screen) : '')
        + (grade && !plain(grade) ? colorCorrection(grade) : '')
        + (need > 0 ? deblur(softness || UNKNOWN.softness, scale, need, dark) + finish(need) : '');
}

const toHex = (text) => Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');

// As large as fits a 4K screen, in the film's own shape; never smaller than it is.
const SCALE = 'max(1\\,min(3840/iw\\,2160/ih))';

// The steps compression leaves in smooth areas (skin, sky), evened out.
const DEBAND = ':deband=1:deband_iterations=2:deband_threshold=4:deband_radius=14:deband_grain=3';

/**
 * The player's `vf` for an enhanced video.
 *
 * @param {object | null} grade - from fitGrade, or null while it is not known
 * @param {object | null} look - from measure, likewise
 */
function buildFilter(grade, look) {
    // A straightened screen has a shape of its own.
    const even = (value) => Math.round(value / 2) * 2;
    const [w, h] = look && look.screen ?
        [even(Math.min(3840, 2160 * look.screen.aspect)), even(Math.min(2160, 3840 / look.screen.aspect))]
        :
        [`trunc(iw*${SCALE}/2)*2`, `trunc(ih*${SCALE}/2)*2`];
    const need = (look || UNKNOWN).need;
    const shader = buildShader(grade, look);
    // The first filter brings the frames back from the video decoder on the
    // graphics card: FFmpeg's filters cannot take them from there, and the
    // player would quietly go on with the plain picture.
    return 'format=fmt=yuv420p,lavfi=['
        + (need > 0 ? `hqdn3d=${[1.2, 1, 5, 5].map((value) => (value * need).toFixed(2)).join(':')},` : '')
        + `libplacebo=w=${w}:h=${h}:upscaler=ewa_lanczossharp:format=yuv420p10${need > 0 ? DEBAND : ''}`
        + (shader ? `:custom_shader_bin=${toHex(shader)}` : '')
        // The cut-out screen has a shape of its own, not the whole picture's.
        + (look && look.screen ? ',setsar=1' : '') + ']';
}

module.exports = { buildFilter, buildShader };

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

const LUMA = 'vec3(0.2126,0.7152,0.0722)';
const vec3 = (values) => `vec3(${values.map((value) => value.toFixed(5)).join(',')})`;

const DENOISE = 0.022;
const denoise = `//!HOOK LUMA
//!BIND HOOKED
//!DESC neo denoise
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float sum=c.r,w=1.0; float p[9]; int n=0;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++) p[n++]=HOOKED_texOff(vec2(i,j)).r;
    for(int y=-3;y<=3;y++)for(int x=-3;x<=3;x++){ if(x==0&&y==0)continue; float d=0.0; n=0;
        for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){ float e=HOOKED_texOff(vec2(x+i,y+j)).r-p[n++]; d+=e*e; }
        float k=exp(-d/${(9 * DENOISE * DENOISE).toFixed(8)}); sum+=k*HOOKED_texOff(vec2(x,y)).r; w+=k; }
    c.r=mix(c.r,sum/w,0.85); return c; }
`;

const colorNoise = `//!HOOK CHROMA
//!BIND HOOKED
//!BIND LUMA
//!DESC neo color noise
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float l=LUMA_tex(HOOKED_pos).r; vec2 s=vec2(0.0); float w=0.0;
    for(int y=-3;y<=3;y++)for(int x=-3;x<=3;x++){ vec2 q=HOOKED_pos+HOOKED_pt*vec2(x,y)*1.5; vec2 v=HOOKED_tex(q).rg;
        float d=(LUMA_tex(q).r-l)/0.05, e=length(v-c.rg)/0.06; float k=exp(-d*d-e*e-float(x*x+y*y)*0.06); s+=k*v; w+=k; }
    c.rg=s/w; return c; }
`;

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

const SIZES = [1.6, 3.6, 11]; // of detail, in 4K pixels
const DETAIL = [2.4, 2.2, 0.3]; // how much of each to add
const NOISE = 0.012; // differences up to about this are noise
const HOLD = 0.05; // ...and well above this held back
const GRAIN = 0.01;
const detail = SIZES.map((size, i) => blur(`NEO${i}A`, 'HOOKED', size, false) + blur(`NEO${i}B`, `NEO${i}A`, size, true)).join('') + `//!HOOK OUTPUT
//!BIND HOOKED
//!BIND NEO0B
//!BIND NEO1B
//!BIND NEO2B
//!DESC neo detail and grain
float core(float d){ float q=d*d; return d*q/(q+${(NOISE * NOISE).toFixed(8)}); }
float soft(float d){ return d/(1.0+abs(d)*${(1 / (HOLD * 4)).toFixed(3)}); }
float rnd(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec4 hook(){
    vec4 c=HOOKED_tex(HOOKED_pos); float x=c.r, a=NEO0B_tex(NEO0B_pos).r, b=NEO1B_tex(NEO1B_pos).r, e=NEO2B_tex(NEO2B_pos).r;
    float d=soft(core(x-a)*${DETAIL[0].toFixed(3)}+core(a-b)*${DETAIL[1].toFixed(3)})+(b-e)*${DETAIL[2].toFixed(3)};
    vec2 px=floor(HOOKED_pos*HOOKED_size)+vec2(float(frame%997)*13.0,float(frame%499)*29.0);
    float n=(rnd(px)+rnd(px+17.0)+rnd(px+vec2(1.0,0.0))-1.5)*${GRAIN.toFixed(4)}*(1.0-0.6*x)*smoothstep(0.0,0.08,x+0.02);
    c.r=clamp(x+d+n,0.0,1.0); return c; }
`;

const buildShader = (grade) => denoise + colorNoise + (grade ? colorCorrection(grade) : '') + detail;

const toHex = (text) => Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');

// As large as fits a 4K screen, in the film's own shape; never smaller than it is.
const SCALE = 'max(1\\,min(3840/iw\\,2160/ih))';

/**
 * The player's `vf` for an enhanced video.
 *
 * @param {object | null} grade - from fitGrade, or null while it is not known
 */
function buildFilter(grade) {
    // The first filter brings the frames back from the video decoder on the
    // graphics card: FFmpeg's filters cannot take them from there, and the
    // player would quietly go on with the plain picture.
    return 'format=fmt=yuv420p,lavfi=[hqdn3d=1.2:1:5:5,'
        + `libplacebo=w=trunc(iw*${SCALE}/2)*2:h=trunc(ih*${SCALE}/2)*2:upscaler=ewa_lanczossharp:format=yuv420p10`
        + `:custom_shader_bin=${toHex(buildShader(grade))}]`;
}

module.exports = { buildFilter, buildShader };

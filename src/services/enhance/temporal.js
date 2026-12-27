// Noise, averaged out over time. What a spot of the film looked like in the
// frames before is known; noise is different each time, so their mean is the
// film. Things move, and so does a camera held by hand: each block of the
// picture is looked for in the cleaned frame before it, each pixel then takes
// the closest match around there, and only as far as its surroundings match.
// Nothing is made up and nothing smears: where there is no match, as after a
// cut, the pixel stays as it is.
//
// How much of a difference is noise is measured too: copies differ widely, and
// in each the dark has more of it than the light. For eight levels of
// brightness it is taken from the calmest parts of the picture, in two ways,
// the lower one counts: how much they change from frame to frame, leaving out
// what the compression only copied, noise and all, and how rough they are.

const BLOCK = 8; // at half size
const REACH = 6; // likewise: 12 pixels from one frame to the next
const MOST = 0.9; // of the frame before, where it matches: a mean over some 10 frames
const LEVELS = 8; // of brightness, closer together in the dark
const CALM = 0.5; // of the picture: standing still, or followed exactly; smooth
const COPIED = 3; // steps of 64: hardly any change
const ROUGH = 1.5; // between two frames, compared with within one
const LEAST_NOISE = 0.004;
const MOST_NOISE = 0.07; // more is another scene
const LEARN = 0.12; // with every frame
const [SURE, NOT] = [2, 3.5]; // times the noise: the same thing up to here; another one from there on
const PATCH = 2; // pixels to each side that are compared

/**
 * @param {{ width: number, height: number }} video
 * @param {number} need - 0 to 1
 */
// The noise at a brightness, for any shader that binds NEONOISE.
const NOISE_AT = `float noiseAt(float l){ float t=clamp(sqrt(max(l,0.0))*${LEVELS}.0-0.5,0.0,${LEVELS - 1}.0); int i=int(t);
    return max(mix(imageLoad(NEONOISE,ivec2(i,0)).r,imageLoad(NEONOISE,ivec2(min(i+1,${LEVELS - 1}),0)).r,t-float(i)),${LEAST_NOISE.toFixed(4)}); }`;

function overTime({ width, height }, need) {
    const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
    // Every other pixel, like a chessboard: as good, for half the work.
    const size = ((2 * PATCH + 1) ** 2 + 1) / 2;
    return `//!TEXTURE NEOPAST
//!SIZE ${width} ${height}
//!FORMAT r16f
//!STORAGE

//!TEXTURE NEONOISE
//!SIZE ${LEVELS} 1
//!FORMAT r32f
//!STORAGE
${'0'.repeat(LEVELS * 8)}

//!HOOK LUMA
//!BIND HOOKED
//!BIND NEOPAST
//!SAVE NEOHALF
//!WIDTH ${w}
//!HEIGHT ${h}
//!COMPONENTS 2
//!DESC neo now and before
vec4 hook(){ ivec2 p=ivec2(HOOKED_pos*vec2(${w}.0,${h}.0))*2;
    return vec4(HOOKED_tex((vec2(p)+1.0)*HOOKED_pt).r,(imageLoad(NEOPAST,p).r+imageLoad(NEOPAST,p+ivec2(1,0)).r+imageLoad(NEOPAST,p+ivec2(0,1)).r+imageLoad(NEOPAST,p+1).r)*0.25,0.0,1.0); }

//!HOOK LUMA
//!BIND NEOHALF
//!SAVE NEOMOVE
//!WIDTH ${Math.ceil(w / BLOCK)}
//!HEIGHT ${Math.ceil(h / BLOCK)}
//!COMPONENTS 2
//!DESC neo where from
vec4 hook(){ ivec2 b=ivec2(NEOHALF_pos*vec2(${Math.ceil(w / BLOCK)}.0,${Math.ceil(h / BLOCK)}.0))*${BLOCK}, best=ivec2(0); float least=1e9, now[${BLOCK * BLOCK}]; ivec2 end=ivec2(NEOHALF_size)-1;
    for(int y=0;y<${BLOCK};y++)for(int x=0;x<${BLOCK};x++) now[y*${BLOCK}+x]=texelFetch(NEOHALF_raw,min(b+ivec2(x,y),end),0).r;
    for(int j=-${REACH};j<=${REACH};j++)for(int i=-${REACH};i<=${REACH};i++){ float s=0.006*length(vec2(i,j));
        for(int y=0;y<${BLOCK};y++)for(int x=y&1;x<${BLOCK};x+=2) s+=abs(now[y*${BLOCK}+x]-texelFetch(NEOHALF_raw,clamp(b+ivec2(x+i,y+j),ivec2(0),end),0).g);
        if(s<least){ least=s; best=ivec2(i,j); } }
    return vec4(vec2(best)*2.0/64.0+0.5,0.0,1.0); }

//!HOOK LUMA
//!BIND HOOKED
//!BIND NEOPAST
//!BIND NEOMOVE
//!SAVE NEOMATCH
//!COMPONENTS 4
//!DESC neo the same spot before
vec4 hook(){ ivec2 p=ivec2(HOOKED_pos*HOOKED_size), end=ivec2(HOOKED_size)-1; ivec2 m=ivec2(round((texelFetch(NEOMOVE_raw,p/${BLOCK * 2},0).rg-0.5)*64.0));
    float now[${size}]; int n=0; for(int y=-${PATCH};y<=${PATCH};y++)for(int x=-${PATCH}+(y&1);x<=${PATCH};x+=2) now[n++]=texelFetch(HOOKED_raw,clamp(p+ivec2(x,y),ivec2(0),end),0).r*HOOKED_mul;
    float least=1e9, found=0.0; for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){ float d=(i==0&&j==0)?0.0:0.00002; n=0; ivec2 q=p+m+ivec2(i,j);
        for(int y=-${PATCH};y<=${PATCH};y++)for(int x=-${PATCH}+(y&1);x<=${PATCH};x+=2){ float e=now[n++]-imageLoad(NEOPAST,clamp(q+ivec2(x,y),ivec2(0),end)).r; d+=e*e/${size}.0; }
        if(d<least){ least=d; found=imageLoad(NEOPAST,clamp(q,ivec2(0),end)).r; } }
    float mean=0.0, rough=0.0; for(n=0;n<${size};n++) mean+=now[n]/${size}.0; for(n=0;n<${size};n++) rough+=(now[n]-mean)*(now[n]-mean)/${size}.0;
    return vec4(found,sqrt(least),sqrt(rough),mean); }

//!HOOK LUMA
//!BIND HOOKED
//!BIND NEOMATCH
//!BIND NEONOISE
//!SAVE NEOLEARNT
//!WIDTH 1
//!HEIGHT 1
//!COMPONENTS 1
//!COMPUTE 1 1
//!DESC neo how much noise
float calm(uint seen[${LEVELS * 128}], int from, uint all){ if(all<60u) return -1.0; float n=float(all)*${CALM}; int i=0; while(i<63&&n>float(seen[from+i])){ n-=float(seen[from+i]); i++; }
    return i>=62?-1.0:(float(i)+n/max(float(seen[from+i]),1.0))/64.0*${MOST_NOISE.toFixed(3)}; }
void hook(){ uint seen[${LEVELS * 128}], moved[${LEVELS}], all[${LEVELS}]; for(int i=0;i<${LEVELS * 128};i++) seen[i]=0u; for(int i=0;i<${LEVELS};i++){ moved[i]=0u; all[i]=0u; }
    for(int y=0;y<54;y++)for(int x=0;x<96;x++){ vec2 p=(vec2(x,y)+0.5)/vec2(96.0,54.0); vec4 m=texelFetch(NEOMATCH_raw,ivec2(p*NEOMATCH_size),0);
        int l=clamp(int(sqrt(max(m.a,0.0))*${LEVELS}.0),0,${LEVELS - 1}); ivec2 b=clamp(ivec2(m.gb*vec2(1.0,${ROUGH.toFixed(1)})/${MOST_NOISE.toFixed(3)}*64.0),0,63);
        if(b.x>=${COPIED}){ seen[l*128+b.x]++; moved[l]++; } seen[l*128+64+b.y]++; all[l]++; }
    for(int l=0;l<${LEVELS};l++){ float between=calm(seen,l*128,moved[l]), within=calm(seen,l*128+64,all[l]), now=between<0.0?within:(within<0.0?between:min(between,within)), held=imageLoad(NEONOISE,ivec2(l,0)).r;
        if(now<0.0) continue;
        imageStore(NEONOISE,ivec2(l,0),vec4(held>0.0?mix(held,min(now,held*2.0),${LEARN.toFixed(2)}):now)); }
    imageStore(out_image,ivec2(0),vec4(0.0)); }

//!HOOK LUMA
//!BIND HOOKED
//!BIND NEOPAST
//!BIND NEOMATCH
//!BIND NEONOISE
//!BIND NEOLEARNT
//!COMPUTE 16 16
//!DESC neo mean over time
${NOISE_AT}
void hook(){ ivec2 p=ivec2(gl_GlobalInvocationID.xy); vec4 c=vec4(texelFetch(HOOKED_raw,p,0).r*HOOKED_mul,0.0,0.0,1.0); vec4 m=texelFetch(NEOMATCH_raw,p,0);
    c.r=mix(c.r,m.r,${(MOST * need).toFixed(3)}*(1.0-smoothstep(${SURE.toFixed(2)},${NOT.toFixed(2)},m.g/noiseAt(m.a)))); imageStore(NEOPAST,p,vec4(c.r)); imageStore(out_image,p,c); }
`;
}

module.exports = { overTime, NOISE_AT, LEAST_NOISE };

/* The planet, rebuilt from separate pieces (scene-rebuild):
     terrain   public/models/terrain/terrain.glb   the ground, built in code from the land data (scripts/build_terrain.mjs)
     cabin     public/models/hero/cabin.glb        split out of the old fused model, placed by cabin.json
     props     public/models/<category>/<id>.glb   every tree, rock, bush, fern, flower, mushroom, stump, log: its own model,
                                                   instanced where scripts/build_scene.mjs says (public/models/scene.json)
   Nothing here knows about the game: world.js gives it the land (ground, lakeAt) and takes back meshes and a few knobs.

   SETTINGS at the top are the ones worth tweaking.                                                                      */
import * as THREE from 'three';
import { makeLoader, MODELS, loadTexture } from './loaders.js';

export const KIT = {
  lodNear: 6, lodMid: 13,            // metres from the focus (the camp, or the walker): LOD0 inside, LOD1, then LOD2
  lodEye: 7.5,                        // …and LOD0 also this near the point of the ground under the title camera (the foreground trees)
  smallLod: .34,                      // instances smaller than this (metres) always use the lightest level
  plantFar: 21,                       // plants further than this from the focus are not drawn (they are behind the planet)
  sway: { tree: .014, plant: .02 },   // wind: how far a tip moves, as a share of the asset's height
  lift: .11,                          // everything keeps this much of its own colour in any light (the old model did the same)
  sky: [.3, .4, .78, .38],             // pass 6: the moon's light from the sky on everything away from the fire: colour, strength (SKY_GLSL)
  contact: .5,                        // darkness of the soft shadow under big things
  tint: {                             // per-asset colour correction, so that 22 separately generated models sit in one palette
    tree_pine_dark_A: [.9, .97, .76], tree_pine_dark_B: [.84, .95, .74], tree_pine_dark_C: [.86, .96, .76],      // deep blue-green, not cyan, under the blue night light
    rock_boulder_A: [.7, .68, .7], rock_boulder_B: [1.02, .99, 1.16], rock_boulder_C: [1.02, .99, 1.16], rock_medium_A: [.98, .97, 1.12], rock_medium_B: [.98, .97, 1.12],
    stone_pond_A: [1.3, 1.24, 1.16], pebbles_A: [1.05, 1.0, 1.0], tree_conifer_warm_A: [.6, .47, .4], tree_conifer_warm_B: [.98, .9, .82], tree_conifer_warm_C: [.6, .42, .25],      // amber-brown in the firelight (they came back bright orange and yellow) log_fallen_A: [1.15, 1.0, .82],
  },
};

/* pass 6: the real firs (buildKit, scripts/build_firs.mjs): the needles' colour (multiplies the photo: a dark night green), the bark's, the sprays' cut-out edge */
export const FIRS = { twig: [.36, .46, .37], bark: [.64, .6, .58], cut: .42, width: .72, camp: { old_fir_05: .45 } };      // width: the camp firs' crowns against the old ones' widest reach (camp: per fir; 05 stands right in front of the title camera: slim, so the pond stays in view)
const V = (x, y, z) => new THREE.Vector3(x, y, z);
let rs = 1234567; const rnd = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; };

/* a small tiling noise picture (four different noises in its four channels): the ground's painted look comes from it */
function noiseTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  for (let ch = 0; ch < 4; ch++) {
    const oct = [[8, .6], [16, .28], [32, .12]].map(([p, w]) => { const g = new Float32Array(p * p); for (let i = 0; i < g.length; i++) g[i] = rnd(); return { p, w, g }; });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let v = 0;
      for (const { p, w, g } of oct) {
        const fx = x / size * p, fy = y / size * p, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const a = g[(y0 % p) * p + (x0 % p)], b = g[(y0 % p) * p + ((x0 + 1) % p)], c = g[((y0 + 1) % p) * p + (x0 % p)], d = g[((y0 + 1) % p) * p + ((x0 + 1) % p)];
        v += w * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
      data[(y * size + x) * 4 + ch] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

/* ---------- crisp surfaces: real photographed detail on everything (texture pass) ----------
   Why it was soft: the old firs and the cabin were cut out of one 4096 px atlas (about 48 texels a metre, in hundreds of
   tiny charts), the ground's paint is about 68 texels a metre, and the generated models carry 1024 px maps of mostly
   flat colour. Seen from a metre away, one texel covers 10-20 pixels: a smear, whatever the compression.
   Over them, one real photo texture per kind of surface (Poly Haven, CC0: credits.txt), tiled in metres, is laid on by
   biplanar mapping (the two best of the three axis projections, in the model's own frame: no UVs, no seams, bark and
   wood grain run up the trunk and the planks). It adds the real surface's relief (its normal map) and its fine light
   and shade, as a ratio, so the painted colours keep their hue. One packed JPEG per surface (scripts/pack_detail.py):
   R, G = normal X, Y; B = light and shade (0.5 = none). Mipmapped with full anisotropy: far away it averages out to
   nothing instead of shimmering. Two to four extra texture reads per pixel.
   DETAIL: tile = metres one repeat covers, nrm = how much relief, shade = how much light and shade, oct = a second,
   3.7 times larger layer of the same photo (what still reads from a few metres away, and no visible repeats); far =
   what is left of it all at 45 m and beyond. Other materials (world.js) can use it with crispen(material, options). */
export const DETAIL = {
  bark:    { tile: .9, nrm: 1.3, shade: .85, oct: .6 },      // Pine Bark            trunks, the bark of logs and the stump
  needles: { tile: .55, nrm: 1.3, shade: .95, oct: .7 },     // Forest Ground 03     (pine needles) the firs' branches
  rock:    { tile: 1.3, nrm: 1.1, shade: .7, oct: .55 },     // Mossy Rock           boulders, stones, the cabin's slate roof
  wood:    { tile: .55, nrm: 1.2, shade: .7, oct: .5 },      // Fine Grained Wood    the cabin's planks, split and cut wood
  grass:   { tile: 1.0, nrm: 1.0, shade: .7, oct: .6 },      // Forest Ground 01     (grass, twigs) the lawn
  soil:    { tile: 1.4, nrm: 1.0, shade: .7, oct: .6 },      // Forest Ground 04     paths, banks, the lake bed
  leaves:  { tile: .7, nrm: .9, shade: .65, oct: .5 },       // Leafy Grass          bushes, ferns, flowers
  planks:  { tile: 2.0, nrm: .8, shade: .3, oct: 0 },      // Old Planks 02        pass 6: the cabin's boards (and planks_col, the same photo)
  far: .6,
};
const DETAIL_URL = new URL('../../../public/textures/detail/', import.meta.url).href;
const detailTex = {}; let detailAniso = 8, detailLite = false;      // lite (phones): the larger layer is left out (half the reads)
/* each photo is one shared uniform: a neutral grey pixel (no effect) until the JPEG has arrived, so nothing waits for it */
function detailUniform(name, srgb = false) {
  if (detailTex[name]) return detailTex[name];
  const n = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); n.needsUpdate = true;
  const u = detailTex[name] = { value: n }, url = DETAIL_URL + name + '.jpg';
  const done = (img) => {
    const t = new THREE.Texture(img); t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = detailAniso; t.needsUpdate = true;
    u.value = t;
  };
  const viaImage = () => new THREE.ImageLoader().load(url, done, undefined, () => console.warn('detail texture', name));
  if (typeof createImageBitmap === 'function') {                     // decoded off the main thread where it can be
    fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then((b) => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })).then(done).catch(viaImage);
  } else viaImage();
  return u;
}
const DETAIL_GLSL = `
  vec3 dP, dPx, dPy, dQ0p, dQ1p; int dMa, dMe; vec2 dW; float dShade = 0.;
  vec2 dSel(vec3 v, int a) { return a == 0 ? v.zy : a == 1 ? v.xz : v.xy; }
  float dAx(vec3 v, int a) { return a == 0 ? v.x : a == 1 ? v.y : v.z; }
  /* p: where, in metres, in the frame the photo is laid in; n: the surface's normal in that frame; nv: the view-space normal */
  void dBeginP(vec3 p, vec3 n) {                       // where (enough for colour)
    dP = p; dPx = dFdx(p); dPy = dFdy(p);
    vec3 a = abs(n);
    dMa = a.x >= a.y && a.x >= a.z ? 0 : a.y >= a.z ? 1 : 2;
    int mi = a.x < a.y && a.x < a.z ? 0 : a.y < a.z ? 1 : 2; dMe = 3 - dMa - mi;
    dW = clamp((vec2(dAx(a, dMa), dAx(a, dMe)) - .5) * 2., 0., 1.); dW *= dW; dW /= dW.x + dW.y + 1e-6;
  }
  void dBeginN(vec3 nv, vec3 eye) { vec3 q0 = dFdx(eye), q1 = dFdy(eye); dQ1p = cross(q1, nv); dQ0p = cross(nv, q0); }      // …and the frame for relief
  void dBegin(vec3 p, vec3 n, vec3 nv, vec3 eye) { dBeginP(p, n); dBeginN(nv, eye); }
  /* a photo's own colour (an sRGB texture: linear here), the same two projections; k = repeats per metre */
  vec3 dCol(sampler2D t, float k) {
    vec3 r = textureGrad(t, dSel(dP, dMa) * k, dSel(dPx, dMa) * k, dSel(dPy, dMa) * k).rgb * dW.x;
    if (dW.y > .02) r += textureGrad(t, dSel(dP, dMe) * k, dSel(dPx, dMe) * k, dSel(dPy, dMe) * k).rgb * dW.y;
    return r;
  }
  /* …with a 3.7 times larger copy of it varying its brightness, so the repeats don't show (the photos' mean luminance is .18) */
  vec3 dCol2(sampler2D t, float k, float vary) { return dCol(t, k) * mix(1., dot(dCol(t, k * .27), vec3(.2126, .7152, .0722)) / .18, vary); }
  /* one projection: the photo's normal turned into view space by the frame its own coordinates make on screen */
  vec4 dProj(sampler2D t, vec2 uv, vec2 gx, vec2 gy) {
    vec3 s = textureGrad(t, uv, gx, gy).rgb;
    vec3 T = dQ1p * gx.x + dQ0p * gy.x, B = dQ1p * gx.y + dQ0p * gy.y;
    float det = max(dot(T, T), dot(B, B)); float sc = det > 0. ? inversesqrt(det) : 0.;
    return vec4((T * (s.r * 2. - 1.) + B * (s.g * 2. - 1.)) * sc, s.b * 2. - 1.);
  }
  /* xyz: view-space normal offset, w: light and shade (-1..1); k = repeats per metre */
  vec4 dTex(sampler2D t, float k) {
    vec4 r = dProj(t, dSel(dP, dMa) * k, dSel(dPx, dMa) * k, dSel(dPy, dMa) * k) * dW.x;
    if (dW.y > .02) r += dProj(t, dSel(dP, dMe) * k, dSel(dPx, dMe) * k, dSel(dPy, dMe) * k) * dW.y;      // facing one axis: one read
    return r;
  }
  /* a DETAIL entry as (repeats per metre, relief, shade, larger layer): both layers, weighted. A layer whose photo
     texels are much smaller than a pixel (far away) would only read its own blurred average: it is left out. */
  vec4 dLayer(sampler2D t, vec4 u) {
    float px = 1024. * u.x * sqrt(min(dot(dPx, dPx), dot(dPy, dPy)));          // photo texels per pixel, fine layer
    float kf = 1. - smoothstep(4., 8., px), kc = u.w * (1. - smoothstep(4., 8., px * .27));
    vec4 r = vec4(0.);
    if (kf > 0.) r += dTex(t, u.x) * kf;
    if (kc > 0.) r += dTex(t, u.x * .27) * kc;
    return r * vec4(u.yyy, u.z);
  }
  float dFade() { return mix(1., uDM.w, smoothstep(10., 45., length(vViewPosition))); }
`;
/* which share of a surface takes the second photo (b), from its painted colour dC */
const DETAIL_MASK = {
  brown: 'dC.r / (dC.g + .004)',                                    // reddish brown against green: the firs' bark
  blue: 'dC.b / (dC.r + .004)',                                     // blue-grey slate against warm planks: the cabin
  light: 'dot(dC, vec3(.2126, .7152, .0722))',                      // light cut wood against dark bark: logs, stump
  grey: '1. - (max(dC.r, max(dC.g, dC.b)) - min(dC.r, min(dC.g, dC.b))) / (max(dC.r, max(dC.g, dC.b)) + .004)',   // low saturation: the generated conifers' trunks
};
/* crispen(material, { a, b, mask, lo, hi, tile, strength, shade, oct, scale, frame, grain, col })
     a, b      DETAIL names (either may be null); mask: a DETAIL_MASK name; b covers smoothstep(lo, hi, mask) of the surface
     tile      multiplies every tile size; strength multiplies relief and shade; oct overrides the larger layer's weight
     scale     metres per model unit (a scaled model)
     frame     a Matrix3 that turns the model's coordinates so that its "up" is +Y (the grain runs along it)
     grain     'level': the grain runs level instead of up (walls of horizontal logs or boards)
     col       pass 5: a photo's own colour (DETAIL_COL name) replaces the painted one, laid like `a`, keeping the model's
               brightness (its shading, its cracks) and its moss; shade = multiplier of `a`'s light and shade (the colour
               photo already has it). Pass 6: only the model's broad light and shade is kept (its map blurred by colBias
               mip levels: no smeared or stretched detail of its own); colMode 'tint' keeps its broad colour too (the
               photo then gives the detail and the variation); colTile = metres of the photo; not where `b` is
   Works on any MeshStandardMaterial with or without its own onBeforeCompile (it is kept, and runs first); instanced
   models get each instance's scale and a different patch of the photo. Returns the material. */
const MAT3 = new THREE.Matrix3(), LEVEL = new THREE.Matrix3().makeRotation(Math.PI / 2), crispU = new WeakMap(), key0 = (o) => [o.a, o.b, o.mask, o.col, o.colMode, o.colBias].join(',');
export function crispen(mat, o = {}) {
  if (!mat || crispU.has(mat)) return mat;
  const A = o.a && DETAIL[o.a], B = o.b && DETAIL[o.b]; if (!A && !B) return mat;
  const k = o.strength ?? 1, tile = o.tile ?? 1;
  const v4 = (D) => new THREE.Vector4(1 / (D.tile * tile), D.nrm * k, D.shade * k * (o.shade ?? 1), detailLite ? 0 : o.oct ?? D.oct ?? 0);
  const C = o.col && (A || B) ? (A || B) : null;
  const un = { uDM: { value: new THREE.Vector4(o.lo ?? 1, o.hi ?? 1.5, 0, DETAIL.far) }, uDF: { value: (o.frame || MAT3).clone().premultiply(o.grain === 'level' ? LEVEL : MAT3) }, uDS: { value: o.scale ?? 1 } };
  if (A) Object.assign(un, { tDA: detailUniform(o.a), uDA: { value: v4(A) } });
  if (B) Object.assign(un, { tDB: detailUniform(o.b), uDB: { value: v4(B) } });
  if (C) Object.assign(un, { tDC: detailUniform(o.col, true), uDC: { value: new THREE.Vector4(o.colK ?? 1, 1 / (o.colTile ?? C.tile * tile), detailLite || o.colTile ? 0 : .4, 0) } });
  mat.userData.crisp = key0(o); crispU.set(mat, un);            // (a plain string in userData: a cloned material copies it as JSON)
  const mask = o.mask && DETAIL_MASK[o.mask] ? `smoothstep(uDM.x, uDM.y, ${DETAIL_MASK[o.mask]})` : A ? '0.' : '1.';
  const key = key0(o);
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  const prevSrc = prevKey === THREE.Material.prototype.customProgramCacheKey ? prev.toString() : null;
  mat.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    Object.assign(sh.uniforms, un);
    sh.vertexShader = 'uniform mat3 uDF; uniform float uDS;\nvarying vec3 vDp, vDn;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vDp = uDF * (position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)) * uDS) + fract(instanceMatrix[3].xyz * .173) * 7.;
      #else
        vDp = uDF * (position * uDS);
      #endif
      vDn = uDF * objectNormal;`);
    sh.fragmentShader = `uniform vec4 uDM${A ? ', uDA' : ''}${B ? ', uDB' : ''}${C ? ', uDC' : ''};${A ? ' uniform sampler2D tDA;' : ''}${B ? ' uniform sampler2D tDB;' : ''}${C ? ' uniform sampler2D tDC;' : ''}\nvarying vec3 vDp, vDn;\n`
      + sh.fragmentShader.replace('void main() {', DETAIL_GLSL + '\nvoid main() {').replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      {
        #ifdef USE_MAP
          vec3 dC = sampledDiffuseColor.rgb;
        #else
          vec3 dC = diffuseColor.rgb;
        #endif
        dBegin(vDp, normalize(vDn), normal, -vViewPosition);
        float dm = ${mask}; vec4 dd = vec4(0.);
        ${C ? `{ vec3 dLow = diffuseColor.rgb;                                                       // the model's own broad light and colour
          #ifdef USE_MAP
            dLow *= clamp(texture2D(map, vMapUv, ${(o.colBias ?? 3.5).toFixed(1)}).rgb / max(sampledDiffuseColor.rgb, vec3(.015)), 0., 4.);
          #endif
          float moss = smoothstep(.12, .32, (dC.g - max(dC.r, dC.b)) / (dot(dC, vec3(.2126, .7152, .0722)) + .02));      // its moss stays
          vec3 dPh = dCol2(tDC, uDC.y, uDC.z) / .18;
          diffuseColor.rgb = mix(diffuseColor.rgb, ${o.colMode === 'tint' ? 'dPh * dLow' : 'dPh * dot(dLow, vec3(.2126, .7152, .0722))'}, uDC.x * (1. - moss) * (1. - dm)); }` : ''}
        ${A ? 'if (dm < .995) dd += (1. - dm) * dLayer(tDA, uDA);' : ''}
        ${B ? 'if (dm > .005) dd += dm * dLayer(tDB, uDB);' : ''}
        float df = dFade();
        normal = normalize(normal + dd.xyz * df);
        dShade = dd.w * df; diffuseColor.rgb *= max(0., 1. + dShade);
      }`).replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= max(0., 1. + dShade);');      // a self-lit map (the house) shows it too
  };
  mat.customProgramCacheKey = function () { return (prevSrc ?? prevKey.call(this)) + '|crisp:' + key; };
  mat.needsUpdate = true;
  return mat;
}
/* a frame whose +Y is `up` (for models standing on the round planet in world coordinates) */
function upFrame(up) { return new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(up.clone().normalize(), V(0, 1, 0)))); }

/* ---------- the ground ---------- */
/* pass 5: the lawn is a real photo of grassy ground (Poly Haven "Forest Ground 01", the same photo and tile as the grass
   relief, so the two line up), darkened to a natural night green, wherever the land data says lawn. tint: its colour
   (linear multipliers of the photo, whose mean is a light olive); vary: how much a 3.7 times larger copy varies it. */
export const LAWN = { tint: [.1, .3, .18], vary: .3, soil: [.42, .4, .4], rock: [.6, .62, .68] };      // pass 6: soil and rock: the colours of the paths' and the rocky slopes' photos
function terrainMaterial(U) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .96, metalness: 0 });
  /* texture pass: the real ground under the paint — grass where the paint is lawn, forest soil where it is earth, rock on
     the rocks, soil faintly under the water (world space; DETAIL above) */
  const dv = (D) => ({ value: new THREE.Vector4(1 / D.tile, D.nrm, D.shade, detailLite ? 0 : D.oct || 0) });
  const DU = { tDGr: detailUniform('grass'), tDSo: detailUniform('soil'), tDRo: detailUniform('rock'), uDGr: dv(DETAIL.grass), uDSo: dv(DETAIL.soil), uDRo: dv(DETAIL.rock), uDM: { value: new THREE.Vector4(0, 0, 0, DETAIL.far) },
    tLawn: detailUniform('lawn', true), uLawn: { value: new THREE.Vector4(1 / DETAIL.grass.tile, detailLite ? 0 : LAWN.vary, 0, 0) }, uLawnTint: { value: new THREE.Vector3(...LAWN.tint) },
    tSoilC: detailUniform('soil_col', true), uSoil: { value: new THREE.Vector4(1 / DETAIL.soil.tile, detailLite ? 0 : .3, 0, 0) }, uSoilTint: { value: new THREE.Vector3(...LAWN.soil) },
    tRockC: detailUniform('rock_col', true), uRockC: { value: new THREE.Vector4(1 / DETAIL.rock.tile, detailLite ? 0 : .35, 0, 0) }, uRockTint: { value: new THREE.Vector3(...LAWN.rock) } };
  U.lawnTint = DU.uLawnTint;
  m.userData.crisp = 'terrain';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uNoise: U.noise, uTime: U.time, uLift: U.lift, uFire: U.fire, uWater: U.water, uGround: U.ground, uHasGround: U.hasGround, uSky: U.sky }, DU);
    sh.vertexShader = 'attribute vec4 aSplat; attribute vec2 aShore; varying vec4 vSplat; varying vec2 vShore; varying vec3 vWp, vWn;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSplat = aSplat; vShore = aShore; vWp = (modelMatrix * vec4(transformed, 1.)).xyz; vWn = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = `varying vec4 vSplat; varying vec2 vShore; varying vec3 vWp, vWn; uniform sampler2D uNoise, uGround; uniform float uTime, uLift, uWater, uHasGround; uniform vec4 uFire, uSky;
      uniform sampler2D tDGr, tDSo, tDRo, tLawn, tSoilC, tRockC; uniform vec4 uDGr, uDSo, uDRo, uDM, uLawn, uSoil, uRockC; uniform vec3 uLawnTint, uSoilTint, uRockTint;
      /* scene-rebuild pass 2: the old ground's own paint, baked into one map (scripts/bake_ground.mjs): u round the planet, v from +X to -X — the land grid's mapping, so the camp sits on its equator. Sampled with continuous derivatives across the u seam. */
      vec4 groundPaint(vec3 d) { float u = (atan(d.z, d.y) + 3.14159265) / 6.2831853, v = acos(clamp(d.x, -1., 1.)) / 3.14159265; float u2 = fract(u + .5) - .5;
        vec2 dx = vec2(dFdx(u), dFdx(v)), dy = vec2(dFdy(u), dFdy(v)), dx2 = vec2(dFdx(u2), dFdx(v)), dy2 = vec2(dFdy(u2), dFdy(v));
        if (dot(dx2, dx2) + dot(dy2, dy2) < dot(dx, dx) + dot(dy, dy)) { dx = dx2; dy = dy2; }
        return textureGrad(uGround, vec2(u, v), dx, dy); }
      vec4 triN(vec3 p) { vec3 n = abs(normalize(vWp)); n *= n; n /= (n.x + n.y + n.z); return texture2D(uNoise, p.yz) * n.x + texture2D(uNoise, p.zx) * n.y + texture2D(uNoise, p.xy) * n.z; }
      float caust(vec2 p, float t) { vec2 q = p; float c = 0.; for (int i = 0; i < 3; i++) { float f = float(i) + 1.; q = p * (1.3 + .5 * f) + vec2(cos(t * .6 + q.y * 1.7 + f), sin(t * .5 + q.x * 1.9 - f)) * .55; c += 1. / (.35 + 14. * abs(sin(q.x * 3.1) * sin(q.y * 3.1))); } return c / 3.; }
      vec4 tA, tB; float tWet, tBed, tLawnK, tKG, tKS, tKR;\n` + sh.fragmentShader
      .replace('void main() {', DETAIL_GLSL + '\nvoid main() {')
      .replace('#include <map_fragment>', `
        tA = triN(vWp * .11); tB = triN(vWp * .47 + 3.7);
        float fine = triN(vWp * 1.9).g;
        /* pass 6: one consistent floor. What the land is made of comes from the land data (lawn, bare earth, rock), with
           calm, broad edges; each is a real photo, laid by the ground's true slope (no stretching on steep banks and
           cliffs): the lawn (Forest Ground 01), the paths and bare earth (Forest Ground 04), the rocky slopes (Mossy
           Rock). The old painted ground no longer shows on land (its patches of yellow, orange and purple): only under
           the water, as before. LAWN: the colours. */
        float wd = vSplat.r, wg = vSplat.g, wr = vSplat.b;
        wg = smoothstep(.3, .7, wg + .12 + (tB.r - .5) * .3);                    // the lawn wins where it is unclear
        wr = smoothstep(.35, .72, wr + (tB.g - .5) * .3);
        wd = max(wd * (1. - wg), (1. - wg) * (1. - wr));
        { float ws = max(.001, wd + wg + wr); tKG = wg / ws; tKS = wd / ws; tKR = wr / ws; }
        tBed = smoothstep(-.02, .1, vShore.x); tWet = vSplat.a;
        vec3 bedC = mix(vec3(.050, .085, .090), vec3(.150, .190, .160), tB.g) * (.7 + .6 * fine);      // sand and small stones under the water
        float depth = vShore.y;
        bedC *= mix(1., .32, smoothstep(.0, .7, depth));
        float ca = caust(vWp.xz * 1.6, uTime) * smoothstep(.02, .18, depth) * (1. - smoothstep(.25, .75, depth));
        bedC += vec3(.25, .62, .7) * ca * .26 * uWater;
        if (uHasGround > .5) { bedC = mix(groundPaint(normalize(vWp)).rgb, bedC, .55) + vec3(.25, .62, .7) * ca * .2 * uWater; }      // the lake bed keeps its paint and its light patterns
        dBeginP(vWp, normalize(vWn));
        vec3 land = vec3(0.);
        if (tKG > .004) land += tKG * dCol2(tLawn, uLawn.x, uLawn.y) * uLawnTint * (.94 + .12 * tA.r);
        if (tKS > .004) land += tKS * dCol2(tSoilC, uSoil.x, uSoil.y) * uSoilTint;
        if (tKR > .004) land += tKR * dCol2(tRockC, uRockC.x, uRockC.y) * uRockTint;
        land *= 1. - .5 * tWet;                                                   // the bank is damp toward the water
        vec3 c = mix(land, bedC, tBed);
        tLawnK = tKG * (1. - tBed);
        diffuseColor.rgb *= c;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 bump = (vec3(tB.r, tB.g, tB.b) - .5) * (.55 * vSplat.b + .3 * vSplat.r) * (1. - tBed) * (1. - .7 * uHasGround); normal = normalize(normal + bump); }
        { dBeginN(normal, -vViewPosition);
          float kG = tKG * (1. - tBed), kS = tKS * (1. - tBed) + .45 * tBed, kR = tKR * (1. - tBed);
          vec4 dd = vec4(0.);
          if (kG > .01) { vec4 gl = dLayer(tDGr, uDGr); gl.w *= .25; dd += kG * gl; }      // (the colour photos have their own light and shade)
          if (kS > .01) { vec4 gl = dLayer(tDSo, uDSo); gl.w *= mix(1., .35, 1. - tBed); dd += kS * gl; }
          if (kR > .01) { vec4 gl = dLayer(tDRo, uDRo); gl.w *= .4; dd += kR * gl; }
          float df = dFade();
          normal = normalize(normal + dd.xyz * df);
          diffuseColor.rgb *= max(0., 1. + dd.w * df); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * uLift;
        { float sAway = smoothstep(3., 9., distance(vWp, uFire.xyz)), sTop = .5 + .5 * dot(normal, normalize((viewMatrix * vec4(normalize(vWp), 0.)).xyz));      // pass 6: the moon's light from the sky (SKY_GLSL)
          totalEmissiveRadiance += diffuseColor.rgb * uSky.rgb * uSky.w * (.3 + .7 * sAway) * sTop * sTop * 1.2; }`);
  };
  return m;
}

/* ---------- every other model: wind, its own light, its glow ---------- */
/* pass 3: the forest's light on a walk — warm light thrown up each trunk from its foot (as if lamps in the moss were aimed
   at the trees), stronger near him, and a cool moon rim along every edge. U.walk fades it in only on a walk, so the title
   view is untouched. */
const WALK_GLSL = `
  { float wnear = 1. - smoothstep(2.2, 11., distance(vWq, uMe));
    float wup = 1. - vUp; float wpool = wup * wup * wup;
    float wvar = .62 + .38 * sin(vPh * 3.7);
    vec3 wwarm = mix(vec3(1., .52, .22), vec3(1., .78, .5), fract(vPh * .37));
    float wfr = pow(1. - clamp(abs(dot(normal, normalize(vViewPosition))), 0., 1.), 3.);
    totalEmissiveRadiance += uWalk * (diffuseColor.rgb * wwarm * wpool * wvar * (.3 + 1.05 * wnear) * uUpK + vec3(.5, .66, 1.) * wfr * (.05 + .13 * wnear) * (.35 + .65 * vUp)); }`;
const UPK = { tree: 1.25, plant: .7, rock: .45, glowcap: .6, glowpetal: .6 };

/* pass 6: the moon's light all round, not only by the fire. Away from the fire (and less near it) everything takes a cool
   light from the sky on what faces up and a soft moonlit edge, so the forest reads with depth instead of going flat.
   U.sky = (r, g, b, strength). And the pointer's gust: U.gust = (x, y, z of the pointer on the ground, strength 0..1),
   set by world.js each frame — trees and plants near it bend away and thrash as in a strong wind. */
const SKY_GLSL = `
  { vec3 sUp = normalize((viewMatrix * vec4(normalize(vWq), 0.)).xyz);
    float sAway = smoothstep(3., 9., distance(vWq, uFireP.xyz));
    float sTop = .5 + .5 * dot(normal, sUp); sTop *= sTop;
    float sRim = pow(1. - clamp(abs(dot(normal, normalize(vViewPosition))), 0., 1.), 2.5);
    totalEmissiveRadiance += uSky.w * (.3 + .7 * sAway) * (diffuseColor.rgb * uSky.rgb * sTop * 1.6 + uSky.rgb * sRim * .05 * (.4 + .6 * vUp)); }`;
const GUST_GLSL = `
  #ifdef USE_INSTANCING
  { vec3 gC = instanceMatrix[3].xyz - uGust.xyz; float gD = length(gC), gK = uGust.w * (1. - smoothstep(1.5, 7.5, gD));
    if (gK > .001) {
      vec3 gA = transpose(mat3(instanceMatrix)) * (gC / max(gD, 1e-3)); gA.y = 0.; gA = normalize(gA + vec3(1e-4, 0., 0.));
      float gh = clamp(position.y / uH, 0., 1.), gT = sin(uTime * 6.3 + ph) * .5 + .5, gF = sin(uTime * 13.7 + position.x * 5. + position.z * 3. + ph);
      transformed.xz += gA.xz * gK * uH * gh * gh * (.1 + .13 * gT) + vec2(gF, -gF) * gK * uH * gh * .012;
      transformed.y -= gK * uH * gh * gh * gh * .045 * gT; } }
  #endif`;
function patchProp(mat, U, { kind, glow = 0, height = 1, sway = 0, foliage = false }) {
  const wind = kind === 'tree' || kind === 'plant';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTime: U.time, uLift: U.lift, uPulse: U.pulse, uSway: { value: sway * height }, uH: { value: height }, uGlowK: { value: glow }, uWalk: U.walk, uMe: U.me, uUpK: { value: UPK[kind] ?? .45 }, uGust: U.gust, uSky: U.sky, uFireP: U.fire });
    sh.vertexShader = 'uniform float uTime, uSway, uH; uniform vec4 uGust;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = dot(instanceMatrix[3].xyz, vec3(1.7, 2.3, 3.1));
      #else
        float ph = 0.;
      #endif
      { float hk = clamp(position.y / uH, 0., 1.); hk *= hk;
        transformed.x += (sin(uTime * 1.15 + ph) + .45 * sin(uTime * 2.7 + ph * 1.9)) * uSway * hk;
        transformed.z += (cos(uTime * .9 + ph * 1.3) + .4 * sin(uTime * 2.3 + ph * .7)) * uSway * hk * .7; }
      ${wind ? GUST_GLSL : ''}
      vUp = clamp(position.y / uH, 0., 1.); vPh = ph;
      #ifdef USE_INSTANCING
        vWq = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;
      #else
        vWq = (modelMatrix * vec4(transformed, 1.)).xyz;
      #endif`);
    let f = 'uniform float uTime, uLift, uGlowK, uPulse, uWalk, uUpK;\nuniform vec3 uMe;\nuniform vec4 uSky, uFireP;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${WALK_GLSL}${SKY_GLSL}
      { vec3 bc = diffuseColor.rgb; float mk = ${kind === 'glowcap' ? 'smoothstep(.02, .22, max(bc.g, bc.b) - bc.r) + smoothstep(.55, .9, min(bc.r, min(bc.g, bc.b)))' : kind === 'glowpetal' ? 'smoothstep(.03, .2, bc.b - bc.r) * smoothstep(.25, .6, bc.b)' : '0.'};
        totalEmissiveRadiance += bc * (uLift + uGlowK * mk * uPulse); }`);
    if (foliage) f = f.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n#endif');      // a card's back is lit as its front (its normals point out of the crown)
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => 'prop:' + kind + ':' + (sway > 0) + (foliage ? ':leaf' : '');
}
/* texture pass: which real photos each generated model wears (crispen options; DETAIL) */
function propDetail(id, kind) {
  if (id.startsWith('old_fir')) return { a: 'needles', b: 'bark', mask: 'brown', lo: 1.25, hi: 1.9 };      // the painted old firs: brown is bark
  if (kind === 'tree') return { a: 'needles', b: 'bark', mask: 'grey', lo: .5, hi: .75 };                 // the generated conifers: their foliage is amber, their trunks grey
  if (id.startsWith('log_seat')) return { a: 'wood' };                                                    // split wood all over (also the campfire's logs)
  if (kind === 'prop') return { a: 'bark', b: 'wood', mask: 'light', lo: .12, hi: .3 };                  // fallen log, stump: grey bark, light cut ends
  if (kind === 'rock') return { a: 'rock', col: 'rock_col', shade: .35, tile: id.startsWith('pebbles') || id.startsWith('stone_') ? .35 : id.startsWith('rock_medium') ? .6 : 1 };      // pass 5: real stone colour too (also the campfire's ring)
  if (id.startsWith('mushrooms')) return { a: 'leaves', tile: .5, strength: .4 };
  if (id.startsWith('flowers')) return { a: 'leaves', tile: .6, strength: .7 };
  return { a: 'leaves' };                                                                                 // bushes, ferns
}

/* pass 5: the terrain mesh's own surface along a direction from the planet's centre (rays against its triangles, found
   through 0.6 m cells): what things really stand on. The game's ground(dir) (its height grid) and the mesh between its
   points differ by 2 cm on average but by tens of centimetres on steep ground: trees floated there. NaN off the mesh. */
function terrainSurface(geo) {
  const P = geo.attributes.position, I = geo.index ? geo.index.array : null, n = I ? I.length : P.count, C = .6, cells = new Map(), v = new THREE.Vector3();
  const pos = new Float32Array(P.count * 3); for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i); pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z; }
  const vi = (k) => (I ? I[k] : k) * 3, key = (x, y, z) => ((Math.floor(x / C) + 512) * 1024 + (Math.floor(y / C) + 512)) * 1024 + (Math.floor(z / C) + 512);
  for (let t = 0; t < n; t += 3) { const a = vi(t), b = vi(t + 1), c = vi(t + 2), k = key((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(t); }
  return (d, r0 = 9.5) => {
    const qx = d.x * r0, qy = d.y * r0, qz = d.z * r0; let best = NaN;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const l = cells.get(key(qx + i * C, qy + j * C, qz + k * C)); if (!l) continue;
      for (const t of l) {                                 // Möller–Trumbore, the ray from the centre along d
        const a = vi(t), b = vi(t + 1), c = vi(t + 2);
        const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2], e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
        const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x, det = e1x * px + e1y * py + e1z * pz; if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det, sx = -pos[a], sy = -pos[a + 1], sz = -pos[a + 2], u = (sx * px + sy * py + sz * pz) * inv; if (u < 0 || u > 1) continue;
        const ox = sy * e1z - sz * e1y, oy = sz * e1x - sx * e1z, oz = sx * e1y - sy * e1x, w = (d.x * ox + d.y * oy + d.z * oz) * inv; if (w < 0 || u + w > 1) continue;
        const tt = (e2x * ox + e2y * oy + e2z * oz) * inv; if (tt > 0 && !(tt <= best)) best = tt;
      }
    }
    return best;
  };
}
/* how far from its axis a model touches the ground: the 80th percentile of the distance of its lowest vertices (bottom 5 %) */
function baseRadius(geo) {
  const P = geo.attributes.position, v = new THREE.Vector3(); let lo = 1e9, hi = -1e9;
  for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i); lo = Math.min(lo, v.y); hi = Math.max(hi, v.y); }
  const r = []; for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i); if (v.y < lo + (hi - lo) * .05) r.push(Math.hypot(v.x, v.z)); }
  r.sort((a, b) => a - b); return r.length ? r[Math.floor(r.length * .8)] : 0;
}

export async function buildKit({ renderer, scene, ground, lakeAt, R, lite = false, time, glow, focus, onProgress }) {
  const loader = makeLoader(renderer);
  /* texture pass: every map sharp at a slant — the most anisotropic filtering the graphics card has (16 on most) */
  const aniso = Math.max(1, Math.min(lite ? 4 : 16, renderer.capabilities.getMaxAnisotropy())); detailAniso = aniso; detailLite = lite;
  for (const u of Object.values(detailTex)) if (u.value.image && u.value.image.width > 1) { u.value.anisotropy = aniso; u.value.needsUpdate = true; }
  const U = { time, lift: { value: KIT.lift }, pulse: { value: 1 }, fire: { value: new THREE.Vector4(0, R, 0, 0) }, water: { value: 1 }, walk: { value: 0 }, me: { value: new THREE.Vector3(0, R, 0) }, noise: { value: noiseTexture() }, ground: { value: null }, hasGround: { value: 0 },
    gust: { value: new THREE.Vector4(0, -99, 0, 0) }, sky: { value: new THREE.Vector4(...KIT.sky) } };
  const kit = { U, parts: [], obstacles: [], sets: [], lib: {}, cabin: null, terrain: null, anchors: {}, info: {} };
  let got = 0, all = 3; const tick = (x) => { got++; if (onProgress) onProgress(got / all); return x; };
  const model = (rel) => loader.loadAsync(MODELS + rel).then(tick);
  const json = (rel) => fetch(MODELS + rel).then((r) => { if (!r.ok) throw new Error(rel + ' ' + r.status); return r.json(); });

  /* the ground */
  const [terrainFile, plan, cabinInfo, groundTex] = await Promise.all([model('terrain/terrain.glb'), json('scene.json'), json('hero/cabin.json').catch(() => null),
    loadTexture(renderer, lite ? 'terrain/ground_albedo_2k.ktx2' : 'terrain/ground_albedo.ktx2').catch(() => null)]);
  if (groundTex) {
    groundTex.colorSpace = THREE.SRGBColorSpace; groundTex.wrapS = THREE.RepeatWrapping; groundTex.wrapT = THREE.ClampToEdgeWrapping;
    groundTex.anisotropy = aniso; groundTex.needsUpdate = true; U.ground.value = groundTex; U.hasGround.value = 1;
  } else U.ground.value = U.noise.value;
  {
    let pick = null; terrainFile.scene.traverse((o) => { if (o.isMesh && (!pick || o.name === (lite ? 'LOD1' : 'LOD0'))) pick = o; });
    const g = pick.geometry;
    g.setAttribute('aSplat', g.getAttribute('color')); g.deleteAttribute('color');
    g.setAttribute('aShore', g.getAttribute('_shore')); g.deleteAttribute('_shore');
    g.computeBoundingSphere(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, terrainMaterial(U)); m.name = 'terrain'; m.receiveShadow = true; m.castShadow = true; m.matrixAutoUpdate = false;
    scene.add(m); kit.terrain = m; kit.parts.push(m);
    const surf = terrainSurface(g);
    kit.surface = (dir) => { const r = surf(dir, ground(dir)); return r === r ? r : ground(dir); };      // pass 5: where the ground really is
  }

  /* the cabin */
  if (cabinInfo) {
    try {
      const file = await model('hero/cabin.glb'), cab = file.scene;
      cab.position.fromArray(cabinInfo.position); cab.quaternion.fromArray(cabinInfo.quaternion); cab.updateMatrixWorld(true);
      cab.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true; o.geometry.computeBoundingSphere();
        const mt = o.material; mt.envMapIntensity = .5;
        if (/window/i.test(mt.name)) { kit.windows = mt; mt.emissiveIntensity = 3.3; mt.toneMapped = true; }
        else if (!crispU.has(mt)) { mt.onBeforeCompile = (sh) => { sh.uniforms.uLift = U.lift; sh.fragmentShader = 'uniform float uLift;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * uLift;'); };
          /* texture pass: real wood grain up the planks (in the house's own frame, straightened by its lean), slate on the blue-grey roof */
          if (mt.map) mt.map.anisotropy = aniso;
          /* pass 6: real weathered boards (Poly Haven Old Planks 02: its colour, its seams and grain, standing upright like the
             cabin's own boards, 20 cm wide), over the painted cabin's broad colour and light; real slate on the roof */
          crispen(mt, { a: 'planks', b: 'rock', mask: 'blue', lo: .95, hi: 1.3, col: 'planks_col', colMode: 'tint', colTile: DETAIL.planks.tile, colBias: 2.5, colK: .9, frame: upFrame(V(...(cabinInfo.house_up_local || [0, 1, 0]))) }); }
        /* a world-space copy for clicks (the game's ray tests are not recursive) */
        const hit = new THREE.Mesh(o.geometry, mt); hit.matrixAutoUpdate = false; o.updateWorldMatrix(true, false); hit.matrix.copy(o.matrixWorld); hit.matrixWorld.copy(o.matrixWorld); hit.visible = false; hit.userData.cabin = true;
        kit.parts.push(hit);
      });
      scene.add(cab); kit.cabin = cab; kit.cabinInfo = cabinInfo;
    } catch (e) { console.warn('cabin', e); }
  }

  /* pass 6: the camp's ten firs are real firs now (below); what is kept of the old painted ones (old_firs_camp.glb, no
     longer loaded) is where they stood: their trunks are still in the way */
  const [firFile, oldInfo] = await Promise.all([model('trees/firs.glb').catch((e) => { console.warn('firs', e); return null; }), json('trees/old_firs.json').catch(() => null)]);
  (oldInfo && (oldInfo.camp || oldInfo.trees) || []).forEach((t) => { if (t.dir) kit.obstacles.push({ dir: V(t.dir[0], t.dir[1], t.dir[2]).normalize(), rad: Math.max(.18, (t.trunk_radius_m || .2) * 1.3) }); });

  /* the props */
  const ids = Object.keys(plan.instances).filter((id) => plan.assets[id].kind !== 'tree' || !firFile); all += ids.length;      // (pass 6: the generated trees are replaced by the real firs)
  const files = await Promise.all(ids.map((id) => model(plan.assets[id].file).catch((e) => { console.warn('prop', id, e); return null; })));
  const o3 = new THREE.Object3D(), up = V(0, 1, 0), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), col = new THREE.Color();
  const contact = [];
  /* pass 5: each one stands on the LOWEST ground under its foot (the terrain mesh, sampled round the trunk or the base),
     and sinks a little more where that ground slopes, so no side of it floats; in the water, as authored. A foot that
     reaches over the water steps back onto the bank (dir is moved). Returns the radius its origin stands at. */
  const tq = new THREE.Vector3();
  function standOn(dir, A, s, sink, baseR, kind) {
    if (lakeAt(dir) > -.05) return ground(dir) - sink;
    const slopeK = kind === 'tree' ? .4 : kind === 'prop' ? .3 : kind === 'rock' ? .25 : .2;
    const rf = Math.max(.04, Math.min(baseR, Math.min(A.size[0], A.size[2]) * .45) * s);      // (the narrow way: a log lies across the slope)
    let t1 = (Math.abs(dir.y) < .9 ? V(0, 1, 0) : V(1, 0, 0)).cross(dir).normalize(), t2 = dir.clone().cross(t1);
    for (let it = 0, wet = 1; it < 4 && wet; it++) {
      const push = V(0, 0, 0); wet = 0;
      for (let k = 0; k < 12; k++) { const a = k / 12 * 6.2832; tq.copy(t1).multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a)); const q = dir.clone().multiplyScalar(R).addScaledVector(tq, rf).normalize(); if (lakeAt(q) > -.05) { push.add(tq); wet++; } }
      if (wet) { dir.addScaledVector(push.normalize(), -rf * .45 / R).normalize(); t1 = (Math.abs(dir.y) < .9 ? V(0, 1, 0) : V(1, 0, 0)).cross(dir).normalize(); t2 = dir.clone().cross(t1); }
    }
    const g0 = kit.surface(dir); let lo = g0, hi = lo;
    for (let k = 0; k < 8; k++) for (const f of [1, .5]) {
      const a = (k + f) / 8 * 6.2832; tq.copy(dir).multiplyScalar(R).addScaledVector(t1, Math.cos(a) * rf * f).addScaledVector(t2, Math.sin(a) * rf * f).normalize();
      if (lakeAt(tq) > -.05) continue;                    // (not the lake bed: a tree on the bank stands on the bank)
      const h = kit.surface(tq); lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    return Math.max(lo, g0 - .4 * A.size[1] * s) - sink - Math.min(.2, (hi - lo) * slopeK, .15 * A.size[1] * s);      // never sunk by more than a share of its height
  }
  ids.forEach((id, n) => {
    const file = files[n]; if (!file) return;
    const A = plan.assets[id], list = plan.instances[id], lods = [];
    file.scene.traverse((o) => { if (o.isMesh) { const k = /LOD(\d)/.exec(o.name) || /LOD(\d)/.exec(o.parent ? o.parent.name : ''); lods[k ? +k[1] : 0] = o; } });
    const src = lods.find(Boolean); if (!src) return;
    const mat = src.material, kind = A.kind, glowKind = id.startsWith('mushrooms') ? 'glowcap' : id.startsWith('flowers') ? 'glowpetal' : kind;
    /* scene-rebuild pass 2: they looked like plastic — the generated roughness maps are glossy in places, and the sky's
       reflection sat on every leaf. Matte everywhere, little reflection, more of the surface's relief. */
    mat.roughnessMap = null; mat.roughness = .94; mat.envMapIntensity = .16; if (mat.normalScale) mat.normalScale.set(1.25, 1.25);
    if (mat.map) mat.map.anisotropy = aniso;
    if (mat.normalMap) mat.normalMap.anisotropy = aniso;
    const tint = KIT.tint[id]; if (tint) mat.color.setRGB(tint[0], tint[1], tint[2]);
    patchProp(mat, U, { kind: glowKind, glow: A.glow || 0, height: A.size[1], sway: kind === 'tree' ? KIT.sway.tree : kind === 'plant' ? KIT.sway.plant : 0 });
    crispen(mat, propDetail(id, kind));                    // texture pass: the real photo each one wears (DETAIL)
    const geos = [0, 1, 2].map((k) => (lods[k] || lods[k - 1] || lods[k - 2] || src).geometry);
    const cast = kind !== 'plant' && !id.startsWith('stone_') && !id.startsWith('pebbles');
    const meshes = geos.map((g, k) => {
      if (k > 0 && g === geos[k - 1]) return null;
      const im = new THREE.InstancedMesh(g, mat, list.length); im.count = 0; im.frustumCulled = false; im.name = id + ':LOD' + k;
      im.castShadow = cast && k < 1; im.userData.cast = im.castShadow; im.receiveShadow = true; im.matrixAutoUpdate = false; scene.add(im); return im;
    });
    const baseR = baseRadius(geos[0]);
    const items = list.map(([dx, dy, dz, yaw, s, sink]) => {
      const dir = V(dx, dy, dz).normalize(), r = standOn(dir, A, s, sink, baseR, kind);
      q0.setFromUnitVectors(up, dir); q1.setFromAxisAngle(up, yaw); o3.quaternion.copy(q0).multiply(q1); o3.position.copy(dir).multiplyScalar(r); o3.scale.setScalar(s); o3.updateMatrix();
      const b = .9 + rnd() * .2, w = (rnd() - .5) * .08;
      const it = { dir, m: o3.matrix.clone(), c: new THREE.Color(b * (1 + w), b, b * (1 - w)), size: Math.max(A.size[0], A.size[1], A.size[2]) * s };
      const foot = Math.max(A.size[0], A.size[2]) * s * .5;
      if (A.collide > 0) kit.obstacles.push({ dir, rad: Math.max(.16, foot * A.collide * (kind === 'tree' ? .28 : 1)) });
      if (lakeAt(dir) < -.05 && (kind === 'tree' || kind === 'rock' && foot > .2 || kind === 'prop' || id.startsWith('bush'))) contact.push({ dir, r: (kind === 'tree' ? foot * .55 : foot * 1.25) });
      return it;
    });
    kit.lib[id] = { geos, mat, size: A.size };
    kit.sets.push({ id, kind, meshes, items, lodCount: geos.filter((g, k) => k === 0 || g !== geos[k - 1]).length });
  });
  kit.anchors = plan.anchors || {};

  /* pass 6: REAL FIRS. Every tree on the planet — the camp's ten (where the old painted firs stood, as tall and as wide,
     growing the way they grew) and the forest's (where the generated trees stood) — is one of three firs built from
     photographed fir twigs and bark (scripts/build_firs.mjs, Poly Haven fir_tree_01, CC0): real sprays of needles on
     cut-out cards, real bark, three levels of detail, instanced. FIRS: twig = colour of the needles (multiplies the
     photo), bark = colour of the bark, cut = edge of the sprays. */
  if (firFile) {
    const ex = firFile.scene.userData || {}, VAR = ex.variants || { A: { h: 6, r: 1.55 }, B: { h: 4.6, r: 1.75 }, C: { h: 3.2, r: 1.05 } };
    const tl = new THREE.TextureLoader(), ftex = (f, srgb, rep) => { const t = tl.load(MODELS + '../textures/detail/' + f); t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = aniso; if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; };
    const twigMat = new THREE.MeshStandardMaterial({ name: 'fir_twig', map: ftex('fir_twigs.jpg', true), alphaMap: ftex('fir_twigs_a.png'), alphaTest: FIRS.cut, alphaToCoverage: true, side: THREE.DoubleSide,
      vertexColors: true, color: new THREE.Color(...FIRS.twig), roughness: .88, metalness: 0, envMapIntensity: .12 });
    const barkMat = new THREE.MeshStandardMaterial({ name: 'fir_bark', map: ftex('fir_bark.jpg', true, true), vertexColors: true, color: new THREE.Color(...FIRS.bark), roughness: .95, metalness: 0, envMapIntensity: .1 });
    const nodes = {}; firFile.scene.traverse((o) => { if (o.isMesh) nodes[o.name] = o.geometry; });
    const byVar = { A: [], B: [], C: [] }, pick = { old_fir_A: 'A', old_fir_B: 'B', old_fir_C: 'C', tree_conifer_warm_A: 'B', tree_conifer_warm_B: 'A', tree_conifer_warm_C: 'A' };
    const place = (v, dir, axis, H, Rw, yaw, sink, collide, wk = .82) => {      // one fir: H tall, its crown Rw wide at the foot, growing along axis
      const Vv = VAR[v], hs = H / Vv.h, rs = Math.min(1.15 * hs, Math.max(.6 * hs, wk * Rw / Vv.r));
      const r = standOn(dir, { size: [Vv.r * rs * .25, Vv.h * hs, Vv.r * rs * .25] }, 1, sink, .3 * rs, 'tree');
      q0.setFromUnitVectors(up, axis || dir); q1.setFromAxisAngle(up, yaw); o3.quaternion.copy(q0).multiply(q1); o3.position.copy(dir).multiplyScalar(r); o3.scale.set(rs, hs, rs); o3.updateMatrix();
      const b = .86 + rnd() * .22, w = (rnd() - .5) * .1;
      byVar[v].push({ dir, m: o3.matrix.clone(), c: new THREE.Color(b * (1 + w), b, b * (1 - w * .5)), size: Math.max(H, 2 * Rw) });
      if (collide) kit.obstacles.push({ dir, rad: Math.max(.16, .12 * rs + .1) });
      if (lakeAt(dir) < -.05) contact.push({ dir, r: Math.max(.35, Rw * .45) });
    };
    for (const c of ex.camp || []) place(c.variant || 'A', V(...c.dir).normalize(), V(...c.axis).normalize(), c.h, c.r, rnd() * 6.2832, .05, false, FIRS.camp[c.id] ?? FIRS.width);
    for (const [id, list] of Object.entries(plan.instances)) {
      const A = plan.assets[id]; if (A.kind !== 'tree') continue;
      for (const [dx, dy, dz, yaw, s, sink] of list) place(pick[id] || 'A', V(dx, dy, dz).normalize(), null, A.size[1] * s, Math.max(A.size[0], A.size[2]) * s * .5, yaw, Math.min(.12, sink), A.collide > 0);
    }
    for (const [v, items] of Object.entries(byVar)) {
      if (!items.length) continue;
      for (const [part, mat] of [['twig', twigMat], ['bark', barkMat]]) {
        const geos = [0, 1, 2].map((k) => nodes[`fir_${v}_LOD${k}_${part}`]).filter(Boolean); if (!geos.length) continue;
        const meshes = geos.map((g, k) => {
          const im = new THREE.InstancedMesh(g, mat, items.length); im.count = 0; im.frustumCulled = false; im.name = `fir_${v}_${part}:LOD${k}`;
          im.castShadow = k < 1; im.userData.cast = im.castShadow; im.receiveShadow = part === 'bark' || k < 1; im.matrixAutoUpdate = false; scene.add(im); return im;      // (far needles take no shadows: cheaper)
        });
        kit.sets.push({ id: `fir_${v}_${part}`, kind: 'tree', meshes, items, lodCount: meshes.length });
      }
    }
    const hMax = Math.max(...Object.values(VAR).map((x) => x.h));
    patchProp(twigMat, U, { kind: 'tree', height: hMax * .8, sway: KIT.sway.tree, foliage: true });
    patchProp(barkMat, U, { kind: 'tree', height: hMax * .8, sway: KIT.sway.tree });
    crispen(barkMat, { a: 'bark', strength: .7 });
    /* the camp firs' trunks, for the camera and the pointer (the instanced trees are not hit-tested): invisible columns */
    const tg = []; for (const c of ex.camp || []) { const d = V(...c.dir).normalize(), ax = V(...c.axis).normalize(), g = new THREE.CylinderGeometry((c.trunk || .25) * 1.15, (c.trunk || .25) * 1.3, 2.6, 6).translate(0, 1.2, 0);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, ax)); g.translate(...d.clone().multiplyScalar(kit.surface(d)).toArray()); tg.push(g); }
    if (tg.length) { const pos = [], idx = []; let off = 0; for (const g of tg) { const P = g.attributes.position.array; pos.push(...P); for (const i of g.index.array) idx.push(i + off); off += P.length / 3; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
      const hit = new THREE.Mesh(g, new THREE.MeshBasicMaterial()); hit.visible = false; hit.matrixAutoUpdate = false; hit.userData.trunks = true; kit.parts.push(hit); }
    kit.firs = { twig: twigMat, bark: barkMat, items: byVar };
  }

  /* soft dark discs under big things, so nothing floats */
  if (contact.length) {
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 2, 32, 32, 32);
    gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(.45, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c), geo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: 0x02030a, transparent: true, opacity: KIT.contact, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false });
    const im = new THREE.InstancedMesh(geo, mat, contact.length); im.frustumCulled = false; im.renderOrder = 1; im.matrixAutoUpdate = false;
    contact.forEach((o, i) => { q0.setFromUnitVectors(up, o.dir); o3.quaternion.copy(q0); o3.position.copy(o.dir).multiplyScalar(kit.surface(o.dir) + .03); o3.scale.set(o.r, 1, o.r); o3.updateMatrix(); im.setMatrixAt(i, o3.matrix); });
    scene.add(im); kit.contact = im;
  }

  /* which level of detail each instance is drawn at: by how far it is from where the eye is looking (the camp, or the walker) */
  let last = null, lastBias = -1, lastEye = false;
  kit.focus = (dir, bias = 0, force = false, eye = null) => {
    if (!force && last && bias === lastBias && !!eye === lastEye && last.angleTo(dir) * R < 2.5) return false;
    last = (last || V(0, 1, 0)).copy(dir); lastBias = bias; lastEye = !!eye; let tris = 0, shown = 0;
    for (const set of kit.sets) {
      const n = [0, 0, 0];
      for (const it of set.items) {
        const d = it.dir.angleTo(dir) * R, de = eye ? it.dir.angleTo(eye) * R : 1e9;
        if (set.kind === 'plant' && d > KIT.plantFar && de > KIT.plantFar) continue;
        if (eye) { const c = it.dir.dot(eye); if (c < (set.kind === 'tree' ? -.42 : 0)) continue; }      // behind the planet, seen from the title camera
        let k = d < KIT.lodNear || de < KIT.lodEye ? 0 : d < KIT.lodMid || de < KIT.lodMid ? 1 : 2; if (it.size < KIT.smallLod) k = 2; else if (it.size < .7 && k === 0 && set.kind !== 'tree') k = d < 6 ? 0 : 1;
        k = Math.min(2, k + bias); while (k > 0 && !set.meshes[k]) k--;
        const im = set.meshes[k]; im.setMatrixAt(n[k], it.m); im.setColorAt(n[k], it.c); n[k]++;
      }
      set.meshes.forEach((im, k) => { if (!im) return; im.count = n[k]; im.visible = n[k] > 0; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; tris += n[k] * (im.geometry.index ? im.geometry.index.count : im.geometry.attributes.position.count) / 3; shown += n[k]; });
    }
    kit.info = { instances: shown, triangles: Math.round(tris), terrain: kit.terrain.geometry.index.count / 3 };
    return true;
  };
  /* scene-rebuild pass 2: the campfire made of real wood and stones — split logs leaning in a cone over a star of
     logs, charred toward the middle, inside a ring of stones. Built from the generated log and rock models, in the
     frame of `group` (world.js's fire: +Y up, origin on the ground under the flames). Returns false if they are missing. */
  kit.campfire = (group) => {
    const W = kit.lib.log_seat_A, S = [kit.lib.rock_medium_A, kit.lib.rock_medium_B, kit.lib.stone_pond_A].filter(Boolean);
    if (!W || !S.length) return false;
    let fs = 77; const fr = () => { fs = (fs * 16807) % 2147483647; return fs / 2147483647; };
    const Y = V(0, 1, 0), o = new THREE.Object3D(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), col = new THREE.Color();
    const logs = [];                                   // [from, to, diameter, char]
    for (let i = 0; i < 5; i++) {                      // the cone
      const a = i / 5 * 6.2832 + .35 + (fr() - .5) * .3, r0 = .25 + fr() * .04;
      logs.push([V(Math.cos(a) * r0, .01, Math.sin(a) * r0), V(Math.cos(a + .5) * .035, .29 + fr() * .04, Math.sin(a + .5) * .035), .095 + fr() * .02, .5]);
    }
    for (let i = 0; i < 4; i++) {                      // the star under it
      const a = i / 4 * 6.2832 + .1 + (fr() - .5) * .2, r0 = .38;
      logs.push([V(Math.cos(a) * r0, .04, Math.sin(a) * r0), V(Math.cos(a) * .05, .065, Math.sin(a) * .05), .11 + fr() * .02, .38]);
    }
    const lw = Math.max(W.size[0], W.size[2]), lh = W.size[1];
    const li = new THREE.InstancedMesh(W.geos[0], W.mat, logs.length);
    logs.forEach(([a, b, dia, ch], i) => {
      const dir = b.clone().sub(a), len = dir.length(); dir.normalize();
      qa.setFromUnitVectors(Y, dir); qb.setFromAxisAngle(Y, fr() * 6.2832);
      o.position.copy(a); o.quaternion.copy(qa).multiply(qb); o.scale.set(dia / lw, len / lh, dia / lw); o.updateMatrix();
      li.setMatrixAt(i, o.matrix); col.setRGB(ch * 1.05, ch * .95, ch * .9); li.setColorAt(i, col);
    });
    li.castShadow = true; li.receiveShadow = true; group.add(li);
    const N = 11, si = S.map((m) => new THREE.InstancedMesh(m.geos[0], m.mat, N)), cnt = S.map(() => 0);
    for (let i = 0; i < N; i++) {
      const k = i % S.length, m = S[k], a = i / N * 6.2832 + (fr() - .5) * .18, r0 = .5 + (fr() - .5) * .05, w = .17 + fr() * .07;
      const sw = w / Math.max(m.size[0], m.size[2]), sh = Math.min(sw, .13 / m.size[1]);
      o.position.set(Math.cos(a) * r0, -.03, Math.sin(a) * r0); o.quaternion.setFromAxisAngle(Y, fr() * 6.2832); o.scale.set(sw, sh, sw); o.updateMatrix();
      si[k].setMatrixAt(cnt[k], o.matrix); const v = .62 + fr() * .2; col.setRGB(v, v * .97, v * .95); si[k].setColorAt(cnt[k], col); cnt[k]++;
    }
    si.forEach((im, k) => { im.count = cnt[k]; im.castShadow = true; im.receiveShadow = true; group.add(im); });
    return true;
  };
  /* the instanced models cast shadows only when asked (world.js keeps them out of the fire's six-sided shadow pass) */
  kit.cast = (on) => { if (kit.casting === on) return; kit.casting = on; for (const set of kit.sets) for (const im of set.meshes) if (im && im.userData.cast) im.castShadow = on; };
  kit.focus(focus || V(0, 1, 0), lite ? 1 : 0, true);
  return kit;
}

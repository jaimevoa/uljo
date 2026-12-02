#!/usr/bin/env node
/* Bake the painted GROUND of the old fused planet (assets/models/planet-hq.glb) into one equirectangular albedo map
   for the new terrain (public/models/terrain/terrain.glb).

     node scripts/bake_ground.mjs     -> public/models/terrain/ground_albedo.ktx2      4096 x 2048, sRGB, ETC1S/BasisLZ, 13 mips
                                         public/models/terrain/ground_albedo_2k.ktx2   2048 x 1024 (phones), 12 mips
                                         assets-src/work/ground_albedo.png             the 4096 map, for inspection
                                         assets-src/qc/ground_bake.png                 the camp: map | map on the new terrain | old mesh
                                         assets-src/qc/ground_bake_view.png            the new terrain with the map, title camera
     options: --no-ktx (skip the KTX2 encode)   --uastc (UASTC + zstd instead of ETC1S: sharper, ~8 MB)
              --no-qc (skip the pictures; node scripts/bake/qc.mjs makes them on its own)   --debug <dir> (masks and steps as PNGs)
     the pictures are rendered by scripts/bake/view.html in headless Chromium (software GL); about 2 min in all

   Texture coordinate (the same mapping as planet.bin's grid; the poles are on +-X, the camp (0,1,0) is the image centre):
       d = normalize(worldPos);  u = (atan(d.z, d.y) + PI) / (2 PI);  v = acos(d.x) / PI      (v = 0 at d.x = +1: the top row)
       sampler: RepeatWrapping in u, ClampToEdge in v.  Texel (i, j) is centred on u = (i + .5) / W, v = (j + .5) / H.

   Method
   1. Rays, not rasterised triangles: for every texel, the ray from the planet's centre along its direction d is intersected
      with every old triangle whose (u, v) box covers it (exact Moller-Trumbore, so the u = 0/1 wrap and the poles need no
      special case). Of all the surfaces the ray crosses (ground, canopy, roof, rock) the one whose radius is closest to the
      land data's ground T(d) (planet.bin, bilinear as land.ground) is the ground there. Its texture coordinate comes from the
      hit's barycentrics, and the old 4096^2 base colour is read there with a clamped Catmull-Rom filter (the old paint is
      ~0.7 source texels per output texel at the camp, so a sharp reconstruction keeps the painted strokes crisp).
   2. What is not ground becomes a hole:
        - the winning surface stands more than DEPTH_TOL above T (trunks, rocks, stumps, the cabin, which had no ground under it);
        - its skirt: texels near a hole whose colour is closer to the object's than to the ground round it;
        - object colours (orange leaves, purple-grey rock) inside the footprint of something standing (hull > HU_FOOT), and
          orange leaf specks anywhere on the lawn;
        - the smudged paint the old generator left where it could not see the ground (under canopies, beside rocks): patches
          with little local detail (energy < SMUDGE_E) inside a footprint, or anywhere the paint round them is crisp;
        - the painted hatch (HATCH) and the old chair spot (CHAIR), as boxes on the lawn.
      Holes are filled like a healing brush: a smooth colour pushed in from the ground round the hole (push-pull pyramid),
      plus painted detail cloned from nearby crisp ground of a matching colour, in half-overlapping 32-texel blocks with their
      own donor offsets (Hann-windowed, blended so that the detail keeps its contrast).
   3. The lakes (lakeAt(d) > 0) had painted water. From LAKE_BAND[0] metres outside the rim inward the paint becomes the bank's
      colour continued (the same push-pull), darkening and turning blue-green toward the water (a damp band at the waterline),
      then toward BED_DEEP with the true distance to the shore; fine silt and pebbles are a 3-D noise in world space.
   4. The rows within POLE_FADE of each pole fade to one colour (no pinwheel where every u meets).
   5. Mip levels are made here, with the map's columns wrapped round on both sides first (lanczos3 in ~linear light down to
      64 rows, then 2 x 2 linear-light means), so the u = 0/1 seam filters like any other place and the poles never mix;
      they are handed to the KTX CLI (tools/ktx) as the levels of an sRGB (R8G8B8_SRGB) texture.                          */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { loadLand, ROOT } from './lib/land.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2), flag = (f) => args.includes(f), opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const DEBUG = opt('--debug', null);

/* ---------- the knobs ---------- */
const W = 4096, H = 2048;                // the map (texels are 1.46 cm at the camp, on the grid's equator)
const DEPTH_TOL = .06;                   // m: a winning surface higher than this above T(d) is an object, not ground
const HU_FOOT = .35;                     // m: hull height (planet.bin) from which a cell is the footprint of something standing
const FOOT_GROW = 10;                    // texels: footprints are widened by this much
const SKIRT = 9;                         // texels: how far from a hole its skirt (object-coloured fringe) is looked for
const GROW = 3;                          // texels: every hole is widened by this much at the end (anti-aliased fringes)
const SMUDGE_E = .022;                   // local detail energy (luma 0..1, 6-texel window) under which paint is a smudge
const SMUDGE_REGION = .028;              // ...looked for in a footprint, where the paint round it (3 m) is crisp, or where it is
const SMUDGE_REL = .45;                  //    less than this share of the energy round it (the far side is soft all over)
const SMEAR_C = .62;                     // structure-tensor coherence over which paint is smeared one way: such texels are poor donors
const MIN_SMUDGE = 700;                  // texels: smudged patches smaller than this are left alone
const MAX_SPECK = 2500;                  // texels: orange leaf specks up to this size are taken out anywhere
const MIN_ISLAND = 600;                  // texels: ground islands smaller than this inside a hole go with it
const SIG_LF = 18;                       // texels: the low-frequency / detail split of the fill
const BLOCK = 32;                        // texels: clone blocks (half-overlapping)
const POLE_CAP = 24;                     // rows at each pole that never give detail (stretched texels)
const POLE_FADE = 48;                    // rows at each pole that fade to one colour (4.2 degrees, 0.7 m; T itself is unreliable there)
const LAKE_BAND = [-.22, -.12];          // m inside the rim (negative = on the bank): the old paint fades into the lake paint here
const BED_SAND = .4;                     // how much of the old painted dirt's colour the bed takes (the rest is the bank's)
const BED_TINT = [.76, .9, .92];         // multiplies the bed's colour under the water (blue-green)
const BED_WET = .74;                     // the bank's brightness at the waterline (damp)
const BED_DEEP = [.09, .135, .135];      // the bed's colour in the middle (sRGB 0..1)
const BED_RUN = [.2, 1.6];               // m from the shore: the bed darkens to BED_DEEP over this run
const BED_GRAIN = .2;                    // relative strength of the silt's grain
/* ETC1S at its highest quality: 1.6 MB. UASTC + RDO + zstd keeps the painted strokes sharper up close but this map is noisy
   paint (grass strokes everywhere), so it stays near 7.5-8.5 MB even at RDO lambda 3 (measured); --uastc picks it anyway. */
const KTX_ENCODE = flag('--uastc') ? ['--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', '3', '--zstd', '19']
  : ['--encode', 'basis-lz', '--clevel', '4', '--qlevel', '255'];
/* places on the lawn (world.js at(x, z): metres east / south of the fire) */
const HATCH = { x0: 3.80, x1: 5.58, z0: .78, z1: 2.68, yaw: .03 };     // the painted planks and their stone frame (world.js HATCHQ 4.09..5.28 x 1.04..2.39, widened)
const CHAIR = { x: 2.56, z: 1.18, r: .98 };                             // world.js CHAIRQ: the chair's lump in the old model

const L = loadLand();
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6) + 's ', ...a);
const N = W * H, idx = (i, j) => j * W + ((i % W) + W) % W;
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* per-texel direction tables */
const cth = new Float64Array(H), sth = new Float64Array(H), cph = new Float64Array(W), sph = new Float64Array(W);
for (let j = 0; j < H; j++) { const th = (j + .5) / H * Math.PI; cth[j] = Math.cos(th); sth[j] = Math.sin(th); }
for (let i = 0; i < W; i++) { const ph = (i + .5) / W * 2 * Math.PI - Math.PI; cph[i] = Math.cos(ph); sph[i] = Math.sin(ph); }
const dirOf = (i, j) => [cth[j], sth[j] * cph[i], sth[j] * sph[i]];

/* a planet.bin grid at every texel: bilinear, wrapping in u, clamped in v (land.mjs tap) */
function gridUp(A, scale = 1, offset = 0) {
  const out = new Float32Array(N);
  for (let j = 0; j < H; j++) {
    const fv = (j + .5) / H * L.H - .5, j0 = Math.max(0, Math.min(L.H - 1, Math.floor(fv))), j1 = Math.min(L.H - 1, j0 + 1), b = Math.max(0, Math.min(1, fv - j0));
    for (let i = 0; i < W; i++) {
      const fu = (i + .5) / W * L.W - .5, i0 = Math.floor(fu), a = fu - i0, ia = ((i0 % L.W) + L.W) % L.W, ib = (ia + 1) % L.W;
      out[j * W + i] = offset + scale * ((A[j0 * L.W + ia] * (1 - a) + A[j0 * L.W + ib] * a) * (1 - b) + (A[j1 * L.W + ia] * (1 - a) + A[j1 * L.W + ib] * a) * b);
    }
  }
  return out;
}

/* ---------- 1. the old mesh, its paint, and a ray per texel ---------- */
const IMG = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];      // the map, sRGB 0..1, planar
const S = new Float32Array(N);                                                     // winning surface's radius - T (m)
const hit = new Uint8Array(N);
{
  const { NodeIO } = require('@gltf-transform/core');
  const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
  const draco3d = require('draco3dgltf');
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
  const prim = (await io.read(path.join(ROOT, 'assets/models/planet-hq.glb'))).getRoot().listMeshes()[0].listPrimitives()[0];
  const P = prim.getAttribute('POSITION').getArray(), UV = prim.getAttribute('TEXCOORD_0').getArray(), IDX = prim.getIndices().getArray();
  const { data: SRC, info } = await sharp(Buffer.from(prim.getMaterial().getBaseColorTexture().getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const SW = info.width, SH = info.height;
  log('old mesh', P.length / 3, 'vertices', IDX.length / 3, 'triangles; paint', SW + 'x' + SH);

  const TG = gridUp(L.T, L.tstep, L.tmin), best = new Float32Array(N).fill(1e9), SU = new Float32Array(N), SV = new Float32Array(N);
  const nv = P.length / 3, vu = new Float64Array(nv);
  for (let k = 0; k < nv; k++) vu[k] = (Math.atan2(P[3 * k + 2], P[3 * k + 1]) + Math.PI) / (2 * Math.PI);
  const vOf = (x, y, z) => Math.acos(Math.max(-1, Math.min(1, x / Math.hypot(x, y, z)))) / Math.PI;
  const poleHit = (ax, ay, az, bx, by, bz, cx, cy, cz, sx) => {      // does the ray along (sx, 0, 0) cross the triangle?
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2y = cy - ay, e2z = cz - az;
    const py = -sx * e2z, pz = sx * e2y, det = e1y * py + e1z * pz; if (Math.abs(det) < 1e-14) return false;
    const inv = 1 / det, b1 = (-ay * py - az * pz) * inv; if (b1 < 0 || b1 > 1) return false;
    const qx = -ay * e1z + az * e1y, b2 = sx * qx * inv; if (b2 < 0 || b1 + b2 > 1) return false;
    const qy = -az * e1x + ax * e1z, qz = -ax * e1y + ay * e1x; return ((cx - ax) * qx + e2y * qy + e2z * qz) * inv > 0;
  };
  const EPS = 1e-5, nt = IDX.length / 3;
  for (let f = 0; f < nt; f++) {
    const a = IDX[3 * f], b = IDX[3 * f + 1], c = IDX[3 * f + 2];
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2], bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2], cx = P[3 * c], cy = P[3 * c + 1], cz = P[3 * c + 2];
    let vmin = 1, vmax = 0;                                           // the v range: sample the edges (their arcs bulge toward the poles)
    for (let s = 0; s < 4; s++) {
      const t = s / 4;
      for (const v of [vOf(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t), vOf(bx + (cx - bx) * t, by + (cy - by) * t, bz + (cz - bz) * t), vOf(cx + (ax - cx) * t, cy + (ay - cy) * t, cz + (az - cz) * t)]) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    }
    const pN = poleHit(ax, ay, az, bx, by, bz, cx, cy, cz, 1), pS = poleHit(ax, ay, az, bx, by, bz, cx, cy, cz, -1);
    if (pN) vmin = 0; if (pS) vmax = 1;
    const j0 = Math.max(0, Math.floor(vmin * H - .5) - 1), j1 = Math.min(H - 1, Math.ceil(vmax * H - .5) + 1);
    let i0, i1;
    if (pN || pS) { i0 = 0; i1 = W - 1; }
    else {                                                            // the u range, unwrapped across the seam
      const u0 = vu[a]; let u1 = vu[b], u2 = vu[c];
      if (u1 - u0 > .5) u1 -= 1; else if (u1 - u0 < -.5) u1 += 1; if (u2 - u0 > .5) u2 -= 1; else if (u2 - u0 < -.5) u2 += 1;
      i0 = Math.floor(Math.min(u0, u1, u2) * W - .5) - 1; i1 = Math.ceil(Math.max(u0, u1, u2) * W - .5) + 1; if (i1 - i0 >= W) { i0 = 0; i1 = W - 1; }
    }
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const qx = -ay * e1z + az * e1y, qy = -az * e1x + ax * e1z, qz = -ax * e1y + ay * e1x, tq = e2x * qx + e2y * qy + e2z * qz;
    const ua = UV[2 * a], va = UV[2 * a + 1], ub = UV[2 * b], vb = UV[2 * b + 1], uc = UV[2 * c], vc = UV[2 * c + 1];
    for (let j = j0; j <= j1; j++) {
      const dx = cth[j], st = sth[j];
      for (let ii = i0; ii <= i1; ii++) {
        const i = ii < 0 ? ii + W : ii >= W ? ii - W : ii, dy = st * cph[i], dz = st * sph[i];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-14 && det < 1e-14) continue;
        const inv = 1 / det, b1 = (-ax * px - ay * py - az * pz) * inv; if (b1 < -EPS || b1 > 1 + EPS) continue;
        const b2 = (dx * qx + dy * qy + dz * qz) * inv; if (b2 < -EPS || b1 + b2 > 1 + EPS) continue;
        const t = tq * inv; if (t <= 0) continue;
        const k = j * W + i, dep = Math.abs(t - TG[k]);
        if (dep < best[k]) { best[k] = dep; S[k] = t - TG[k]; hit[k] = 1; const b0 = 1 - b1 - b2; SU[k] = ua * b0 + ub * b1 + uc * b2; SV[k] = va * b0 + vb * b1 + vc * b2; }
      }
    }
  }
  log('rays cast');
  /* the old paint at those points: Catmull-Rom, clamped to the 2 x 2 texels round the point (sharp, no halos) */
  const cr = (t) => { const t2 = t * t, t3 = t2 * t; return [-.5 * t3 + t2 - .5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + .5 * t, .5 * t3 - .5 * t2]; };
  for (let k = 0; k < N; k++) {
    if (!hit[k]) continue;
    const x = SU[k] * SW - .5, y = SV[k] * SH - .5, xi = Math.floor(x), yi = Math.floor(y), wx = cr(x - xi), wy = cr(y - yi);
    for (let ch = 0; ch < 3; ch++) {
      let s = 0, lo = 1e9, hi = -1e9;
      for (let m = 0; m < 4; m++) {
        const yy = Math.min(SH - 1, Math.max(0, yi - 1 + m)); let r = 0;
        for (let n = 0; n < 4; n++) { const xx = Math.min(SW - 1, Math.max(0, xi - 1 + n)), v = SRC[(yy * SW + xx) * 3 + ch]; r += v * wx[n]; if ((m === 1 || m === 2) && (n === 1 || n === 2)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        s += r * wy[m];
      }
      IMG[ch][k] = Math.min(hi, Math.max(lo, s)) / 255;
    }
  }
  log('paint sampled');
}

/* ---------- image tools (planar Float32, wrap in u, clamp in v) ---------- */
function boxH(src, dst, r) {
  const n = 2 * r + 1;
  for (let j = 0; j < H; j++) {
    const o = j * W; let s = 0;
    for (let d = -r; d <= r; d++) s += src[o + ((d % W) + W) % W];
    for (let i = 0; i < W; i++) { dst[o + i] = s / n; s += src[o + (i + r + 1) % W] - src[o + ((i - r) % W + W) % W]; }
  }
}
function boxV(src, dst, r) {
  const n = 2 * r + 1, col = new Float32Array(H);
  for (let i = 0; i < W; i++) {
    let s = 0; const at = (j) => src[Math.min(H - 1, Math.max(0, j)) * W + i];
    for (let d = -r; d <= r; d++) s += at(d);
    for (let j = 0; j < H; j++) { col[j] = s / n; s += at(j + r + 1) - at(j - r); }
    for (let j = 0; j < H; j++) dst[j * W + i] = col[j];
  }
}
/* gaussian-like blur (three box passes each way); in place when `inPlace` */
function blur(a, sigma, inPlace = false) {
  const r = Math.max(1, Math.round((Math.sqrt(12 * sigma * sigma / 3 + 1) - 1) / 2)), t = new Float32Array(N), o = inPlace ? a : Float32Array.from(a);
  for (let p = 0; p < 3; p++) { boxH(o, t, r); boxV(t, o, r); }
  return o;
}
/* normalised blur: the local mean of the texels where w > 0 */
function nblur(planes, w, sigma) {
  const bw = blur(w, sigma);
  return planes.map((a) => { const b = new Float32Array(N); for (let k = 0; k < N; k++) b[k] = a[k] * w[k]; blur(b, sigma, true); for (let k = 0; k < N; k++) b[k] = bw[k] > 1e-6 ? b[k] / bw[k] : 0; return b; });
}
/* push-pull: fill the texels where w = 0 with a smooth continuation of the others */
function pushPull(planes, w0) {
  const lv = [{ w: Float32Array.from(w0), c: planes.map((p) => Float32Array.from(p)), W, H }];
  while (lv[lv.length - 1].H > 2) {
    const a = lv[lv.length - 1], w2 = a.W >> 1, h2 = a.H >> 1, w = new Float32Array(w2 * h2), c = a.c.map(() => new Float32Array(w2 * h2));
    for (let j = 0; j < h2; j++) for (let i = 0; i < w2; i++) {
      let sw = 0; const s = [0, 0, 0];
      for (let q = 0; q < 4; q++) { const k = (2 * j + (q >> 1)) * a.W + 2 * i + (q & 1), ww = a.w[k]; sw += ww; for (let ch = 0; ch < c.length; ch++) s[ch] += a.c[ch][k] * ww; }
      const k2 = j * w2 + i; w[k2] = Math.min(1, sw / 2); for (let ch = 0; ch < c.length; ch++) c[ch][k2] = sw > 0 ? s[ch] / sw : 0;
    }
    lv.push({ w, c, W: w2, H: h2 });
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const a = lv[l], b = lv[l + 1];
    for (let j = 0; j < a.H; j++) {
      const fv = (j + .5) / 2 - .5, j0 = Math.max(0, Math.min(b.H - 1, Math.floor(fv))), j1 = Math.min(b.H - 1, j0 + 1), bv = Math.max(0, Math.min(1, fv - j0));
      for (let i = 0; i < a.W; i++) {
        const k = j * a.W + i, ww = Math.min(1, a.w[k]); if (ww >= 1) continue;
        const fu = (i + .5) / 2 - .5, i0 = Math.floor(fu), au = fu - i0, ia = ((i0 % b.W) + b.W) % b.W, ib = (ia + 1) % b.W;
        for (let ch = 0; ch < a.c.length; ch++) {
          const C = b.c[ch], up = (C[j0 * b.W + ia] * (1 - au) + C[j0 * b.W + ib] * au) * (1 - bv) + (C[j1 * b.W + ia] * (1 - au) + C[j1 * b.W + ib] * au) * bv;
          a.c[ch][k] = a.c[ch][k] * ww + up * (1 - ww);
        }
      }
    }
    lv[l + 1] = null;
  }
  return lv[0].c;
}
/* distance (texels, chamfer 1 / sqrt 2) to the nearest texel where m is set */
function distTo(m) {
  const D = new Float32Array(N); for (let k = 0; k < N; k++) D[k] = m[k] ? 0 : 1e6;
  const S2 = Math.SQRT2;
  for (let rep = 0; rep < 2; rep++) {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i; let d = D[k]; if (d === 0) continue;
      const l = idx(i - 1, j); if (D[l] + 1 < d) d = D[l] + 1;
      if (j > 0) { const u = (j - 1) * W; d = Math.min(d, D[u + i] + 1, D[u + (i + W - 1) % W] + S2, D[u + (i + 1) % W] + S2); }
      D[k] = d;
    }
    for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
      const k = j * W + i; let d = D[k]; if (d === 0) continue;
      const r = idx(i + 1, j); if (D[r] + 1 < d) d = D[r] + 1;
      if (j < H - 1) { const u = (j + 1) * W; d = Math.min(d, D[u + i] + 1, D[u + (i + W - 1) % W] + S2, D[u + (i + 1) % W] + S2); }
      D[k] = d;
    }
  }
  return D;
}
/* 4-connected components of the texels where m is set: labels (0 = not set) and sizes */
function components(m) {
  const lab = new Int32Array(N), sizes = [0], q = new Int32Array(N);
  let n = 0;
  for (let s = 0; s < N; s++) {
    if (!m[s] || lab[s]) continue;
    n++; let h = 0, t = 0; q[t++] = s; lab[s] = n;
    while (h < t) {
      const k = q[h++], j = (k / W) | 0, i = k - j * W;
      const a = j * W + (i + 1) % W, b = j * W + (i + W - 1) % W;
      if (m[a] && !lab[a]) { lab[a] = n; q[t++] = a; } if (m[b] && !lab[b]) { lab[b] = n; q[t++] = b; }
      if (j > 0 && m[k - W] && !lab[k - W]) { lab[k - W] = n; q[t++] = k - W; } if (j < H - 1 && m[k + W] && !lab[k + W]) { lab[k + W] = n; q[t++] = k + W; }
    }
    sizes.push(t);
  }
  return { lab, sizes };
}
/* keep the parts of m whose size passes the test */
function bySize(m, keep) { const { lab, sizes } = components(m); const o = new Uint8Array(N); for (let k = 0; k < N; k++) if (m[k] && keep(sizes[lab[k]])) o[k] = 1; return o; }
function rgb8(planes, w, h) {
  const buf = Buffer.alloc(w * h * 3);
  for (let k = 0; k < w * h; k++) for (let ch = 0; ch < 3; ch++) buf[3 * k + ch] = Math.max(0, Math.min(255, Math.round(planes[ch][k] * 255)));
  return buf;
}
async function savePng(planes, file, w = W, h = H) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(rgb8(planes, w, h), { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 9 }).toFile(file);
}
const hsv = (k) => { const r = IMG[0][k], g = IMG[1][k], b = IMG[2][k], mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn; let h = 0;
  if (c > 1e-6) h = mx === r ? ((g - b) / c + 6) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4; return [h * 60, mx > 0 ? c / mx : 0, mx]; };
const isLeaf = (k) => { const [h, s, v] = hsv(k); return h > 14 && h < 56 && s > .72 && v > .5; };                                   // orange-yellow canopy (not the dirt: s ~ .5)
const isGreen = (k) => { const [h, s] = hsv(k); return h > 44 && h < 170 && s > .08; };                                             // lawn, moss, the olive smudges
const isWater = (k) => { const r = IMG[0][k], g = IMG[1][k], b = IMG[2][k], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return (g > r * 1.45 + .03 && b > r * 1.45 + .03 && b > .22) || (mn > .62 && mx - mn < .16); };                                 // painted water, its white foam
const isRock = (k) => { const [h, s, v] = hsv(k); return (h > 200 && h < 320 && s < .4 && v > .18) || (s < .12 && v > .25); };    // purple-grey stone

/* ---------- 2. what is not ground ---------- */
/* the lakes: metres inside the rim (land.lakeAt), only near them */
const LK = new Float32Array(N).fill(-1e3);
for (const lake of L.lakes) {
  const cv = Math.acos(lake.c[0]) / Math.PI, cu = (Math.atan2(lake.c[2], lake.c[1]) + Math.PI) / (2 * Math.PI), span = 6 / L.R / Math.PI;      // 6 m round its centre
  const j0 = Math.max(0, Math.floor((cv - span) * H)), j1 = Math.min(H - 1, Math.ceil((cv + span) * H)), du = span / 2 / Math.max(.05, Math.sin(cv * Math.PI));
  for (let j = j0; j <= j1; j++) for (let ii = Math.floor((cu - du) * W); ii <= Math.ceil((cu + du) * W); ii++) { const k = idx(ii, j), v = L.lakeAt(dirOf(k % W, j)); if (v > LK[k]) LK[k] = v; }
}
log('lakes measured');
const OUT_OF_LAKE = LAKE_BAND[1];                 // holes and donors only on the dry side of this
/* local detail energy, and how much the detail runs one way (structure tensor) */
const E = new Float32Array(N), C = new Float32Array(N);
{
  const Y = new Float32Array(N); for (let k = 0; k < N; k++) Y[k] = .2126 * IMG[0][k] + .7152 * IMG[1][k] + .0722 * IMG[2][k];
  const b = blur(Y, 1.5); for (let k = 0; k < N; k++) E[k] = (Y[k] - b[k]) ** 2; blur(E, 6, true); for (let k = 0; k < N; k++) E[k] = Math.sqrt(E[k]);
  const jxx = b, jyy = new Float32Array(N), jxy = new Float32Array(N);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, gx = (Y[idx(i + 1, j)] - Y[idx(i - 1, j)]) * .5, gy = (Y[Math.min(H - 1, j + 1) * W + i] - Y[Math.max(0, j - 1) * W + i]) * .5;
    jxx[k] = gx * gx; jyy[k] = gy * gy; jxy[k] = gx * gy;
  }
  blur(jxx, 4, true); blur(jyy, 4, true); blur(jxy, 4, true);
  for (let k = 0; k < N; k++) { const t = jxx[k] + jyy[k]; C[k] = t > 1e-7 ? Math.sqrt((jxx[k] - jyy[k]) ** 2 + 4 * jxy[k] ** 2) / t : 0; }
}
log('detail measured');

const hole = new Uint8Array(N);
for (let k = 0; k < N; k++) if (!hit[k] || (S[k] > DEPTH_TOL && LK[k] < OUT_OF_LAKE)) hole[k] = 1;
{
  /* footprints of standing things (widened) */
  const foot = new Uint8Array(N);
  { const HUG = gridUp(L.HU, L.hstep), f0 = new Uint8Array(N); for (let k = 0; k < N; k++) f0[k] = HUG[k] > HU_FOOT ? 1 : 0; const d = distTo(f0); for (let k = 0; k < N; k++) foot[k] = d[k] <= FOOT_GROW ? 1 : 0; }
  const smudge = new Uint8Array(N), speck = new Uint8Array(N), ER = blur(E, 120);
  for (let k = 0; k < N; k++) {
    if (hole[k] || LK[k] >= OUT_OF_LAKE) continue;
    if (foot[k] && (isLeaf(k) || isRock(k))) { hole[k] = 1; continue; }
    if (isLeaf(k)) speck[k] = 1;
    if (isWater(k)) { hole[k] = 1; continue; }                                      // the old water's paint beyond the rim table, puddles
    if (E[k] < SMUDGE_E && isGreen(k) && (foot[k] || ER[k] > SMUDGE_REGION || E[k] < SMUDGE_REL * ER[k])) smudge[k] = 1;
  }
  const sp = bySize(speck, (n) => n <= MAX_SPECK), su = bySize(smudge, (n) => n >= MIN_SMUDGE);
  for (let k = 0; k < N; k++) if (sp[k] || su[k]) hole[k] = 1;
}
/* the hatch and the chair spot */
for (let j = Math.floor(H * .3); j < H * .7; j++) for (let i = 0; i < W; i++) {
  const d = dirOf(i, j); if (d[1] < .6) continue;
  const [x, z] = L.mapOf(d), c = Math.cos(HATCH.yaw), s = Math.sin(HATCH.yaw), cx = (HATCH.x0 + HATCH.x1) / 2, cz = (HATCH.z0 + HATCH.z1) / 2;
  const lx = (x - cx) * c + (z - cz) * s, lz = -(x - cx) * s + (z - cz) * c;
  if ((Math.abs(lx) <= (HATCH.x1 - HATCH.x0) / 2 && Math.abs(lz) <= (HATCH.z1 - HATCH.z0) / 2) || Math.hypot(x - CHAIR.x, z - CHAIR.z) <= CHAIR.r) hole[j * W + i] = 1;
}
/* the skirt: texels near a hole that look more like the object than like the ground round them */
{
  const dh = distTo(hole), objW = new Float32Array(N), grW = new Float32Array(N);
  for (let k = 0; k < N; k++) { objW[k] = hole[k] && hit[k] && S[k] > DEPTH_TOL ? 1 : 0; grW[k] = !hole[k] && dh[k] > SKIRT && LK[k] < OUT_OF_LAKE ? 1 : 0; }
  const obj = nblur(IMG, objW, 4), gr = nblur(IMG, grW, 12);
  for (let k = 0; k < N; k++) {
    if (hole[k] || dh[k] > SKIRT || LK[k] >= OUT_OF_LAKE) continue;
    let dO = 0, dG = 0; for (let ch = 0; ch < 3; ch++) { dO += (IMG[ch][k] - obj[ch][k]) ** 2; dG += (IMG[ch][k] - gr[ch][k]) ** 2; }
    if (dO < dG) hole[k] = 2;
  }
  for (let k = 0; k < N; k++) if (hole[k] === 2) hole[k] = 1;
}
/* small ground islands inside holes go with them; then every hole is widened a little */
{
  const valid = new Uint8Array(N); for (let k = 0; k < N; k++) valid[k] = hole[k] ? 0 : 1;
  const isl = bySize(valid, (n) => n < MIN_ISLAND); for (let k = 0; k < N; k++) if (isl[k]) hole[k] = 1;
  const d = distTo(hole); for (let k = 0; k < N; k++) if (d[k] <= GROW && LK[k] < OUT_OF_LAKE) hole[k] = 1;
}
{ let nh = 0; for (let k = 0; k < N; k++) nh += hole[k]; log('holes:', (100 * nh / N).toFixed(1) + '% of the map'); }
if (DEBUG) {
  await savePng(IMG, path.join(DEBUG, 'raw.png'));
  await savePng(IMG.map((p, ch) => Float32Array.from(p, (v, k) => hole[k] ? (ch === 0 ? 1 : v * .3) : v)), path.join(DEBUG, 'holes.png'));
  await savePng([E, C, C].map((p, ch) => Float32Array.from(p, (v) => ch ? v : v * 12)), path.join(DEBUG, 'energy_coherence.png'));
  const ER = blur(E, 120); await savePng([ER, ER, ER].map((p) => Float32Array.from(p, (v) => v * 18)), path.join(DEBUG, 'energy_region.png'));
}

/* ---------- 3. fill the holes: a smooth colour from round them + cloned painted detail ---------- */
const donor = new Uint8Array(N), lfValid = new Float32Array(N);
{
  for (let k = 0; k < N; k++) lfValid[k] = !hole[k] && LK[k] < OUT_OF_LAKE - .04 ? 1 : 0;
  const dh = distTo(Uint8Array.from(lfValid, (v) => v ? 0 : 1));
  for (let k = 0; k < N; k++) { const j = (k / W) | 0; donor[k] = dh[k] > 2 && j >= POLE_CAP && j < H - POLE_CAP ? 1 : 0; }
}
const SAND = (() => {                                         // the old painted dirt's colour (the yard round the hatch, the paths)
  const s = [0, 0, 0]; let n = 0;
  for (let k = 0; k < N; k++) { if (!donor[k]) continue; const [h, sa, v] = hsv(k); if (h > 22 && h < 42 && sa > .35 && sa < .68 && v > .35 && v < .75) { s[0] += IMG[0][k]; s[1] += IMG[1][k]; s[2] += IMG[2][k]; n++; } }
  return s.map((x) => x / Math.max(1, n));
})();
const LF = pushPull(IMG, lfValid); for (const p of LF) blur(p, SIG_LF, true);
log('smooth colour pushed in');
const SB = BLOCK / 2, NBI = W / SB, NBJ = H / SB + 1;          // block (bi, bj) covers columns bi*SB .. +BLOCK, rows (bj-1)*SB .. +BLOCK
const offX = new Int16Array(NBI * NBJ), offY = new Int16Array(NBI * NBJ), has = new Uint8Array(NBI * NBJ);
{
  const cand = [];
  for (const r of [36, 52, 72, 96, 130, 175, 235, 320, 430, 580, 780]) for (let a = 0; a < 16; a++) { const t = (a + (r % 7) / 7) / 16 * 2 * Math.PI; cand.push([Math.round(r * Math.cos(t)), Math.round(r * Math.sin(t)), false]); }
  const pts = []; for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) pts.push([Math.round(x * (BLOCK - 1) / 4), Math.round(y * (BLOCK - 1) / 4)]);
  const used = new Map();                                     // how often a donor offset is used (so a big hole is not one patch copied)
  let placed = 0, failed = 0;
  for (let bj = 0; bj < NBJ; bj++) for (let bi = 0; bi < NBI; bi++) {
    const b = bj * NBI + bi, x0 = bi * SB, y0 = (bj - 1) * SB; let any = false;
    for (let y = Math.max(0, y0); y < Math.min(H, y0 + BLOCK) && !any; y += 2) for (let x = x0; x < x0 + BLOCK; x += 2) if (hole[idx(x, y)]) { any = true; break; }
    if (!any) continue;
    const tgt = pts.map(([px, py]) => { const k = idx(x0 + px, Math.min(H - 1, Math.max(0, y0 + py))); return [LF[0][k], LF[1][k], LF[2][k]]; });
    const neigh = [b - 1, b - NBI, b - NBI - 1, b - NBI + 1].filter((n) => n >= 0 && has[n]).map((n) => [offX[n], offY[n], true]);
    let bestS = 1e9, bo = null;
    for (const [dx, dy, coh] of [...neigh, ...cand]) {
      let s = 0, ok = true;
      for (let q = 0; q < pts.length; q++) {
        const y = y0 + pts[q][1] + dy; if (y < 0 || y >= H) { ok = false; break; }
        const k = idx(x0 + pts[q][0] + dx, y); if (!donor[k]) { ok = false; break; }
        const t = tgt[q]; s += (LF[0][k] - t[0]) ** 2 + (LF[1][k] - t[1]) ** 2 * 1.4 + (LF[2][k] - t[2]) ** 2 + (E[k] < SMUDGE_E * 1.4 ? .004 : 0) + (C[k] > SMEAR_C * .9 ? .003 : 0);
      }
      if (!ok) continue;
      s = s / pts.length + 2e-9 * (dx * dx + dy * dy) - (coh ? .0012 : 0) + .0008 * Math.sqrt(used.get(dx * 4096 + dy) || 0);
      if (s < bestS) { bestS = s; bo = [dx, dy]; }
    }
    if (bo) { offX[b] = bo[0]; offY[b] = bo[1]; has[b] = 1; used.set(bo[0] * 4096 + bo[1], (used.get(bo[0] * 4096 + bo[1]) || 0) + 1); placed++; } else failed++;
  }
  log('clone blocks:', placed, 'placed,', failed, 'without a donor (smooth colour only)');
}
/* each hole texel: its smooth colour + the detail of its (up to) 4 blocks' donors, same offsets merged, blended so the
   detail keeps its contrast (sum w d / sqrt(sum w^2)). Donors are never holes, so the map can be written in place. */
{
  const win = new Float32Array(BLOCK); for (let t = 0; t < BLOCK; t++) win[t] = Math.sin(Math.PI * (t + .5) / BLOCK) ** 2;
  const ox = [0, 0, 0, 0], oy = [0, 0, 0, 0], ow = [0, 0, 0, 0];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; if (!hole[k]) continue;
    const bi1 = Math.floor(i / SB), bj1 = Math.floor(j / SB) + 1; let m = 0, wsum = 0;
    for (let q = 0; q < 4; q++) {
      const bj = bj1 - 1 + (q >> 1), bi = bi1 - 1 + (q & 1); if (bj < 0 || bj >= NBJ) continue;
      const bb = bj * NBI + ((bi % NBI) + NBI) % NBI; if (!has[bb]) continue;
      const w = win[i - bi * SB] * win[j - (bj - 1) * SB], jy = j + offY[bb]; if (w <= 0 || jy < 0 || jy >= H || !donor[idx(i + offX[bb], jy)]) continue;
      let f = -1; for (let n = 0; n < m; n++) if (ox[n] === offX[bb] && oy[n] === offY[bb]) f = n;
      if (f < 0) { ox[m] = offX[bb]; oy[m] = offY[bb]; ow[m] = w; m++; } else ow[f] += w; wsum += w;
    }
    const d = [0, 0, 0];
    if (m) {
      let w2 = 0; for (let n = 0; n < m; n++) { ow[n] /= wsum; w2 += ow[n] * ow[n]; }
      const nrm = 1 / Math.sqrt(w2);
      for (let n = 0; n < m; n++) { const q = idx(i + ox[n], j + oy[n]); for (let ch = 0; ch < 3; ch++) d[ch] += (IMG[ch][q] - LF[ch][q]) * ow[n] * nrm; }
    }
    for (let ch = 0; ch < 3; ch++) IMG[ch][k] = LF[ch][k] + d[ch];
  }
}
log('holes filled');

/* ---------- 4. the lake beds ---------- */
{
  /* true distance to the shore (m), from the rim polygon densified to 0.5 degree */
  const DIN = new Float32Array(N), zone = [];
  for (let k = 0; k < N; k++) if (LK[k] > LAKE_BAND[0]) zone.push(k);
  const rims = L.lakes.map((lake) => {
    const pts = [], M = lake.rim.length * 10;
    for (let s = 0; s < M; s++) {
      const a = s / M * 2 * Math.PI, f = s / 10, i0 = Math.floor(f) % lake.rim.length, t = f - Math.floor(f), ang = (lake.rim[i0] * (1 - t) + lake.rim[(i0 + 1) % lake.rim.length] * t) / L.R;
      pts.push([0, 1, 2].map((q) => lake.c[q] * Math.cos(ang) + (lake.e1[q] * Math.cos(a) + lake.e2[q] * Math.sin(a)) * Math.sin(ang)));
    }
    return pts;
  });
  for (const k of zone) {
    if (LK[k] <= 0) continue;
    const d = dirOf(k % W, (k / W) | 0); let best = -2;
    for (const pts of rims) for (const p of pts) { const c = d[0] * p[0] + d[1] * p[1] + d[2] * p[2]; if (c > best) best = c; }
    DIN[k] = Math.acos(Math.min(1, best)) * L.R;
  }
  const DEEP = new Float32Array(N); for (const k of zone) DEEP[k] = sm(BED_RUN[0], BED_RUN[1], DIN[k]);
  blur(DEEP, 8, true);                                        // no creases where the shore's nearest point jumps
  /* value noise in world space (metres), for the silt */
  const hash = (x, y, z) => { let h = (x * 374761393 + y * 668265263 + z * 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const vnoise = (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), fx = x - xi, fy = y - yi, fz = z - zi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), u), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u), v), l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u), v), w) * 2 - 1;
  };
  for (const k of zone) {
    const lk = LK[k], d = dirOf(k % W, (k / W) | 0), x = d[0] * L.R, y = d[1] * L.R, z = d[2] * L.R;
    const wet = sm(LAKE_BAND[0], .0, lk), under = sm(-.03, .08, lk), deep = DEEP[k], fade = sm(LAKE_BAND[0], LAKE_BAND[1], lk);
    const grain = vnoise(x * 34, y * 34, z * 34) * .5 + vnoise(x * 13 + 7, y * 13, z * 13) * .35 + vnoise(x * 4.5, y * 4.5 + 3, z * 4.5) * .3;
    const peb = Math.max(0, vnoise(x * 22 + 11, y * 22, z * 22 - 5) - .55) * 2.2, pebL = vnoise(x * 9 - 2, y * 9, z * 9) > 0 ? .5 : -.6;
    const g = 1 + (grain * BED_GRAIN + peb * pebL * .35) * (1 - .55 * deep);
    for (let ch = 0; ch < 3; ch++) {
      let c = (LF[ch][k] * (1 - BED_SAND * under) + SAND[ch] * BED_SAND * under) * (1 - (1 - BED_WET) * wet) * (1 - (1 - BED_TINT[ch]) * under);
      c = (c * (1 - deep) + BED_DEEP[ch] * deep) * g;
      IMG[ch][k] = IMG[ch][k] * (1 - fade) + Math.max(0, c) * fade;
    }
  }
}
log('lake beds painted');
/* the poles: the last POLE_FADE rows fade to their ring's mean, so no pinwheel meets at a pole (in any mip level) */
for (const top of [true, false]) {
  const ring = top ? POLE_FADE : H - 1 - POLE_FADE, mean = [0, 1, 2].map((ch) => { let s = 0; for (let i = 0; i < W; i++) s += IMG[ch][ring * W + i]; return s / W; });
  for (let r = 0; r < POLE_FADE; r++) { const j = top ? r : H - 1 - r, t = sm(.15, 1, r / POLE_FADE); for (let i = 0; i < W; i++) for (let ch = 0; ch < 3; ch++) IMG[ch][j * W + i] = IMG[ch][j * W + i] * t + mean[ch] * (1 - t); }
}
if (DEBUG) await savePng(IMG, path.join(DEBUG, 'out.png'));

/* ---------- 5. the files ---------- */
const OUT = {
  png: path.join(ROOT, 'assets-src/work/ground_albedo.png'),
  ktx: path.join(ROOT, 'public/models/terrain/ground_albedo.ktx2'),
  ktx2k: path.join(ROOT, 'public/models/terrain/ground_albedo_2k.ktx2'),
};
const base = rgb8(IMG, W, H);
for (const p of IMG) p.fill(0);                               // (the planes are no longer needed)
await sharp(base, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 9 }).toFile(OUT.png);
log('wrote', path.relative(ROOT, OUT.png));
/* mip levels: down to 64 texels high each is a lanczos3 resize of the full map in (roughly) linear light, with the map's
   columns wrapped round on both sides first so the seam at u = 0/1 is filtered like any other place; the smaller ones are
   2 x 2 means of the level above (in linear light). Rows are never wrapped (the poles are not neighbours). */
async function level(L) {
  const w = W >> L, h = Math.max(1, H >> L), pad = Math.min(W, 4 << L);
  const wrapped = Buffer.alloc((W + 2 * pad) * H * 3);
  for (let j = 0; j < H; j++) { const row = j * W * 3, o = j * (W + 2 * pad) * 3;
    base.copy(wrapped, o, row + (W - pad) * 3, row + W * 3); base.copy(wrapped, o + pad * 3, row, row + W * 3); base.copy(wrapped, o + (pad + W) * 3, row, row + pad * 3); }
  const big = await sharp(wrapped, { raw: { width: W + 2 * pad, height: H, channels: 3 } }).gamma(2.2).resize((W + 2 * pad) >> L, h, { kernel: 'lanczos3', fit: 'fill' }).raw().toBuffer();
  const out = Buffer.alloc(w * h * 3), bw = (W + 2 * pad) >> L, p0 = pad >> L;
  for (let j = 0; j < h; j++) big.copy(out, j * w * 3, (j * bw + p0) * 3, (j * bw + p0 + w) * 3);
  return { w, h, data: out };
}
const toLin = new Float32Array(256).map((_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
const toSrgb = (x) => Math.round(255 * Math.max(0, Math.min(1, x <= .0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - .055)));
function half({ w, h, data }) {
  const w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1), out = Buffer.alloc(w2 * h2 * 3);
  for (let j = 0; j < h2; j++) for (let i = 0; i < w2; i++) for (let ch = 0; ch < 3; ch++) {
    let s = 0, n = 0;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const x = Math.min(w - 1, 2 * i + di), y = Math.min(h - 1, 2 * j + dj); s += toLin[data[(y * w + x) * 3 + ch]]; n++; }
    out[(j * w2 + i) * 3 + ch] = toSrgb(s / n);
  }
  return { w: w2, h: h2, data: out };
}
const levels = [{ w: W, h: H, data: base }];
for (let L = 1; (W >> L) >= 1; L++) levels.push((H >> L) >= 64 ? await level(L) : half(levels[L - 1]));
log('mip levels', levels.map((l) => l.w + 'x' + l.h).join(' '));
if (DEBUG) await sharp(levels[1].data, { raw: { width: levels[1].w, height: levels[1].h, channels: 3 } }).png().toFile(path.join(DEBUG, 'level1.png'));

if (!flag('--no-ktx')) {
  const KTX = path.join(ROOT, 'tools/ktx/bin/ktx'), env = { ...process.env, LD_LIBRARY_PATH: path.join(ROOT, 'tools/ktx/lib') };
  const tmp = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'groundbake-'));
  const files = [];
  for (let L = 0; L < levels.length; L++) { const f = path.join(tmp, `level${L}.png`); await sharp(levels[L].data, { raw: { width: levels[L].w, height: levels[L].h, channels: 3 } }).png({ compressionLevel: 1 }).toFile(f); files.push(f); }
  const encode = (inputs, out) => {
    execFileSync(KTX, ['create', '--format', 'R8G8B8_SRGB', '--assign-tf', 'srgb', '--levels', String(inputs.length), ...KTX_ENCODE, '--threads', '3', ...inputs, out], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    log('wrote', path.relative(ROOT, out), (fs.statSync(out).size / 1048576).toFixed(2), 'MB');
  };
  encode(files, OUT.ktx);
  encode(files.slice(1), OUT.ktx2k);
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ---------- 6. the pictures to judge it by: scripts/bake/qc.mjs (also runs on its own, from the files written above) ---------- */
if (!flag('--no-qc')) await (await import('./bake/qc.mjs')).renderQC({ map: flag('--no-ktx') ? 'png' : 'ktx2', log });

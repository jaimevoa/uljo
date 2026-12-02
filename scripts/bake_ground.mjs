#!/usr/bin/env node
/* Bake the painted GROUND of the old fused planet (assets/models/planet-hq.glb) into one equirectangular albedo map
   for the new terrain (public/models/terrain/terrain.glb).

     node scripts/bake_ground.mjs            -> public/models/terrain/ground_albedo.ktx2      4096 x 2048, sRGB, mipmapped
                                                public/models/terrain/ground_albedo_2k.ktx2   2048 x 1024 (phones)
                                                assets-src/work/ground_albedo.png             the 4096 map, for inspection
                                                assets-src/qc/ground_bake.png, ground_bake_view.png  (scripts/bake/qc.mjs)
     options: --no-ktx (skip the KTX2 encode)   --no-qc (skip the QC renders)   --debug <dir> (write the masks)

   Texture coordinate (the same mapping as planet.bin's grid; the poles are on +-X, the camp (0,1,0) is the image centre):
       d = normalize(worldPos);  u = (atan(d.z, d.y) + PI) / (2 PI);  v = acos(d.x) / PI      (v = 0 at d.x = +1, the top row)
       sampler: RepeatWrapping in u, ClampToEdge in v.  Texel (i, j) is centred on u = (i + .5) / W, v = (j + .5) / H.

   Method
   1. Rays, not rasterised triangles: for every texel the ray from the planet's centre along its direction d is intersected
      with every old triangle whose (u, v) box covers it (exact Moller-Trumbore, so the u = 0/1 wrap and the poles need no
      special case). Of all the surfaces the ray crosses (ground, a canopy, a roof, a rock) the one whose radius is closest to
      the land data's ground radius T(d) (planet.bin, bilinear like land.ground) is the ground there. Its texture coordinate
      comes from the hit's barycentrics; the old 4096^2 base colour is read there with a clamped Catmull-Rom filter (the old
      paint is ~0.7 source texels per output texel at the camp, so a sharp reconstruction keeps the painted strokes crisp).
   2. What is not ground becomes a hole:
        - the winning surface is more than DEPTH_TOL above T (trunks, rocks, stumps, the cabin, which had no ground under it);
        - the object's skirt round it: texels near a hole whose colour is closer to the object's than to the ground round it;
        - inside the footprint of something tall (hull > HU_FOOT in planet.bin): object colours (orange canopy, purple-grey
          rock) and the smudged, detail-less paint the old generator left under the canopies (low local detail energy);
        - the painted hatch (HATCH) and the old chair spot (CHAIR), as boxes on the lawn.
      Holes are filled like a healing brush: a smooth low-frequency colour (push-pull from the ground round the hole) plus
      painted detail cloned from nearby ground of a matching colour (32-texel blocks, half-overlapping, each with its own
      donor offset, blended so that the detail keeps its contrast).
   3. The lakes (lakeAt(d) > 0) had painted water: inside, past a thin band that keeps the old wet rim, the colour becomes a
      lake bed: the bank's colour continued inward, tinted blue-green and darkened toward the middle, with detail cloned from
      the old painted dirt and faded with depth.
   4. Mip levels are made here (2 x 2 box in linear light, so nothing crosses the u = 0/1 seam or the poles) and handed to the
      KTX CLI (tools/ktx) as the levels of an sRGB texture.                                                              */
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
const SMUDGE_E = .022;                   // local detail energy (luma, 0..1) under which paint inside a footprint is a smudge
const MIN_ISLAND = 600;                  // texels: ground islands smaller than this inside a hole are taken with it
const MIN_HOLE_SMUDGE = 900;             // texels: smudge patches smaller than this are left alone
const SIG_LF = 10;                       // texels: low-frequency / detail split for the fill
const BLOCK = 32;                        // texels: clone blocks (half-overlapping)
const LAKE_KEEP = .05;                   // m inside the rim: the old painted wet rim is kept up to here...
const LAKE_BLEND = .16;                  // ...and blends into the bed by here
const LAKE_DARK = [.15, 1.6];            // m inside the rim: the bed darkens over this run
const BED_TINT = [.62, .80, .78];        // multiplies the bank's colour under the water (blue-green)
const BED_DEEP = [.085, .125, .125];     // the bed colour in the middle (sRGB 0..1)
/* places on the lawn (world.js at(x, z): metres east / south of the fire) */
const HATCH = { x0: 3.80, x1: 5.58, z0: .78, z1: 2.68, yaw: .03 };     // the painted planks and their stone frame (world.js HATCHQ + its frame)
const CHAIR = { x: 2.56, z: 1.18, r: .98 };                             // world.js CHAIRQ: the chair's lump, taken out of the old model

const L = loadLand();
const T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6) + 's ', ...a);
const N = W * H, idx = (i, j) => j * W + ((i % W) + W) % W;

/* ---------- 1. the old mesh and its paint ---------- */
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
const draco3d = require('draco3dgltf');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
const oldDoc = await io.read(path.join(ROOT, 'assets/models/planet-hq.glb'));
const prim = oldDoc.getRoot().listMeshes()[0].listPrimitives()[0];
const P = prim.getAttribute('POSITION').getArray(), UV = prim.getAttribute('TEXCOORD_0').getArray(), IDX = prim.getIndices().getArray();
const baseImg = prim.getMaterial().getBaseColorTexture().getImage();
const { data: SRC, info: srcInfo } = await sharp(Buffer.from(baseImg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const SW = srcInfo.width, SH = srcInfo.height;
log('old mesh', P.length / 3, 'vertices', IDX.length / 3, 'triangles; paint', SW + 'x' + SH);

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
const TG = gridUp(L.T, L.tstep, L.tmin), HUG = gridUp(L.HU, L.hstep);

/* ---------- 2. rays from the centre: the surface nearest the ground at every texel ---------- */
const best = new Float32Array(N).fill(1e9), hitR = new Float32Array(N), SU = new Float32Array(N), SV = new Float32Array(N), TRI = new Int32Array(N).fill(-1);
{
  const nv = P.length / 3, vu = new Float64Array(nv);
  for (let k = 0; k < nv; k++) vu[k] = (Math.atan2(P[3 * k + 2], P[3 * k + 1]) + Math.PI) / (2 * Math.PI);
  const vOf = (x, y, z) => Math.acos(Math.max(-1, Math.min(1, x / Math.hypot(x, y, z)))) / Math.PI;
  const poleHit = (ax, ay, az, bx, by, bz, cx, cy, cz, sx) => {      // does the ray along (sx, 0, 0) cross the triangle?
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const px = 0, py = -sx * e2z, pz = sx * e2y, det = e1x * px + e1y * py + e1z * pz; if (Math.abs(det) < 1e-14) return false;
    const inv = 1 / det, b1 = (-ax * px - ay * py - az * pz) * inv; if (b1 < 0 || b1 > 1) return false;
    const qx = -ay * e1z + az * e1y, b2 = sx * qx * inv; if (b2 < 0 || b1 + b2 > 1) return false;
    const qy = -az * e1x + ax * e1z, qz = -ax * e1y + ay * e1x; return (e2x * qx + e2y * qy + e2z * qz) * inv > 0;
  };
  const EPS = 1e-5, nt = IDX.length / 3;
  for (let f = 0; f < nt; f++) {
    const a = IDX[3 * f], b = IDX[3 * f + 1], c = IDX[3 * f + 2];
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2], bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2], cx = P[3 * c], cy = P[3 * c + 1], cz = P[3 * c + 2];
    /* the v range: sample the edges (their great-circle arcs bulge toward the poles) */
    let vmin = 1, vmax = 0;
    for (let s = 0; s < 4; s++) {
      const t = s / 4;
      for (const v of [vOf(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t), vOf(bx + (cx - bx) * t, by + (cy - by) * t, bz + (cz - bz) * t), vOf(cx + (ax - cx) * t, cy + (ay - cy) * t, cz + (az - cz) * t)]) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    }
    const pN = poleHit(ax, ay, az, bx, by, bz, cx, cy, cz, 1), pS = poleHit(ax, ay, az, bx, by, bz, cx, cy, cz, -1);
    if (pN) vmin = 0; if (pS) vmax = 1;
    const j0 = Math.max(0, Math.floor(vmin * H - .5) - 1), j1 = Math.min(H - 1, Math.ceil(vmax * H - .5) + 1);
    let i0, i1;
    if (pN || pS) { i0 = 0; i1 = W - 1; }
    else {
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
        if (dep < best[k]) { best[k] = dep; hitR[k] = t; TRI[k] = f; const b0 = 1 - b1 - b2; SU[k] = ua * b0 + ub * b1 + uc * b2; SV[k] = va * b0 + vb * b1 + vc * b2; }
      }
    }
  }
}
log('rays cast');

/* ---------- 3. the old paint at those points (clamped Catmull-Rom) ---------- */
const IMG = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];      // sRGB 0..1, planar
{
  const cr = (t) => { const t2 = t * t, t3 = t2 * t; return [-.5 * t3 + t2 - .5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + .5 * t, .5 * t3 - .5 * t2]; };
  for (let k = 0; k < N; k++) {
    if (TRI[k] < 0) continue;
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
}
log('paint sampled');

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
/* gaussian-like blur: three box passes each way */
function blur(a, sigma) {
  if (sigma <= 0) return Float32Array.from(a);
  const r = Math.max(1, Math.round((Math.sqrt(12 * sigma * sigma / 3 + 1) - 1) / 2)), t = new Float32Array(N), o = Float32Array.from(a);
  for (let p = 0; p < 3; p++) { boxH(o, t, r); boxV(t, o, r); }
  return o;
}
/* normalised blur: the mean of the texels where w > 0 */
function nblur(planes, w, sigma) {
  const bw = blur(w, sigma);
  return { w: bw, planes: planes.map((a) => { const m = new Float32Array(N); for (let k = 0; k < N; k++) m[k] = a[k] * w[k]; const b = blur(m, sigma); for (let k = 0; k < N; k++) b[k] = bw[k] > 1e-6 ? b[k] / bw[k] : 0; return b; }) };
}
/* push-pull: fill the texels where w = 0 with a smooth continuation of the others */
function pushPull(planes, w0) {
  const lv = [{ w: Float32Array.from(w0), c: planes.map((p) => Float32Array.from(p)), W, H }];
  while (lv[lv.length - 1].H > 2) {
    const a = lv[lv.length - 1], w2 = a.W >> 1, h2 = a.H >> 1, w = new Float32Array(w2 * h2), c = a.c.map(() => new Float32Array(w2 * h2));
    for (let j = 0; j < h2; j++) for (let i = 0; i < w2; i++) {
      let sw = 0; const s = [0, 0, 0];
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const k = (2 * j + dj) * a.W + 2 * i + di, ww = a.w[k]; sw += ww; for (let ch = 0; ch < c.length; ch++) s[ch] += a.c[ch][k] * ww; }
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
        a.w[k] = 1;
      }
    }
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
      const nb = [j * W + (i + 1) % W, j * W + (i + W - 1) % W, j > 0 ? k - W : -1, j < H - 1 ? k + W : -1];
      for (const o of nb) if (o >= 0 && m[o] && !lab[o]) { lab[o] = n; q[t++] = o; }
    }
    sizes.push(t);
  }
  return { lab, sizes };
}
const luma = (k) => .2126 * IMG[0][k] + .7152 * IMG[1][k] + .0722 * IMG[2][k];
async function savePng(planes, file, w = W, h = H) {
  const buf = Buffer.alloc(w * h * 3);
  for (let k = 0; k < w * h; k++) for (let ch = 0; ch < 3; ch++) buf[3 * k + ch] = Math.max(0, Math.min(255, Math.round(planes[ch][k] * 255)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 9 }).toFile(file);
}
const saveMask = (m, file) => savePng([0, 1, 2].map(() => Float32Array.from(m, (x) => x ? 1 : 0)), file);
/* tangent-plane map coordinates (world.js at(): x east, z south) of a texel */
function mapXZ(k) { const j = (k / W) | 0, i = k - j * W, d = dirOf(i, j); return L.mapOf(d); }

/* ---------- 4. what is not ground ---------- */
const S = new Float32Array(N); for (let k = 0; k < N; k++) S[k] = TRI[k] < 0 ? 1e3 : hitR[k] - TG[k];
/* the lakes: metres inside the rim, only near them */
const LK = new Float32Array(N).fill(-1e3);
for (const lake of L.lakes) {
  const cv = Math.acos(lake.c[0]) / Math.PI, cu = (Math.atan2(lake.c[2], lake.c[1]) + Math.PI) / (2 * Math.PI);
  const span = 6 / L.R / Math.PI;                                   // 6 m
  const j0 = Math.max(0, Math.floor((cv - span) * H)), j1 = Math.min(H - 1, Math.ceil((cv + span) * H));
  const du = span / 2 / Math.max(.05, Math.sin(cv * Math.PI));
  for (let j = j0; j <= j1; j++) for (let ii = Math.floor((cu - du) * W); ii <= Math.ceil((cu + du) * W); ii++) {
    const k = idx(ii, j); const v = L.lakeAt(dirOf(k % W, j)); if (v > LK[k]) LK[k] = v;
  }
}
log('lakes measured');

const hole = new Uint8Array(N);
for (let k = 0; k < N; k++) if (S[k] > DEPTH_TOL && LK[k] < -.25) hole[k] = 1;
/* footprints of standing things (widened) */
const foot = new Uint8Array(N); { const f0 = new Uint8Array(N); for (let k = 0; k < N; k++) f0[k] = HUG[k] > HU_FOOT ? 1 : 0; const d = distTo(f0); for (let k = 0; k < N; k++) foot[k] = d[k] <= FOOT_GROW ? 1 : 0; }
/* local detail energy (to find the smudged paint under the old canopies) */
const Y = new Float32Array(N); for (let k = 0; k < N; k++) Y[k] = luma(k);
const E = (() => { const b = blur(Y, 1.5), hp = new Float32Array(N); for (let k = 0; k < N; k++) hp[k] = (Y[k] - b[k]) ** 2; const e = blur(hp, 6); for (let k = 0; k < N; k++) e[k] = Math.sqrt(e[k]); return e; })();
const hsv = (k) => { const r = IMG[0][k], g = IMG[1][k], b = IMG[2][k], mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn; let h = 0;
  if (c > 1e-6) h = mx === r ? ((g - b) / c + 6) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4; return [h * 60, mx > 0 ? c / mx : 0, mx]; };
const isLeaf = (k) => { const [h, s, v] = hsv(k); return h > 12 && h < 58 && s > .6 && v > .42; };            // the orange-yellow canopies
const isRock = (k) => { const [h, s, v] = hsv(k); return (h > 200 && h < 320 && s < .4 && v > .18) || (s < .12 && v > .25); };   // purple-grey stone
{
  const smudge = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    if (!foot[k] || hole[k] || LK[k] > -.25) continue;
    if (isLeaf(k) || isRock(k)) hole[k] = 1;
    else if (E[k] < SMUDGE_E) smudge[k] = 1;
  }
  const { lab, sizes } = components(smudge);
  for (let k = 0; k < N; k++) if (smudge[k] && sizes[lab[k]] >= MIN_HOLE_SMUDGE) hole[k] = 1;
}
/* the hatch and the chair spot */
for (let k = 0; k < N; k++) {
  const j = (k / W) | 0; if (j < H * .3 || j > H * .7) continue;
  const d = dirOf(k % W, j); if (d[1] < .6) continue;
  const [x, z] = L.mapOf(d), c = Math.cos(HATCH.yaw), s = Math.sin(HATCH.yaw), cx = (HATCH.x0 + HATCH.x1) / 2, cz = (HATCH.z0 + HATCH.z1) / 2;
  const lx = (x - cx) * c + (z - cz) * s, lz = -(x - cx) * s + (z - cz) * c;
  if (Math.abs(lx) <= (HATCH.x1 - HATCH.x0) / 2 && Math.abs(lz) <= (HATCH.z1 - HATCH.z0) / 2) hole[k] = 1;
  if (Math.hypot(x - CHAIR.x, z - CHAIR.z) <= CHAIR.r) hole[k] = 1;
}
for (let k = 0; k < N; k++) if (TRI[k] < 0) hole[k] = 1;
/* the skirt: texels near a hole that look more like the object than like the ground round them */
{
  const dh = distTo(hole), objW = new Float32Array(N), grW = new Float32Array(N);
  for (let k = 0; k < N; k++) { objW[k] = hole[k] && S[k] < 5 ? 1 : 0; grW[k] = !hole[k] && dh[k] > SKIRT ? 1 : 0; }
  const obj = nblur(IMG, objW, 4).planes, gr = nblur(IMG, grW, 12).planes;
  for (let k = 0; k < N; k++) {
    if (hole[k] || dh[k] > SKIRT || LK[k] > -.25) continue;
    let dO = 0, dG = 0; for (let ch = 0; ch < 3; ch++) { dO += (IMG[ch][k] - obj[ch][k]) ** 2; dG += (IMG[ch][k] - gr[ch][k]) ** 2; }
    if (dO < dG) hole[k] = 2;
  }
  for (let k = 0; k < N; k++) if (hole[k] === 2) hole[k] = 1;
}
/* small ground islands inside holes go with them; then widen every hole a little */
{
  const valid = new Uint8Array(N); for (let k = 0; k < N; k++) valid[k] = hole[k] ? 0 : 1;
  const { lab, sizes } = components(valid);
  for (let k = 0; k < N; k++) if (valid[k] && sizes[lab[k]] < MIN_ISLAND) hole[k] = 1;
  const d = distTo(hole); for (let k = 0; k < N; k++) if (d[k] <= GROW) hole[k] = 1;
}
let nh = 0; for (let k = 0; k < N; k++) nh += hole[k]; log('holes', (100 * nh / N).toFixed(1) + '% of the map');
if (DEBUG) {
  await savePng(IMG, path.join(DEBUG, 'raw.png'));
  const dbg = IMG.map((p, ch) => Float32Array.from(p, (v, k) => hole[k] ? (ch === 0 ? 1 : v * .3) : v));
  await savePng(dbg, path.join(DEBUG, 'holes.png'));
  await savePng([E, E, E].map((p) => Float32Array.from(p, (v) => v * 12)), path.join(DEBUG, 'energy.png'));
}

/* ---------- 5. fill the holes: smooth colour from round them + cloned painted detail ---------- */
const POLE_CAP = 24;                                        // rows at each pole that are not donors (stretched texels)
const lfValid = new Float32Array(N), donor = new Uint8Array(N);
{
  for (let k = 0; k < N; k++) { const j = (k / W) | 0; lfValid[k] = !hole[k] && LK[k] < -.12 && TRI[k] >= 0 ? 1 : 0; }
  const dh = distTo(Uint8Array.from(lfValid, (v) => v ? 0 : 1));
  for (let k = 0; k < N; k++) { const j = (k / W) | 0; donor[k] = dh[k] > 2 && j >= POLE_CAP && j < H - POLE_CAP ? 1 : 0; }
}
if (DEBUG) {                                                 // the old paint across the lake rims: mean colour by metres inside
  const bins = new Map();
  for (let k = 0; k < N; k++) if (LK[k] > -.6 && LK[k] < .6) { const b = Math.round(LK[k] * 50) / 50, e = bins.get(b) || [0, 0, 0, 0]; e[0] += IMG[0][k]; e[1] += IMG[1][k]; e[2] += IMG[2][k]; e[3]++; bins.set(b, e); }
  [...bins.keys()].sort((a, b) => a - b).forEach((b) => { const e = bins.get(b); console.log('  rim', b.toFixed(2), e.slice(0, 3).map((x) => (x / e[3] * 255).toFixed(0)).join(' ')); });
}
const F = pushPull(IMG, lfValid);
const LF = F.map((p) => blur(p, SIG_LF));
log('low frequency filled');

/* the clone blocks: Hann windows of BLOCK texels every BLOCK/2, so the weights of the 4 blocks over a texel sum to 1 */
const SB = BLOCK / 2, NBI = W / SB, NBJ = H / SB + 1;          // block (bi, bj) covers columns bi*SB .. +BLOCK, rows (bj-1)*SB .. +BLOCK
const want = new Uint8Array(N);                               // what gets cloned detail: the holes and the lake beds
for (let k = 0; k < N; k++) want[k] = hole[k] || LK[k] > LAKE_KEEP ? 1 : 0;
const SAND = (() => {                                         // the colour of the old painted dirt (the yard round the hatch)
  let s = [0, 0, 0], n = 0;
  for (let k = 0; k < N; k++) { if (!donor[k]) continue; const [h, sa, v] = hsv(k); if (h > 22 && h < 42 && sa > .35 && sa < .65 && v > .35 && v < .75 && E[k] > SMUDGE_E) { s[0] += IMG[0][k]; s[1] += IMG[1][k]; s[2] += IMG[2][k]; n++; } }
  return s.map((x) => x / Math.max(1, n));
})();
log('sand colour', SAND.map((x) => (x * 255).toFixed(0)).join(' '));
const offX = new Int16Array(NBI * NBJ), offY = new Int16Array(NBI * NBJ), has = new Uint8Array(NBI * NBJ);
{
  const cand = [];
  for (const r of [36, 52, 72, 96, 130, 175, 235, 320, 430, 580, 780]) for (let a = 0; a < 16; a++) { const t = (a + (r % 7) / 7) / 16 * 2 * Math.PI; cand.push([Math.round(r * Math.cos(t)), Math.round(r * Math.sin(t))]); }
  const pts = []; for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) pts.push([Math.round(x * (BLOCK - 1) / 4), Math.round(y * (BLOCK - 1) / 4)]);
  const used = new Map();                                     // how often a donor spot is used (so big holes do not copy one patch everywhere)
  let pass = 0, todo = [];
  for (let bj = 0; bj < NBJ; bj++) for (let bi = 0; bi < NBI; bi++) {
    const x0 = bi * SB, y0 = (bj - 1) * SB; let any = false;
    for (let y = Math.max(0, y0); y < Math.min(H, y0 + BLOCK) && !any; y += 2) for (let x = x0; x < x0 + BLOCK; x += 2) if (want[idx(x, y)]) { any = true; break; }
    if (any) todo.push(bj * NBI + bi);
  }
  while (todo.length && pass < 4) {
    const left = [];
    for (const b of todo) {
      const bi = b % NBI, bj = (b / NBI) | 0, x0 = bi * SB, y0 = (bj - 1) * SB;
      /* the target: the block's smooth colour (the bed's blocks look for the old dirt) */
      const tgt = pts.map(([px, py]) => { const y = Math.min(H - 1, Math.max(0, y0 + py)), k = idx(x0 + px, y); return LK[k] > LAKE_KEEP ? SAND : [LF[0][k], LF[1][k], LF[2][k]]; });
      const neigh = [b - 1, b - NBI, b - NBI - 1, b - NBI + 1].filter((n) => n >= 0 && has[n]).map((n) => [offX[n], offY[n], true]);
      let bestS = 1e9, bo = null;
      for (const [dx, dy, coh] of [...neigh, ...cand]) {
        let s = 0, ok = true;
        for (let q = 0; q < pts.length; q++) {
          const y = y0 + pts[q][1] + dy; if (y < 0 || y >= H) { ok = false; break; }
          const k = idx(x0 + pts[q][0] + dx, y); if (!donor[k]) { ok = false; break; }
          const t = tgt[q]; s += (LF[0][k] - t[0]) ** 2 + (LF[1][k] - t[1]) ** 2 * 1.4 + (LF[2][k] - t[2]) ** 2 + (E[k] < SMUDGE_E * 1.4 ? .004 : 0);
        }
        if (!ok) continue;
        s = s / pts.length + 2e-9 * (dx * dx + dy * dy) - (coh ? .0012 : 0) + .0008 * (used.get(dx + ',' + dy) || 0) ** .5;
        if (s < bestS) { bestS = s; bo = [dx, dy]; }
      }
      if (bo) { offX[b] = bo[0]; offY[b] = bo[1]; has[b] = 1; const key = bo[0] + ',' + bo[1]; used.set(key, (used.get(key) || 0) + 1); } else left.push(b);
    }
    log('clone pass', pass, todo.length - left.length, 'blocks placed,', left.length, 'left');
    if (!left.length) break;
    /* the next pass may take its detail from what this pass filled: give it donors there (detail is written below, so fill now) */
    todo = left; pass++;
    break;                                                    // (texels whose 4 blocks all failed keep the smooth colour)
  }
}
/* the detail: each texel's (up to) 4 blocks, same offsets merged, blended so the result keeps the detail's contrast */
const OUT = IMG.map((p) => Float32Array.from(p));
const DET = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], DETW = new Float32Array(N);
{
  const win = new Float32Array(BLOCK); for (let t = 0; t < BLOCK; t++) win[t] = Math.sin(Math.PI * (t + .5) / BLOCK) ** 2;
  const ox = [0, 0, 0, 0], oy = [0, 0, 0, 0], ow = [0, 0, 0, 0];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; if (!want[k]) continue;
    const bi1 = Math.floor(i / SB), bj1 = Math.floor(j / SB) + 1; let m = 0, wsum = 0;
    for (const bj of [bj1 - 1, bj1]) for (const bi of [bi1 - 1, bi1]) {
      if (bj < 0 || bj >= NBJ) continue; const bb = bj * NBI + ((bi % NBI) + NBI) % NBI; if (!has[bb]) continue;
      const w = win[i - bi * SB] * win[j - (bj - 1) * SB]; if (w <= 0) continue;
      const q = idx(i + offX[bb], j + offY[bb]); if (j + offY[bb] < 0 || j + offY[bb] >= H || !donor[q]) continue;
      let f = -1; for (let n = 0; n < m; n++) if (ox[n] === offX[bb] && oy[n] === offY[bb]) f = n;
      if (f < 0) { ox[m] = offX[bb]; oy[m] = offY[bb]; ow[m] = w; m++; } else ow[f] += w; wsum += w;
    }
    if (!m) continue;
    let w2 = 0; for (let n = 0; n < m; n++) { ow[n] /= wsum; w2 += ow[n] * ow[n]; }
    const nrm = 1 / Math.sqrt(w2);
    for (let n = 0; n < m; n++) { const q = idx(i + ox[n], j + oy[n]); for (let ch = 0; ch < 3; ch++) DET[ch][k] += (IMG[ch][q] - LF[ch][q]) * ow[n] * nrm; }
    DETW[k] = 1;
  }
}
for (let k = 0; k < N; k++) if (hole[k] && LK[k] <= LAKE_KEEP) for (let ch = 0; ch < 3; ch++) OUT[ch][k] = LF[ch][k] + DET[ch][k];
log('holes filled');

/* ---------- 6. the lake beds ---------- */
{
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let k = 0; k < N; k++) {
    const lk = LK[k]; if (lk <= LAKE_KEEP) continue;
    const deep = sm(LAKE_DARK[0], LAKE_DARK[1], lk), keep = 1 - sm(LAKE_KEEP, LAKE_BLEND, lk), amp = .8 - .45 * deep;
    for (let ch = 0; ch < 3; ch++) {
      const base = LF[ch][k] * BED_TINT[ch] * (1 - deep) + BED_DEEP[ch] * deep, bed = Math.max(0, base + DET[ch][k] * amp * (base / Math.max(.05, SAND[ch])));
      OUT[ch][k] = IMG[ch][k] * keep + bed * (1 - keep);
    }
  }
}
log('lake beds painted');
/* the poles: the last rows fade to their ring's mean, so no pinwheel meets at the pole */
for (const top of [true, false]) {
  const CAP = 10, ring = top ? CAP : H - 1 - CAP, mean = [0, 1, 2].map((ch) => { let s = 0; for (let i = 0; i < W; i++) s += OUT[ch][ring * W + i]; return s / W; });
  for (let r = 0; r < CAP; r++) { const j = top ? r : H - 1 - r, t = r / CAP; for (let i = 0; i < W; i++) for (let ch = 0; ch < 3; ch++) OUT[ch][j * W + i] = OUT[ch][j * W + i] * t + mean[ch] * (1 - t); }
}
if (DEBUG) { await savePng(OUT, path.join(DEBUG, 'out.png')); await savePng(LF, path.join(DEBUG, 'lf.png')); }

#!/usr/bin/env node
/* Asset post-processing: a raw AI-generated GLB -> a web-ready game asset (meshopt geometry + KTX2 textures, LODs in one file).

   From the manifest   node scripts/process_asset.mjs --id <asset id>
                       node scripts/process_asset.mjs --all [--only id,id] [--category trees]
                         reads  assets-src/manifest.json   { assets: [ { id, category, target_polycount, texture_resolution, real_height_m,
                                                             material_name?, lods?, normal_map?, normal_resolution?, keep_parts?, scale_axis? } ] }
                         input  assets-src/raw/<id>/model.glb
                         output public/models/<category>/<id>.glb   + a record in assets-src/qc/stats.json
                         (the ad-hoc options below also work here and override the manifest values of that run)
   Any file            node scripts/process_asset.mjs --in a.glb --out b.glb [--tris N] [--tex 1024] [--height 2.5] [--name mat_name]
                         [--lods] [--no-normal] [--normal-tex 512] [--compress-only]
   More options        --scale-axis height|width   what --height / real_height_m measures (width = the larger horizontal size)
                       --keep-parts                never delete small detached pieces
                       --stats <file.json>         where the record goes (ad-hoc runs write none unless this is given)
                       --quantize-position         int16 positions (smaller, but each LOD node then carries a dequantisation transform)
                       --keep-metal                leave metallicFactor as authored
                       --fast                      quicker, slightly worse texture encoding (for trying things out)
                       --no-lods                   overrides the manifest / the default

   Steps (each one logs its numbers):
     1 read      Draco / meshopt / plain GLB; node transforms baked into the vertices; one primitive per material; Y-up kept
     2 clean     weld (position within 1e-4 of the bbox diagonal AND same UV + normal), drop degenerate triangles, remove an accidental
                 ground plane, remove floaters (< 1 % of the area and outside the main body's bbox grown by 2 %), fix broken normals
     3 place     y_min = 0, x/z centred on the base (lowest 12 % of the height), uniform scale to the real size
     4 simplify  meshoptimizer simplifyWithAttributes (normals + UVs weighted), LOD1 = 50 %, LOD2 = 20 % of LOD0
     5 material  one material named after the asset; metalness dropped when the metal map is (almost) black
     6 textures  resized (never up), KTX2: ETC1S for colour / ORM / emissive, UASTC + RDO + zstd for normal maps, mipmaps
     7 geometry  vertex-cache reorder, quantised normals / UVs, EXT_meshopt_compression, dedup + prune
     8 write     LOD0 / LOD1 / LOD2 = sibling nodes of one scene, sharing the material
     9 stats     assets-src/qc/stats.json

   What a reader of the output can rely on: every LOD node has an identity transform and float positions in metres (origin = centre of the
   base), so `node.geometry` can go straight into an InstancedMesh. Normals and UVs are normalised integers (KHR_mesh_quantization).      */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Material, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP, KHRTextureBasisu } from '@gltf-transform/extensions';
import { convertPrimitiveToTriangles, dedup, getBounds, getTextureColorSpace, listTextureSlots, metalRough, prune, quantize, reorder, uninstance, unpartition } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KTX_BIN = path.join(ROOT, 'tools/ktx/bin/ktx'), KTX_LIB = path.join(ROOT, 'tools/ktx/lib');
const MANIFEST = path.join(ROOT, 'assets-src/manifest.json');
const STATS = path.join(ROOT, 'assets-src/qc/stats.json');

/* ---------- the numbers of the brief, in one place ---------- */
const WELD_EPS = 1e-4;            // of the bbox diagonal
const UV_GRID = 16384, NRM_GRID = 64, COL_GRID = 32;   // "same UV / normal / colour" = same cell of these grids
const FLOATER_AREA = 0.01;        // a floater has less than this share of the surface …
const FLOATER_GROW = 0.02;        // … and lies outside the main body's bbox grown by this share of its diagonal
const GROUND_FLAT = 0.03;         // a ground plane is lower than this × its width …
const GROUND_WIDER = 1.25;        // … and wider than this × the footprint of everything else
const GROUND_BAND = 0.15;         // a fused ground plane is looked for in the lowest share of the height
const BASE_BAND = 0.12;           // the origin is centred on the vertices in the lowest share of the height
const ERROR_LADDER = [0.02, 0.05, 0.1, 0.25, 1.0];     // simplification error limit (of the mesh size); relaxed only when the count is not reached
const W_NORMAL = 0.5, W_UV = 1.0, W_COLOR = 0.5;       // attribute weights of the simplifier
const LOD_RATIOS = [1, 0.5, 0.2];
const METAL_DARK = 0.08;          // mean of the metal channel below which the "metal" is the generator's habit, not the material
const POS_BITS = 14;              // float positions are snapped to a 2^-k grid that has at least this many steps across the model

const fmtB = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const fmtI = (n) => Math.round(n).toLocaleString('en-US');
const fmtM = (v) => (Math.abs(v) >= 10 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toFixed(4));
const fmtV = (a) => a.map(fmtM).join(' × ');
const pct = (a, b) => (b ? `${((1 - a / b) * 100).toFixed(1)} % smaller` : '');
const rel = (f) => { const r = path.relative(ROOT, f); return r && !r.startsWith('..') ? r : f; };

/* ---------- tools ---------- */
let ioPromise = null;
function getIO() {
  ioPromise ||= (async () => {
    await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
    return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
      'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  })();
  return ioPromise;
}
const haveKtx = () => fs.existsSync(KTX_BIN);
function ktx(args) {
  const env = { ...process.env, LD_LIBRARY_PATH: KTX_LIB + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '') };
  return new Promise((resolve, reject) => execFile(KTX_BIN, args, { env, timeout: 15 * 60e3, maxBuffer: 1 << 24 },
    (err, stdout, stderr) => (err ? reject(new Error(`ktx ${args.slice(0, 1)} failed: ${(stderr || err.message).trim()}`)) : resolve(stdout))));
}

/* ---------- step 1: read, bake, join ---------- */
/* -> G = { n, pos, nrm, uv, col|null, vmat, idx, tmat, mats: [Material|null], info } : one vertex soup of the whole model, in world space */
function bake(doc) {
  const root = doc.getRoot(), scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene) throw new Error('the file has no scene');
  const parts = [], mats = [], info = { nodes: 0, prims: 0, skipped: 0, noNormals: 0, noUV: 0, dropped: new Set(), mirrored: 0 };
  const el = [];
  const read = (acc, size, fill) => {                                   // any accessor type -> float32, `size` components per vertex
    const n = acc.getCount(), es = acc.getElementSize(), arr = acc.getArray();
    if (arr instanceof Float32Array && !acc.getNormalized() && es === size) return arr.subarray(0, n * size);
    const out = new Float32Array(n * size);
    for (let i = 0; i < n; i++) { acc.getElement(i, el); for (let k = 0; k < size; k++) out[i * size + k] = k < es ? el[k] : fill; }
    return out;
  };
  scene.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    info.nodes++;
    const m = node.getWorldMatrix();
    // cofactors of the upper 3×3 = det × inverse-transpose: what normals are multiplied by
    const c00 = m[5] * m[10] - m[6] * m[9], c01 = m[6] * m[8] - m[4] * m[10], c02 = m[4] * m[9] - m[5] * m[8];
    const c10 = m[2] * m[9] - m[1] * m[10], c11 = m[0] * m[10] - m[2] * m[8], c12 = m[1] * m[8] - m[0] * m[9];
    const c20 = m[1] * m[6] - m[2] * m[5], c21 = m[2] * m[4] - m[0] * m[6], c22 = m[0] * m[5] - m[1] * m[4];
    const det = m[0] * c00 + m[1] * c01 + m[2] * c02, sgn = det < 0 ? -1 : 1;
    if (det < 0) info.mirrored++;
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() === 5 || prim.getMode() === 6) convertPrimitiveToTriangles(prim);
      const P = prim.getAttribute('POSITION');
      if (prim.getMode() !== 4 || !P) { info.skipped++; continue; }
      info.prims++;
      for (const s of prim.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0', 'COLOR_0'].includes(s)) info.dropped.add(s);
      if (prim.listTargets().length) info.dropped.add('morph targets');
      const n = P.getCount(), src = read(P, 3, 0), pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
        pos[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]; pos[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; pos[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const N = prim.getAttribute('NORMAL'), nrm = new Float32Array(n * 3);          // zeros = "broken": recomputed in step 2
      if (N) {
        const s = read(N, 3, 0);
        for (let i = 0; i < n; i++) {
          const x = s[i * 3], y = s[i * 3 + 1], z = s[i * 3 + 2];
          nrm[i * 3] = sgn * (c00 * x + c01 * y + c02 * z); nrm[i * 3 + 1] = sgn * (c10 * x + c11 * y + c12 * z); nrm[i * 3 + 2] = sgn * (c20 * x + c21 * y + c22 * z);
        }
      } else info.noNormals++;
      const U = prim.getAttribute('TEXCOORD_0'), C = prim.getAttribute('COLOR_0');
      if (!U) info.noUV++;
      const I = prim.getIndices();
      let idx = I ? Uint32Array.from(I.getArray()) : Uint32Array.from({ length: n }, (_, i) => i);
      idx = idx.subarray(0, idx.length - (idx.length % 3));
      if (det < 0) for (let t = 0; t < idx.length; t += 3) { const a = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = a; }
      let slot = mats.indexOf(prim.getMaterial());
      if (slot < 0) slot = mats.push(prim.getMaterial()) - 1;
      parts.push({ n, pos, nrm, uv: U ? read(U, 2, 0) : null, col: C ? read(C, 4, 1) : null, idx, slot });
    }
  });
  if (!parts.length) throw new Error('the file has no triangle mesh');
  const n = parts.reduce((s, p) => s + p.n, 0), ni = parts.reduce((s, p) => s + p.idx.length, 0), anyCol = parts.some((p) => p.col);
  const G = { n, pos: new Float32Array(n * 3), nrm: new Float32Array(n * 3), uv: new Float32Array(n * 2), col: anyCol ? new Float32Array(n * 4).fill(1) : null,
    vmat: new Uint16Array(n), idx: new Uint32Array(ni), tmat: new Uint16Array(ni / 3), mats, info, hasUV: parts.some((p) => p.uv) };
  let vo = 0, io = 0;
  for (const p of parts) {
    G.pos.set(p.pos, vo * 3); G.nrm.set(p.nrm, vo * 3); if (p.uv) G.uv.set(p.uv, vo * 2); if (p.col) G.col.set(p.col, vo * 4);
    G.vmat.fill(p.slot, vo, vo + p.n);
    for (let i = 0; i < p.idx.length; i++) G.idx[io + i] = p.idx[i] + vo;
    G.tmat.fill(p.slot, io / 3, (io + p.idx.length) / 3);
    vo += p.n; io += p.idx.length;
  }
  return G;
}
function bounds(pos, n) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return { min, max, size, diag: Math.hypot(size[0], size[1], size[2]) };
}

/* ---------- step 2: clean ---------- */
/* Position-only weld: pid[v] = the lowest-numbered vertex within eps of v (transitively). Members are snapped onto it, so that both sides
   of a UV seam have bit-identical positions (which is how the simplifier recognises a seam). */
function clusterPositions(G, eps) {
  const { n, pos } = G, b = bounds(pos, n);
  eps = Math.max(eps, Math.max(...b.size) / 16000, 1e-12);                 // at most 16 000 cells per axis: the cell key stays an exact integer
  const inv = 1 / eps, e2 = eps * eps, parent = new Uint32Array(n), next = new Int32Array(n).fill(-1), head = new Map();
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const cx = Math.floor((x - b.min[0]) * inv) + 1, cy = Math.floor((y - b.min[1]) * inv) + 1, cz = Math.floor((z - b.min[2]) * inv) + 1;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      let j = head.get(((cx + dx) * 32768 + cy + dy) * 32768 + cz + dz);
      while (j !== undefined && j >= 0) {
        const ax = pos[j * 3] - x, ay = pos[j * 3 + 1] - y, az = pos[j * 3 + 2] - z;
        if (ax * ax + ay * ay + az * az <= e2) { const ra = find(i), rb = find(j); if (ra < rb) parent[rb] = ra; else if (rb < ra) parent[ra] = rb; }
        j = next[j];
      }
    }
    const key = (cx * 32768 + cy) * 32768 + cz, h = head.get(key);
    next[i] = h === undefined ? -1 : h; head.set(key, i);
  }
  const pid = new Uint32Array(n);
  let clusters = 0;
  for (let i = 0; i < n; i++) {
    const r = find(i); pid[i] = r;
    if (r === i) clusters++; else { pos[i * 3] = pos[r * 3]; pos[i * 3 + 1] = pos[r * 3 + 1]; pos[i * 3 + 2] = pos[r * 3 + 2]; }
  }
  G.pid = pid;
  return clusters;
}
/* Normals: normalise; those that are missing / NaN / zero get the smooth (area-weighted) normal of their position. -> how many were rebuilt */
function fixNormals(G) {
  const { n, pos, nrm, idx, pid } = G, bad = new Uint8Array(n);
  let nBad = 0;
  for (let i = 0; i < n; i++) {
    const x = nrm[i * 3], y = nrm[i * 3 + 1], z = nrm[i * 3 + 2], l = Math.hypot(x, y, z);
    if (!(l > 1e-6) || !Number.isFinite(l)) { bad[i] = 1; nBad++; } else { nrm[i * 3] = x / l; nrm[i * 3 + 1] = y / l; nrm[i * 3 + 2] = z / l; }
  }
  if (!nBad) return 0;
  const acc = new Float64Array(n * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;                 // length = 2 × area: large faces count more
    for (let k = 0; k < 3; k++) { const p = pid[idx[t + k]] * 3; acc[p] += nx; acc[p + 1] += ny; acc[p + 2] += nz; }
  }
  for (let i = 0; i < n; i++) if (bad[i]) {
    const p = pid[i] * 3, l = Math.hypot(acc[p], acc[p + 1], acc[p + 2]);
    if (l > 0) { nrm[i * 3] = acc[p] / l; nrm[i * 3 + 1] = acc[p + 1] / l; nrm[i * 3 + 2] = acc[p + 2] / l; } else { nrm[i * 3] = 0; nrm[i * 3 + 1] = 1; nrm[i * 3 + 2] = 0; }
  }
  return nBad;
}
/* Keeps the vertices `keep` marks (or all those a triangle uses), renumbers everything. pid stays "lowest-numbered vertex of my position". */
function compact(G, keep) {
  const { n, idx } = G;
  if (!keep) { keep = new Uint8Array(n); for (let i = 0; i < idx.length; i++) keep[idx[i]] = 1; }
  const map = new Int32Array(n).fill(-1);
  let m = 0;
  for (let i = 0; i < n; i++) if (keep[i]) map[i] = m++;
  const take = (src, size, Ctor) => { if (!src) return null; const out = new Ctor(m * size); for (let i = 0; i < n; i++) if (map[i] >= 0) for (let k = 0; k < size; k++) out[map[i] * size + k] = src[i * size + k]; return out; };
  const rep = new Int32Array(n).fill(-1), pid = new Uint32Array(m);
  if (G.pid) for (let i = 0; i < n; i++) if (map[i] >= 0) { const r = G.pid[i]; if (rep[r] < 0) rep[r] = map[i]; pid[map[i]] = rep[r]; }
  G.pos = take(G.pos, 3, Float32Array); G.nrm = take(G.nrm, 3, Float32Array); G.uv = take(G.uv, 2, Float32Array); G.col = take(G.col, 4, Float32Array); G.vmat = take(G.vmat, 1, Uint16Array);
  if (G.pid) G.pid = pid;
  for (let i = 0; i < idx.length; i++) G.idx[i] = map[idx[i]];
  G.n = m;
}
/* Attribute weld: vertices of the same position cluster, material, UV cell, normal cell (and colour cell) become one. */
function weld(G) {
  const { n, pid, vmat, uv, nrm, col } = G, seen = new Map(), to = new Uint32Array(n), keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let key = pid[i] + '|' + vmat[i] + '|' + Math.round(uv[i * 2] * UV_GRID) + '|' + Math.round(uv[i * 2 + 1] * UV_GRID) + '|'
      + Math.round(nrm[i * 3] * NRM_GRID) + '|' + Math.round(nrm[i * 3 + 1] * NRM_GRID) + '|' + Math.round(nrm[i * 3 + 2] * NRM_GRID);
    if (col) key += '|' + Math.round(col[i * 4] * COL_GRID) + '|' + Math.round(col[i * 4 + 1] * COL_GRID) + '|' + Math.round(col[i * 4 + 2] * COL_GRID) + '|' + Math.round(col[i * 4 + 3] * COL_GRID);
    const j = seen.get(key);
    if (j === undefined) { seen.set(key, i); to[i] = i; keep[i] = 1; } else to[i] = j;
  }
  for (let i = 0; i < G.idx.length; i++) G.idx[i] = to[G.idx[i]];
  compact(G, keep);
}
function triArea(pos, a, b, c) {
  const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
  const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}
function keepTriangles(G, keepTri) {
  const nt = G.idx.length / 3;
  let m = 0;
  for (let t = 0; t < nt; t++) if (keepTri[t]) { G.idx[m * 3] = G.idx[t * 3]; G.idx[m * 3 + 1] = G.idx[t * 3 + 1]; G.idx[m * 3 + 2] = G.idx[t * 3 + 2]; G.tmat[m] = G.tmat[t]; m++; }
  G.idx = G.idx.slice(0, m * 3); G.tmat = G.tmat.slice(0, m);
  return nt - m;
}
function dropDegenerate(G, diag) {
  const { idx, pid, pos } = G, nt = idx.length / 3, keepTri = new Uint8Array(nt), tiny = 1e-12 * diag * diag;
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    keepTri[t] = pid[a] !== pid[b] && pid[b] !== pid[c] && pid[a] !== pid[c] && triArea(pos, a, b, c) > tiny ? 1 : 0;
  }
  return keepTriangles(G, keepTri);
}
/* Connected components by position connectivity. -> { of: component of each triangle, list: [{ tris, area, min, max }] } */
function components(G) {
  const { n, idx, pid, pos } = G, nt = idx.length / 3, parent = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let t = 0; t < nt; t++) {
    const a = find(pid[idx[t * 3]]), b = find(pid[idx[t * 3 + 1]]); if (a !== b) parent[b] = a;
    const c = find(pid[idx[t * 3 + 2]]), a2 = find(a); if (c !== a2) parent[c] = a2;
  }
  const id = new Int32Array(n).fill(-1), of = new Int32Array(nt), list = [];
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2], r = find(pid[a]);
    if (id[r] < 0) { id[r] = list.length; list.push({ tris: 0, area: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }); }
    const comp = list[id[r]]; of[t] = id[r]; comp.tris++; comp.area += triArea(pos, a, b, c);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) { const p = pos[v * 3 + k]; if (p < comp.min[k]) comp.min[k] = p; if (p > comp.max[k]) comp.max[k] = p; }
  }
  return { of, list };
}
const width = (min, max) => Math.max(max[0] - min[0], max[2] - min[2]);
/* A ground plane that is a piece of its own: flat, at the bottom, wider than 1.25 × everything else. -> triangles removed */
function removeGroundComponents(G, log) {
  let removed = 0;
  for (let pass = 0; pass < 3; pass++) {
    const { of, list } = components(G);
    if (list.length < 2) break;
    let hit = -1;
    for (let c = 0; c < list.length && hit < 0; c++) {
      const g = list[c], w = width(g.min, g.max), h = g.max[1] - g.min[1];
      if (!(h < GROUND_FLAT * w)) continue;
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let o = 0; o < list.length; o++) if (o !== c) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], list[o].min[k]); max[k] = Math.max(max[k], list[o].max[k]); }
      const restH = max[1] - min[1];
      if (w > GROUND_WIDER * width(min, max) && g.max[1] <= min[1] + GROUND_BAND * restH && restH >= 4 * h) {
        hit = c;
        log(`!!! GROUND PLANE REMOVED !!! a separate flat piece: ${fmtI(g.tris)} triangles, ${fmtM(w)} wide × ${fmtM(h)} high, ${(w / width(min, max)).toFixed(2)}× the footprint of the rest`);
      }
    }
    if (hit < 0) break;
    const keepTri = new Uint8Array(of.length);
    for (let t = 0; t < of.length; t++) keepTri[t] = of[t] === hit ? 0 : 1;
    removed += keepTriangles(G, keepTri);
  }
  return removed;
}
/* A ground plane fused with the model: the triangles that lie entirely in a thin slab at the very bottom, when that slab is flat, mostly
   horizontal faces, covers its own footprint and is wider than 1.25 × everything above it. The slab grows from the bottom until it holds. */
function removeGroundRegion(G, log) {
  const { idx, pos } = G, nt = idx.length / 3;
  if (nt < 8) return 0;
  const top = new Float32Array(nt), bot = new Float32Array(nt), area = new Float32Array(nt), flat = new Uint8Array(nt), bx = new Float32Array(nt * 4);
  let yMin = Infinity, yMax = -Infinity;
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    area[t] = 0.5 * l; flat[t] = l > 0 && Math.abs(ny) > 0.9 * l ? 1 : 0;
    top[t] = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]); bot[t] = Math.min(pos[a + 1], pos[b + 1], pos[c + 1]);
    bx[t * 4] = Math.min(pos[a], pos[b], pos[c]); bx[t * 4 + 1] = Math.max(pos[a], pos[b], pos[c]); bx[t * 4 + 2] = Math.min(pos[a + 2], pos[b + 2], pos[c + 2]); bx[t * 4 + 3] = Math.max(pos[a + 2], pos[b + 2], pos[c + 2]);
    if (bot[t] < yMin) yMin = bot[t]; if (top[t] > yMax) yMax = top[t];
  }
  const H = yMax - yMin;
  if (!(H > 0)) return 0;
  const order = Uint32Array.from({ length: nt }, (_, i) => i).sort((p, q) => top[p] - top[q]);
  // what is ABOVE the slab when it ends before order[k]: x/z extent and lowest / highest point of order[k..]
  const sx0 = new Float32Array(nt + 1).fill(Infinity), sx1 = new Float32Array(nt + 1).fill(-Infinity), sz0 = new Float32Array(nt + 1).fill(Infinity), sz1 = new Float32Array(nt + 1).fill(-Infinity), sy0 = new Float32Array(nt + 1).fill(Infinity);
  for (let k = nt - 1; k >= 0; k--) {
    const t = order[k];
    sx0[k] = Math.min(sx0[k + 1], bx[t * 4]); sx1[k] = Math.max(sx1[k + 1], bx[t * 4 + 1]); sz0[k] = Math.min(sz0[k + 1], bx[t * 4 + 2]); sz1[k] = Math.max(sz1[k + 1], bx[t * 4 + 3]); sy0[k] = Math.min(sy0[k + 1], bot[t]);
  }
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, A = 0, Af = 0, cut = 0, found = null;
  for (let k = 1; k < nt; k++) {
    const t = order[k - 1];
    x0 = Math.min(x0, bx[t * 4]); x1 = Math.max(x1, bx[t * 4 + 1]); z0 = Math.min(z0, bx[t * 4 + 2]); z1 = Math.max(z1, bx[t * 4 + 3]); y0 = Math.min(y0, bot[t]); A += area[t]; Af += area[t] * flat[t];
    if (top[t] - yMin > GROUND_BAND * H) break;
    if (top[order[k]] - top[t] <= 1e-7 * H) continue;                                     // never cut between triangles of the same height
    const w = Math.max(x1 - x0, z1 - z0), h = top[t] - y0, wRest = Math.max(sx1[k] - sx0[k], sz1[k] - sz0[k]), hRest = yMax - sy0[k];
    if (h < GROUND_FLAT * w && w > GROUND_WIDER * wRest && Af >= 0.5 * A && A >= 0.3 * (x1 - x0) * (z1 - z0) && hRest >= 4 * h) { cut = k; found = { w, h, wRest }; break; }
  }
  if (!found) return 0;
  const keepTri = new Uint8Array(nt).fill(1);
  for (let k = 0; k < cut; k++) keepTri[order[k]] = 0;
  log(`!!! GROUND PLANE REMOVED !!! fused with the model: ${fmtI(cut)} triangles in the lowest ${(found.h / H * 100).toFixed(1)} % of the height, ${fmtM(found.w)} wide × ${fmtM(found.h)} high, ${(found.w / found.wRest).toFixed(2)}× the footprint of the rest`);
  return keepTriangles(G, keepTri);
}
/* Floaters: small pieces away from the main body. -> { removed pieces, triangles, kept: how many would have gone but keep_parts holds them } */
function removeFloaters(G, keepParts) {
  const { of, list } = components(G), total = list.reduce((s, c) => s + c.area, 0);
  let main = 0;
  for (let c = 1; c < list.length; c++) if (list[c].area > list[main].area) main = c;
  const M = list[main], grow = FLOATER_GROW * Math.hypot(M.max[0] - M.min[0], M.max[1] - M.min[1], M.max[2] - M.min[2]);
  const gone = new Uint8Array(list.length);
  let pieces = 0;
  for (let c = 0; c < list.length; c++) {
    if (c === main || !(list[c].area < FLOATER_AREA * total)) continue;
    let touches = true;
    for (let k = 0; k < 3; k++) if (list[c].min[k] > M.max[k] + grow || list[c].max[k] < M.min[k] - grow) touches = false;
    if (!touches) { gone[c] = 1; pieces++; }
  }
  if (!pieces || keepParts) return { pieces: 0, tris: 0, kept: pieces, components: list.length };
  const keepTri = new Uint8Array(of.length);
  for (let t = 0; t < of.length; t++) keepTri[t] = gone[of[t]] ? 0 : 1;
  return { pieces, tris: keepTriangles(G, keepTri), kept: 0, components: list.length };
}

/* ---------- step 3: place ---------- */
function place(G, cfg) {
  const b = bounds(G.pos, G.n), band = b.min[1] + BASE_BAND * b.size[1];
  let cx = 0, cz = 0, k = 0;
  for (let i = 0; i < G.n; i++) if (G.pid[i] === i && G.pos[i * 3 + 1] <= band) { cx += G.pos[i * 3]; cz += G.pos[i * 3 + 2]; k++; }     // one vote per position, not per seam copy
  if (k) { cx /= k; cz /= k; } else { cx = (b.min[0] + b.max[0]) / 2; cz = (b.min[2] + b.max[2]) / 2; }
  const measured = cfg.scaleAxis === 'width' ? Math.max(b.size[0], b.size[2]) : b.size[1];
  const s = cfg.height && measured > 0 ? cfg.height / measured : 1;
  for (let i = 0; i < G.n; i++) { G.pos[i * 3] = (G.pos[i * 3] - cx) * s; G.pos[i * 3 + 1] = (G.pos[i * 3 + 1] - b.min[1]) * s; G.pos[i * 3 + 2] = (G.pos[i * 3 + 2] - cz) * s; }
  return { before: b, after: bounds(G.pos, G.n), scale: s, base: [cx, cz], baseVerts: k, offCentre: Math.hypot(cx - (b.min[0] + b.max[0]) / 2, cz - (b.min[2] + b.max[2]) / 2) * s };
}

/* ---------- step 4: simplify ---------- */
/* One material group of G down to `target` triangles. -> { idx, error, limit, flags, reached } */
function simplifyGroup(G, idx, target, attrs, stride, weights, keepParts) {
  const tris = idx.length / 3;
  if (tris <= target) return { idx, error: 0, limit: 0, flags: [], reached: true, untouched: true };
  const want = Math.max(3, Math.round(target) * 3), ok = (r) => r.length <= want * 1.02 + 3;
  let best = null;
  const attempt = (limit, flags) => {
    const [out, error] = attrs ? MeshoptSimplifier.simplifyWithAttributes(idx, G.pos, 3, attrs, stride, weights, null, want, limit, flags)
      : MeshoptSimplifier.simplify(idx, G.pos, 3, want, limit, flags);
    if (!best || out.length < best.idx.length) best = { idx: out, error, limit, flags, reached: ok(out) };
    return ok(out);
  };
  for (const limit of ERROR_LADDER) if (attempt(limit, [])) return best;
  // the topology (seams, many small pieces) does not let it get there: allow collapses across attribute seams, then let tiny pieces vanish
  if (attempt(1.0, ['Permissive'])) return best;
  if (!keepParts) attempt(1.0, ['Permissive', 'Prune']);
  return best;
}
/* -> the LODs: [{ groups: [{ slot, idx }], tris, error, limit, flags, reached }] */
function buildLods(G, cfg, log) {
  const stride = 3 + (G.hasUV ? 2 : 0) + (G.col ? 3 : 0), attrs = new Float32Array(G.n * stride), weights = [W_NORMAL, W_NORMAL, W_NORMAL];
  if (G.hasUV) weights.push(W_UV, W_UV);
  if (G.col) weights.push(W_COLOR, W_COLOR, W_COLOR);
  for (let i = 0; i < G.n; i++) {
    let o = i * stride;
    attrs[o++] = G.nrm[i * 3]; attrs[o++] = G.nrm[i * 3 + 1]; attrs[o++] = G.nrm[i * 3 + 2];
    if (G.hasUV) { attrs[o++] = G.uv[i * 2]; attrs[o++] = G.uv[i * 2 + 1]; }
    if (G.col) { attrs[o++] = G.col[i * 4]; attrs[o++] = G.col[i * 4 + 1]; attrs[o++] = G.col[i * 4 + 2]; }
  }
  const slots = [...new Set(G.tmat)].sort((a, b) => a - b), total = G.idx.length / 3;
  const source = slots.map((slot) => { const out = new Uint32Array(G.idx.length); let m = 0; for (let t = 0; t < total; t++) if (G.tmat[t] === slot) { out[m++] = G.idx[t * 3]; out[m++] = G.idx[t * 3 + 1]; out[m++] = G.idx[t * 3 + 2]; } return { slot, idx: out.slice(0, m) }; });
  const lods = [];
  for (let l = 0; l < (cfg.lods ? LOD_RATIOS.length : 1); l++) {
    const target = l === 0 ? Math.min(cfg.tris, total) : Math.max(4, Math.round(lods[0].tris * LOD_RATIOS[l]));
    const lod = { groups: [], tris: 0, target, error: 0, limit: 0, flags: [], reached: true };
    for (const g of source) {
      const share = Math.max(1, Math.round(target * (g.idx.length / 3) / total));
      const r = simplifyGroup(G, g.idx, share, attrs, stride, weights, cfg.keepParts);
      lod.groups.push({ slot: g.slot, idx: r.idx }); lod.tris += r.idx.length / 3;
      lod.error = Math.max(lod.error, r.error); lod.limit = Math.max(lod.limit, r.limit); lod.flags = [...new Set([...lod.flags, ...r.flags])]; lod.reached &&= r.reached; lod.untouched = r.untouched;
    }
    lods.push(lod);
    const how = lod.untouched ? 'kept as is (already under the target)' : `error ${(lod.error * 100).toFixed(2)} % of the size (limit ${(lod.limit * 100).toFixed(0)} %)`;
    log(`LOD${l}: ${fmtI(total)} → ${fmtI(lod.tris)} triangles (target ${fmtI(target)}), ${how}${lod.flags.length ? ', flags ' + lod.flags.join('+') : ''}`);
    if (!lod.untouched && lod.limit > ERROR_LADDER[0]) log(`  ! LOD${l}: the 2 % error limit was relaxed to ${(lod.limit * 100).toFixed(0)} % to reach the count`);
    if (!lod.reached) log(`  ! LOD${l}: the target could not be reached even without an error limit (seams / separate pieces): ${fmtI(lod.tris)} left`);
  }
  return lods;
}
/* One primitive's worth of arrays for the triangles `idx` of G; positions snapped to the output grid. */
function extract(G, idx, step) {
  const map = new Int32Array(G.n).fill(-1), out = new Uint32Array(idx.length);
  let m = 0;
  for (let i = 0; i < idx.length; i++) { const v = idx[i]; if (map[v] < 0) map[v] = m++; out[i] = map[v]; }
  const P = new Float32Array(m * 3), N = new Float32Array(m * 3), U = G.hasUV ? new Float32Array(m * 2) : null, C = G.col ? new Float32Array(m * 4) : null;
  for (let v = 0; v < G.n; v++) {
    const j = map[v]; if (j < 0) continue;
    for (let k = 0; k < 3; k++) { P[j * 3 + k] = Math.round(G.pos[v * 3 + k] / step) * step; N[j * 3 + k] = G.nrm[v * 3 + k]; }
    if (U) { U[j * 2] = G.uv[v * 2]; U[j * 2 + 1] = G.uv[v * 2 + 1]; }
    if (C) for (let k = 0; k < 4; k++) C[j * 4 + k] = G.col[v * 4 + k];
  }
  return { P, N, U, C, I: m <= 65535 ? Uint16Array.from(out) : out, verts: m };
}

/* ---------- step 5: material ---------- */
const TEX_SLOTS = ['BaseColor', 'Normal', 'Occlusion', 'MetallicRoughness', 'Emissive'];
async function channelStats(texture) {
  const st = await sharp(Buffer.from(texture.getImage()), { limitInputPixels: false }).toColourspace('srgb').stats();
  return st.channels.map((c) => ({ mean: c.mean / 255, min: c.min / 255, max: c.max / 255, dev: c.stdev / 255 }));
}
async function rewriteChannels(texture, fn) {                              // fn(data, channels) edits the pixels in place
  const { data, info } = await sharp(Buffer.from(texture.getImage()), { limitInputPixels: false }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  fn(data, info.channels);
  const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png({ compressionLevel: 3 }).toBuffer();
  texture.setImage(new Uint8Array(png)).setMimeType('image/png');
}
async function fixMaterial(mat, name, cfg, log, notes) {
  const was = mat.getName();
  mat.setName(name);
  log(`material "${was || '(unnamed)'}" → "${name}"; doubleSided ${mat.getDoubleSided()} (as authored), alphaMode ${mat.getAlphaMode()}`);
  if (!cfg.normalMap && mat.getNormalTexture()) { mat.setNormalTexture(null); log('  normal map dropped (normal_map: false)'); notes.push('normal map dropped (normal_map false)'); }
  const readable = (t) => t && t.getImage() && t.getMimeType() !== 'image/ktx2';
  const mr = mat.getMetallicRoughnessTexture();
  if (cfg.keepMetal) {
    log(`  metallicFactor ${mat.getMetallicFactor()} kept (--keep-metal)`);
  } else if (readable(mr)) {
    const ch = await channelStats(mr), metal = (ch[2] ? ch[2].mean : ch[0].mean) * mat.getMetallicFactor(), sameAsAO = mat.getOcclusionTexture() === mr;
    if (metal < METAL_DARK) {
      const msg = `metal map is dark (mean ${metal.toFixed(3)} < ${METAL_DARK}): metalness ${mat.getMetallicFactor()} → 0`;
      log('  ' + msg); notes.push(msg);
      mat.setMetallicFactor(0);
      const rough = ch[1] || ch[0];
      if (rough.dev < 1.5 / 255 && !sameAsAO) {                             // nothing left in the map: a number does the same job
        mat.setRoughnessFactor(mat.getRoughnessFactor() * rough.mean); mat.setMetallicRoughnessTexture(null);
        const m2 = `roughness map is uniform (${rough.mean.toFixed(3)}): folded into roughnessFactor ${mat.getRoughnessFactor().toFixed(3)}, texture dropped`;
        log('  ' + m2); notes.push(m2);
      } else if (ch.length >= 3) await rewriteChannels(mr, (d, c) => { for (let i = 2; i < d.length; i += c) d[i] = 0; });      // the unused channel costs bytes
    } else log(`  metal map mean ${metal.toFixed(3)}: metallicFactor ${mat.getMetallicFactor()} kept`);
  } else if (!mr && mat.getMetallicFactor() >= 0.99) {
    const msg = 'metallicFactor 1 with no metal map (the glTF default = unspecified): set to 0';
    log('  ' + msg); notes.push(msg);
    mat.setMetallicFactor(0);
  } else log(`  metallicFactor ${mat.getMetallicFactor()}, roughnessFactor ${mat.getRoughnessFactor().toFixed(3)} kept`);
  const em = mat.getEmissiveTexture(), ef = mat.getEmissiveFactor();
  if (em && Math.max(...ef) <= 0) { mat.setEmissiveTexture(null); log('  emissive texture dropped: emissiveFactor is 0, it has no effect'); }
  else if (readable(em)) {
    const ch = await channelStats(em);
    if (Math.max(...ch.slice(0, 3).map((c) => c.max)) < 4 / 255) { mat.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]); log('  emissive texture is black: dropped'); notes.push('black emissive texture dropped'); }
  }
  const kept = TEX_SLOTS.filter((s) => mat[`get${s}Texture`]());
  log(`  textures kept: ${kept.length ? kept.map((s) => s[0].toLowerCase() + s.slice(1)).join(', ') : 'none'}`);
}

/* ---------- step 6: textures ---------- */
const round4 = (v) => Math.max(4, Math.round(v / 4) * 4);
function ktxInfo(buf) {                                                     // KTX2 header: width @20, height @24, level count @40, supercompression @44
  const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return { width: d.getUint32(20, true), height: d.getUint32(24, true), levels: d.getUint32(40, true), scheme: d.getUint32(44, true) };
}
async function encodeTextures(doc, cfg, log, notes) {
  const root = doc.getRoot(), out = [], useKtx = haveKtx();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'process-asset-'));
  if (!useKtx && root.listTextures().length) { log(`!!! ${rel(KTX_BIN)} is missing: textures are written as WebP instead of KTX2`); notes.push('ktx CLI missing: WebP textures, not KTX2'); }
  try {
    let k = 0;
    for (const texture of root.listTextures()) {
      const slots = listTextureSlots(texture), slot = slots.map((s) => s.replace(/Texture$/, '')).join('+') || 'unused';
      const isNormal = slots.some((s) => /normal/i.test(s)), srgb = getTextureColorSpace(texture) === 'srgb', src = texture.getImage(), t0 = performance.now();
      texture.setName(`${cfg.name}_${slot.replace(/\+/g, '_')}`).setURI('');
      if (!src || texture.getMimeType() === 'image/ktx2') {
        const i = src ? ktxInfo(src) : { width: 0, height: 0 };
        log(`${slot}: already KTX2 (${i.width}×${i.height}, ${fmtB(src ? src.byteLength : 0)}): kept as it is`);
        out.push({ slot, size: [i.width, i.height], codec: 'ktx2 (as authored)', bytes: src ? src.byteLength : 0 });
        continue;
      }
      const meta = await sharp(Buffer.from(src), { limitInputPixels: false }).metadata(), limit = isNormal ? cfg.normalTex : cfg.tex;
      const f = Math.min(1, limit / Math.max(meta.width, meta.height)), w = round4(meta.width * f), h = round4(meta.height * f);
      // alpha is kept only where a material reads it
      const blended = texture.listParents().some((p) => p instanceof Material && p.getBaseColorTexture() === texture && p.getAlphaMode() !== 'OPAQUE');
      let alpha = false;
      if (blended && meta.hasAlpha) alpha = !(await sharp(Buffer.from(src), { limitInputPixels: false }).stats()).isOpaque;
      let img = sharp(Buffer.from(src), { limitInputPixels: false }).toColourspace('srgb');
      if (w !== meta.width || h !== meta.height) img = img.resize(w, h, { fit: 'fill', kernel: isNormal ? 'cubic' : 'lanczos3' });
      img = alpha ? img.ensureAlpha() : img.removeAlpha();
      const { data, info } = await img.raw().toBuffer({ resolveWithObject: true }), ch = info.channels;
      if (isNormal) for (let i = 0; i < data.length; i += ch) {              // unit length again after the resize
        const x = data[i] / 127.5 - 1, y = data[i + 1] / 127.5 - 1, z = data[i + 2] / 127.5 - 1, l = Math.hypot(x, y, z) || 1;
        data[i] = Math.round((x / l + 1) * 127.5); data[i + 1] = Math.round((y / l + 1) * 127.5); data[i + 2] = Math.round((z / l + 1) * 127.5);
      }
      const raw = sharp(data, { raw: { width: w, height: h, channels: ch } });
      let codec, bytes;
      if (useKtx) {
        const png = path.join(tmp, `t${k}.png`), dst = path.join(tmp, `t${k}.ktx2`);
        await raw.png({ compressionLevel: 1 }).toFile(png);
        const args = ['create', '--format', `R8G8B8${alpha ? 'A8' : ''}_${srgb ? 'SRGB' : 'UNORM'}`, '--assign-tf', srgb ? 'srgb' : 'linear', '--assign-primaries', srgb ? 'bt709' : 'none', '--generate-mipmap'];
        if (isNormal || (cfg.colorUastc && slots.some((sl) => /baseColor|emissive/i.test(sl)))) {      // (--color-uastc / manifest color_codec "uastc": the colour keeps its painted detail, at about 3x the bytes)
          // glTF normal maps are 3-channel XYZ: ktx's own --normal-mode would store X in RGB and Y in alpha, which no glTF viewer reads
          codec = 'uastc';
          args.push('--encode', 'uastc', '--uastc-quality', cfg.fast ? '2' : '3', '--uastc-rdo', '--uastc-rdo-l', '0.75', '--uastc-rdo-d', '32768', '--zstd', cfg.fast ? '12' : '20');
        } else {
          codec = 'etc1s';
          args.push('--encode', 'basis-lz', '--clevel', cfg.fast ? '2' : '4', '--qlevel', '255');
        }
        await ktx([...args, png, dst]);
        const buf = new Uint8Array(fs.readFileSync(dst)), i = ktxInfo(buf);
        if (i.width !== w || i.height !== h || i.levels < 2) throw new Error(`ktx wrote an unexpected file for ${slot}: ${i.width}×${i.height}, ${i.levels} levels`);
        texture.setImage(buf).setMimeType('image/ktx2'); bytes = buf.byteLength;
        codec += ` (ktx2, ${i.levels} mips)`;
      } else {
        const buf = await raw.webp(isNormal ? { quality: 95, effort: 5, smartSubsample: false } : { quality: 88, effort: 5, alphaQuality: 90 }).toBuffer();
        texture.setImage(new Uint8Array(buf)).setMimeType('image/webp'); bytes = buf.byteLength; codec = 'webp';
      }
      k++;
      log(`${slot}: ${meta.width}×${meta.height} ${meta.format} ${fmtB(src.byteLength)} → ${w}×${h} ${codec}${alpha ? ' +alpha' : ''} ${fmtB(bytes)}  (${srgb ? 'sRGB' : 'linear'}, ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
      out.push({ slot, size: [w, h], codec: codec.split(' ')[0], bytes });
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const mimes = new Set(root.listTextures().map((t) => t.getMimeType()));
  if (mimes.has('image/ktx2')) doc.createExtension(KHRTextureBasisu).setRequired(true);
  if (mimes.has('image/webp')) doc.createExtension(EXTTextureWebP).setRequired(true);
  for (const ext of root.listExtensionsUsed()) {
    if (ext.extensionName === 'EXT_texture_webp' && !mimes.has('image/webp')) ext.dispose();
    if (ext.extensionName === 'EXT_texture_avif' && !mimes.has('image/avif')) ext.dispose();
  }
  return out;
}

/* ---------- step 7: geometry compression ---------- */
async function compressGeometry(doc, cfg) {
  const root = doc.getRoot();
  for (const ext of root.listExtensionsUsed()) if (ext.extensionName === 'KHR_draco_mesh_compression') ext.dispose();
  const rawBytes = root.listAccessors().reduce((s, a) => s + a.getByteLength(), 0);
  await doc.transform(
    reorder({ encoder: MeshoptEncoder, target: 'size' }),
    quantize({ pattern: cfg.quantPos ? /.*/ : /^(NORMAL|TANGENT|TEXCOORD|COLOR|JOINTS|WEIGHTS)(_\d+)?$/, quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12, quantizeColor: 8, cleanup: false }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  await doc.transform(dedup(), prune({ keepSolidTextures: true }));
  return { rawBytes, quantBytes: root.listAccessors().reduce((s, a) => s + a.getByteLength(), 0) };
}

/* ---------- step 9: stats ---------- */
function writeStats(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.lock', wait = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {                                                  // two runs may finish at the same moment
    try { fs.mkdirSync(lock); break; } catch { if (i > 100) { try { fs.rmdirSync(lock); } catch { /* someone else did */ } } Atomics.wait(wait, 0, 0, 50); }
  }
  try {
    let all = [];
    if (fs.existsSync(file)) { try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { all = []; } }
    const list = Array.isArray(all) ? all : (all.assets ||= []);
    const at = list.findIndex((r) => r.id === record.id);
    if (at >= 0) list[at] = record; else list.push(record);
    list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    fs.writeFileSync(file + '.tmp', JSON.stringify(all, null, 1) + '\n');
    fs.renameSync(file + '.tmp', file);
  } finally { try { fs.rmdirSync(lock); } catch { /* gone */ } }
}

/* ---------- one asset ---------- */
export async function processAsset(cfg) {
  const tStart = performance.now(), notes = [], timings = {};
  let stepName = '', tStep = tStart;
  const log = (msg) => { if (!cfg.quiet) console.log(`[${cfg.id}] ${stepName.padEnd(10)} ${msg}`); };
  const step = (name) => { const now = performance.now(); if (stepName) timings[stepName.replace(/^\d /, '')] = Math.round(now - tStep); stepName = name; tStep = now; };
  const io = await getIO(), root0 = null;

  step('1 read');
  if (!fs.existsSync(cfg.input)) throw new Error(`no such file: ${cfg.input}`);
  const inBytes = fs.statSync(cfg.input).size, doc = await io.read(cfg.input), root = doc.getRoot();
  const count = () => { let tris = 0, verts = 0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) { const P = p.getAttribute('POSITION'); if (!P) continue; verts += P.getCount(); tris += p.getMode() === 4 ? (p.getIndices() ? p.getIndices().getCount() : P.getCount()) / 3 : 0; } return { tris, verts }; };
  const c0 = count();
  log(`${rel(cfg.input)}: ${fmtB(inBytes)}, ${root.listNodes().length} nodes, ${root.listMeshes().length} meshes, ${root.listMaterials().length} materials, ${root.listTextures().length} textures, ${fmtI(c0.tris)} triangles, ${fmtI(c0.verts)} vertices; extensions: ${root.listExtensionsUsed().map((e) => e.extensionName).join(', ') || 'none'}`);
  if (root.listBuffers().length > 1) await doc.transform(unpartition());
  if (root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_materials_pbrSpecularGlossiness')) { await doc.transform(metalRough()); notes.push('spec/gloss material converted to metal/rough'); }
  doc.getLogger().debug = () => {};

  let record;
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (cfg.compressOnly) {
    log('--compress-only: nodes, meshes, materials and sizes stay as authored (steps 2–5 skipped)');
    if (!cfg.normalMap) for (const m of root.listMaterials()) m.setNormalTexture(null);
    await doc.transform(prune({ keepSolidTextures: true, keepAttributes: true, keepLeaves: true }));
    step('6 textures');
    const textures = await encodeTextures(doc, cfg, log, notes);
    step('7 geometry');
    const g = await compressGeometry(doc, cfg), c1 = count(), b = getBounds(scene);
    log(`reordered for the vertex cache; ${cfg.quantPos ? 'positions int16, ' : 'positions float32, '}normals / UVs quantised; accessors ${fmtB(g.rawBytes)} → ${fmtB(g.quantBytes)} before meshopt`);
    record = { id: cfg.id, triangles: [c1.tris], vertices: c1.verts, bbox: [0, 1, 2].map((k) => +(b.max[k] - b.min[k]).toFixed(4)), textures, removed: { floaters: 0, ground_plane: 0 }, notes: ['compress-only', ...notes] };
  } else {
    if (root.listExtensionsUsed().some((e) => e.extensionName === 'EXT_mesh_gpu_instancing')) await doc.transform(uninstance());
    const G = bake(doc);
    log(`baked ${G.info.nodes} node transform(s) into the vertices; ${G.info.prims} primitive(s) → ${G.mats.length} material group(s); ${fmtI(G.idx.length / 3)} triangles, ${fmtI(G.n)} vertices; Y-up kept`);
    if (G.info.skipped) { log(`  ! ${G.info.skipped} primitive(s) that are not triangles were left out`); notes.push(`${G.info.skipped} non-triangle primitive(s) dropped`); }
    if (G.info.dropped.size) { log(`  attributes not carried over: ${[...G.info.dropped].join(', ')}`); notes.push(`dropped attributes: ${[...G.info.dropped].join(', ')}`); }
    if (root.listSkins().length || root.listAnimations().length) { log('  ! skins / animations are not carried over (static asset)'); notes.push('skins / animations dropped'); }
    if (!G.hasUV) notes.push('no UVs in the input');
    // equal materials are one material
    for (let a = 0; a < G.mats.length; a++) for (let b = a + 1; b < G.mats.length; b++) {
      if (G.mats[a] && G.mats[b] && G.mats[a] !== G.mats[b] && G.mats[a].equals(G.mats[b])) {
        for (let i = 0; i < G.n; i++) if (G.vmat[i] === b) G.vmat[i] = a;
        for (let t = 0; t < G.tmat.length; t++) if (G.tmat[t] === b) G.tmat[t] = a;
        G.mats[b] = G.mats[a];
      }
    }

    step('2 clean');
    const b0 = bounds(G.pos, G.n), eps = WELD_EPS * b0.diag, v0 = G.n, t0 = G.idx.length / 3;
    const clusters = clusterPositions(G, eps), rebuilt = fixNormals(G);
    if (rebuilt) { const msg = rebuilt === G.n ? 'normals missing: smooth normals computed' : `${fmtI(rebuilt)} broken normals (NaN / zero) rebuilt as smooth normals`; log(msg); notes.push(msg); } else log('normals: all valid, kept as authored');
    weld(G);
    log(`weld (${fmtM(eps)} = 1e-4 of the diagonal; UV seams and hard edges kept): ${fmtI(v0)} → ${fmtI(G.n)} vertices, ${fmtI(clusters)} distinct positions`);
    const degenerate = dropDegenerate(G, b0.diag);
    log(`degenerate triangles: ${fmtI(degenerate)} dropped (${fmtI(t0)} → ${fmtI(G.idx.length / 3)})`);
    const groundTris = removeGroundComponents(G, log) + removeGroundRegion(G, log);
    if (groundTris) notes.push(`GROUND PLANE removed: ${groundTris} triangles`); else log('ground plane: none found');
    const fl = removeFloaters(G, cfg.keepParts);
    if (fl.pieces) { log(`floaters: ${fl.pieces} of ${fl.components} pieces removed (${fmtI(fl.tris)} triangles; each < 1 % of the area and outside the main body's bbox + 2 %)`); notes.push(`${fl.pieces} floater(s) removed (${fl.tris} triangles)`); }
    else log(`floaters: none removed (${fl.components} connected piece(s)${fl.kept ? `; ${fl.kept} small detached piece(s) kept because keep_parts is set` : ''})`);
    compact(G);
    if (!G.idx.length) throw new Error('nothing is left of the model after cleaning');
    log(`after cleaning: ${fmtI(G.idx.length / 3)} triangles, ${fmtI(G.n)} vertices`);

    step('3 place');
    const pl = place(G, cfg);
    log(`bbox ${fmtV(pl.before.size)} (y from ${fmtM(pl.before.min[1])}) → ${fmtV(pl.after.size)} m, y_min = 0; scale × ${pl.scale.toFixed(4)}${cfg.height ? ` (${cfg.scaleAxis} = ${cfg.height} m)` : ' (no real size given)'}`);
    log(`origin on the base: centroid of the ${fmtI(pl.baseVerts)} positions in the lowest 12 %, ${fmtM(pl.offCentre)} m from the bbox centre`);

    step('4 simplify');
    const lods = buildLods(G, cfg, log);
    for (const [l, lod] of lods.entries()) {
      if (!lod.untouched && lod.limit > ERROR_LADDER[0]) notes.push(`LOD${l}: error limit relaxed to ${(lod.limit * 100).toFixed(0)} % (measured ${(lod.error * 100).toFixed(2)} %)`);
      if (lod.flags.length) notes.push(`LOD${l}: simplifier flags ${lod.flags.join('+')}`);
      if (!lod.reached) notes.push(`LOD${l}: target ${lod.target} not reached (${lod.tris} triangles)`);
    }
    if (lods[0].untouched && Number.isFinite(cfg.tris)) notes.push(`input has fewer triangles (${lods[0].tris}) than the target (${cfg.tris}): kept`);

    step('5 material');
    const slots = [...new Set(G.tmat)].sort((a, b) => a - b), matOf = new Map();
    for (const [i, slot] of slots.entries()) {
      let mat = G.mats[slot];
      if (!mat) { mat = doc.createMaterial().setMetallicFactor(0).setRoughnessFactor(0.9); log('  ! a primitive had no material: a plain matte one was made'); notes.push('no material in the input: plain matte material created'); }
      matOf.set(slot, mat);
      if ([...matOf.values()].indexOf(mat) === i) await fixMaterial(mat, i ? `${cfg.name}_${i + 1}` : cfg.name, cfg, log, notes);
    }
    const nMats = new Set(matOf.values()).size;
    if (nMats > 1) { log(`!!! ${nMats} different materials in the input: they cannot become one without re-baking the textures; ${nMats} primitives per LOD`); notes.push(`${nMats} materials kept (input does not allow one)`); }

    step('8 build');
    for (const s of root.listSkins()) s.dispose();
    for (const a of root.listAnimations()) a.dispose();
    for (const c of root.listCameras()) c.dispose();
    for (const n of root.listNodes()) n.dispose();
    for (const m of root.listMeshes()) m.dispose();
    for (const m of root.listMaterials()) if (![...matOf.values()].includes(m)) m.dispose();
    const buffer = root.listBuffers()[0] || doc.createBuffer(), ext = Math.max(...pl.after.size, 1e-6), posStep = 2 ** (Math.ceil(Math.log2(ext)) - POS_BITS);
    const built = lods.map((lod, l) => {
      const mesh = doc.createMesh(`${cfg.name}_LOD${l}`);
      let verts = 0;
      for (const g of lod.groups) {
        const e = extract(G, g.idx, posStep), acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buffer);
        const prim = doc.createPrimitive().setMaterial(matOf.get(g.slot)).setIndices(acc('SCALAR', e.I)).setAttribute('POSITION', acc('VEC3', e.P)).setAttribute('NORMAL', acc('VEC3', e.N));
        if (e.U) prim.setAttribute('TEXCOORD_0', acc('VEC2', e.U));
        if (e.C) prim.setAttribute('COLOR_0', acc('VEC4', e.C));
        mesh.addPrimitive(prim); verts += e.verts;
      }
      scene.addChild(doc.createNode(`LOD${l}`).setMesh(mesh));
      return { tris: lod.tris, verts };
    });
    scene.setName(cfg.name);
    await doc.transform(prune({ keepSolidTextures: true, keepAttributes: true }));
    log(`${built.length} node(s): ${built.map((b, l) => `LOD${l} ${fmtI(b.tris)} tris / ${fmtI(b.verts)} verts`).join(', ')}; positions float32 on a ${(posStep * 1000).toFixed(3)} mm grid`);

    step('6 textures');
    const textures = await encodeTextures(doc, cfg, log, notes);
    if (!textures.length) log('no textures');

    step('7 geometry');
    const g = await compressGeometry(doc, cfg), b = getBounds(scene);
    log(`reordered for the vertex cache; ${cfg.quantPos ? 'positions int16 (node transforms added!), ' : ''}normals 10 bit, UVs 12 bit; accessors ${fmtB(g.rawBytes)} → ${fmtB(g.quantBytes)} before meshopt; dedup + prune done`);
    if (cfg.quantPos) notes.push('positions quantised: LOD nodes carry a dequantisation transform');
    record = { id: cfg.id, triangles: built.map((x) => x.tris), vertices: built[0].verts, bbox: [0, 1, 2].map((k) => +(b.max[k] - b.min[k]).toFixed(4)), textures, removed: { floaters: fl.pieces, ground_plane: groundTris }, notes };
  }

  step('8 write');
  root.getAsset().generator = `scripts/process_asset.mjs (glTF-Transform ${root.getAsset().generator?.match(/v[\d.]+/)?.[0] || ''})`.replace(' )', ')');
  const glb = await io.writeBinary(doc);
  fs.mkdirSync(path.dirname(cfg.output), { recursive: true });
  fs.writeFileSync(cfg.output, glb);
  const texBytes = record.textures.reduce((s, t) => s + t.bytes, 0);
  log(`${rel(cfg.output)}: ${fmtB(glb.byteLength)} (textures ${fmtB(texBytes)}, geometry + JSON ${fmtB(glb.byteLength - texBytes)}); input was ${fmtB(inBytes)}: ${pct(glb.byteLength, inBytes)}; extensions: ${root.listExtensionsUsed().map((e) => e.extensionName).join(', ')}`);

  step('9 stats');
  record = { id: record.id, file: rel(cfg.output), bytes: glb.byteLength, ...record, input: { file: rel(cfg.input), bytes: inBytes, triangles: c0.tris }, seconds: 0 };
  step('');
  record.seconds = +((performance.now() - tStart) / 1000).toFixed(1); record.timings_ms = timings;
  stepName = '9 stats';
  if (cfg.statsFile) { writeStats(cfg.statsFile, record); log(`record written to ${rel(cfg.statsFile)}`); } else log('no stats file for an ad-hoc run (pass --stats <file.json> to get one)');
  log(`done in ${record.seconds} s  (${Object.entries(timings).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(', ')})`);
  return record;
}

/* ---------- command line ---------- */
const FLAGS = new Set(['all', 'lods', 'no-lods', 'no-normal', 'compress-only', 'keep-parts', 'quantize-position', 'keep-metal', 'fast', 'quiet', 'help']);
function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument "${a}"`);
    const k = a.slice(2);
    if (FLAGS.has(k)) o[k] = true;
    else { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); o[k] = argv[++i]; }
  }
  return o;
}
const num = (v, name) => { const n = Number(v); if (!(n > 0)) throw new Error(`${name} must be a positive number, got "${v}"`); return n; };
const lodsByDefault = (id) => /^(tree_|rock_|terrain)/.test(id);
/* the options of one run: manifest entry (if any) overridden by the command line */
function config(o, entry) {
  const id = entry ? entry.id : path.basename(o.out, path.extname(o.out));
  const tex = o.tex ? num(o.tex, '--tex') : entry?.texture_resolution || Infinity;
  const cfg = {
    id,
    input: entry ? path.join(ROOT, 'assets-src/raw', id, 'model.glb') : path.resolve(o.in),
    output: entry ? path.join(ROOT, 'public/models', entry.category, `${id}.glb`) : path.resolve(o.out),
    name: o.name || entry?.material_name || id,
    tris: o.tris ? num(o.tris, '--tris') : entry?.target_polycount || Infinity,
    tex,
    normalTex: o['normal-tex'] ? num(o['normal-tex'], '--normal-tex') : entry?.normal_resolution || tex,
    normalMap: o['no-normal'] ? false : entry?.normal_map !== false,
    height: o.height ? num(o.height, '--height') : entry?.real_height_m || null,
    scaleAxis: o['scale-axis'] || entry?.scale_axis || 'height',
    lods: o['no-lods'] ? false : o.lods ? true : typeof entry?.lods === 'boolean' ? entry.lods : entry ? lodsByDefault(id) : false,
    keepParts: !!(o['keep-parts'] || entry?.keep_parts),
    colorUastc: !!(o['color-uastc'] || entry?.color_codec === 'uastc'),
    compressOnly: !!o['compress-only'], quantPos: !!o['quantize-position'], keepMetal: !!o['keep-metal'], fast: !!o.fast, quiet: !!o.quiet,
    statsFile: o.stats ? path.resolve(o.stats) : entry ? STATS : null,
  };
  if (!['height', 'width'].includes(cfg.scaleAxis)) throw new Error(`scale axis must be "height" or "width", got "${cfg.scaleAxis}"`);
  return cfg;
}
async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || (!o.id && !o.all && !o.in)) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\* ?/, '')); return o.help ? 0 : 2; }
  if (o.in || o.out) {
    if (!o.in || !o.out) throw new Error('--in and --out go together');
    await processAsset(config(o, null));
    return 0;
  }
  const manifest = JSON.parse(fs.readFileSync(o.manifest ? path.resolve(o.manifest) : MANIFEST, 'utf8'));
  let entries = manifest.assets || [];
  if (o.id) { entries = entries.filter((a) => a.id === o.id); if (!entries.length) throw new Error(`"${o.id}" is not in the manifest`); }
  if (o.only) { const only = new Set(o.only.split(',')); entries = entries.filter((a) => only.has(a.id)); }
  if (o.category) entries = entries.filter((a) => a.category === o.category);
  const done = [], failed = [], missing = [];
  for (const entry of entries) {
    const cfg = config(o, entry);
    if (!fs.existsSync(cfg.input)) { if (o.id) throw new Error(`no raw model: ${rel(cfg.input)}`); missing.push(entry.id); continue; }
    try { done.push(await processAsset(cfg)); } catch (e) { if (o.id) throw e; failed.push(entry.id); console.error(`[${entry.id}] FAILED: ${e.stack || e.message}`); }
  }
  if (o.all || entries.length > 1) {
    console.log(`\n${done.length} processed, ${failed.length} failed, ${missing.length} without a raw model`);
    for (const r of done) console.log(`  ok    ${r.id.padEnd(24)} ${fmtB(r.bytes).padStart(10)}  ${r.triangles.map(fmtI).join(' / ').padEnd(24)} tris  ${fmtV(r.bbox)} m${r.removed.ground_plane ? '   ! ground plane removed' : ''}${r.removed.floaters ? `   ! ${r.removed.floaters} floater(s)` : ''}`);
    for (const id of failed) console.log(`  FAIL  ${id}`);
    if (missing.length) console.log(`  no raw model: ${missing.join(', ')}`);
  }
  return failed.length ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(`process_asset: ${e.message}`); process.exit(1); });
}

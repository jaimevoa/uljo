#!/usr/bin/env node
/* The planet's ground, rebuilt in code from the land data (assets/models/planet.bin) — not generated, not from the old mesh.
     node scripts/build_terrain.mjs      -> public/models/terrain/terrain.glb   (nodes LOD0, LOD1; meshopt)
   Why in code: the Playground game walks on ground(dir) from planet.bin; a terrain sampled from the same grid matches it
   everywhere (feet, grass, trail, water), which a generated island could not.

   Mesh: points on the sphere, denser where the title camera looks (the camp, the pond) and along the lake rims, joined by
   a spherical Delaunay triangulation; each point pushed out to ground(dir); lake beds carved below the water.
   Per vertex, for the shader:  COLOR_0 = what the ground is made of there (R dirt, G grass, B rock, A wet shore / lake bed)
                                _SHORE  = [metres inside the lake rim (negative on land), depth of the water above the bed] */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { geoDelaunay } from 'd3-geo-voronoi';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { reorder, quantize } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { loadLand, ROOT, arc, norm } from './lib/land.mjs';

const L = loadLand(), { R } = L;
const CAMP = L.at(.7, -.2), POND = L.lakes.reduce((a, b) => (b.c[1] > a.c[1] ? b : a)).c;      // the pond by the camp (pass 4: the far lake is gone)
const BED_DEPTH = .62, BED_RUN = 1.5;                   // the lake bed: how deep, and over how many metres from the rim it gets there
const SP = { pond: .13, camp: .2, far: .36, rim: .12 };   // metres between points
const cross = L.cross, dot = L.dot;
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* the ground the game walks on, with the lake beds carved */
function radius(d) {
  const g = L.ground(d), lk = L.lakeAt(d);
  if (lk <= -.05) return g;
  const bed = L.lakeAt.lake.level - .03 - BED_DEPTH * sm(0, BED_RUN, lk) - .05 * sm(-.05, .12, lk);
  return Math.min(g, bed);
}
const basis = (d) => { const a = Math.abs(d[1]) < .9 ? [0, 1, 0] : [1, 0, 0], t1 = norm(cross(a, d)), t2 = cross(d, t1); return [t1, t2]; };
const step = (d, t, e) => norm([d[0] + t[0] * e / R, d[1] + t[1] * e / R, d[2] + t[2] * e / R]);
/* a smooth normal: the height grid is 8-bit (1.6 cm steps), so the slope is taken across 0.3 m of averaged samples */
function smoothR(d) { const [t1, t2] = basis(d); let s = radius(d) * 2; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) s += radius(step(step(d, t1, a * .13), t2, b * .13)); return s / 6; }
function normalAt(d) {
  const [t1, t2] = basis(d), e = .16;
  const g1 = (smoothR(step(d, t1, e)) - smoothR(step(d, t1, -e))) / (2 * e), g2 = (smoothR(step(d, t2, e)) - smoothR(step(d, t2, -e))) / (2 * e);
  return norm([d[0] - g1 * t1[0] - g2 * t2[0], d[1] - g1 * t1[1] - g2 * t2[1], d[2] - g1 * t1[2] - g2 * t2[2]]);
}

/* what the old ground was made of, from its colours (assets-src/work/old_ground_colour.png, written by build_layout.mjs) */
const og = await sharp(path.join(ROOT, 'assets-src/work/old_ground_colour.png')).removeAlpha().raw().toBuffer();
function oldColour(d) {                                  // mean of the known cells within ~0.35 m (the lite mesh leaves holes)
  let r = 0, g = 0, b = 0, n = 0; const [t1, t2] = basis(d);
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const c = L.cell(step(step(d, t1, i * .16), t2, j * .16)), o = c * 3; if (og[o] + og[o + 1] + og[o + 2] > 12) { r += og[o]; g += og[o + 1]; b += og[o + 2]; n++; } }
  return n ? [r / n, g / n, b / n] : null;
}
function splat(d, nrm) {
  const lk = L.lakeAt(d), kind = L.kind(d), slope = 1 - dot(d, nrm), oc = oldColour(d);
  let grass = kind === 1 ? 1 : .15, dirt = 0, rock = 0;
  if (oc) {
    const [r, g, b] = oc, mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
    const green = g >= r * .98 && g > b * 1.1 && sat > .2, brown = r > g * 1.05 && r > b * 1.25, grey = sat < .22 || b >= g * .98;
    if (grey) { rock = .9; grass *= .25; } else if (brown) { dirt = .85; grass *= .35; } else if (green) { grass = Math.max(grass, .9); }
    else { dirt = .4; }
  } else if (kind !== 1) { rock = .5; dirt = .3; }
  rock = Math.max(rock, sm(.10, .28, slope));              // steep = bare rock
  if (rock > .5) { grass *= 1 - rock; dirt *= 1 - rock * .5; }
  let wet = sm(-.45, .05, lk);                             // the bank darkens toward the water; the bed is all "wet"
  if (lk > 0) { grass = 0; dirt *= .3; rock *= .5; wet = 1; }
  else { grass *= 1 - wet * .85; }
  const s = Math.max(1e-3, grass + dirt + rock + wet * .0);
  return [dirt / Math.max(1, s), grass / Math.max(1, s), rock / Math.max(1, s), wet];
}

function build(scale) {
  /* points: lake rims first (crisp shores), then a fine lattice thinned to the spacing wanted at each place */
  const pts = [], hash = new Map(), CELL = .5, key = (p) => `${Math.floor(p[0] * R / CELL)},${Math.floor(p[1] * R / CELL)},${Math.floor(p[2] * R / CELL)}`;
  const want = (d) => { const dp = arc(d, POND, R), dc = arc(d, CAMP, R); return scale * (dp < 5.2 ? SP.pond : dc < 9.3 ? SP.camp + (SP.far - SP.camp) * sm(7.5, 9.3, dc) : SP.far); };
  const tooClose = (d, s) => { const q = [d[0] * R, d[1] * R, d[2] * R], k = Math.ceil(s / CELL); const cx = Math.floor(q[0] / CELL), cy = Math.floor(q[1] / CELL), cz = Math.floor(q[2] / CELL);
    for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) for (let c = -k; c <= k; c++) { const arr = hash.get(`${cx + a},${cy + b},${cz + c}`); if (arr) for (const p of arr) if (Math.hypot(p[0] * R - q[0], p[1] * R - q[1], p[2] * R - q[2]) < s) return true; } return false; };
  const add = (d) => { pts.push(d); const k = key(d); (hash.get(k) || hash.set(k, []).get(k)).push(d); };
  for (const lake of L.lakes) for (const off of [0, -.16, .2, .5]) {
    const N = Math.round(2 * Math.PI * 2.4 / (SP.rim * scale));
    for (let i = 0; i < N; i++) {
      const a = i / N * 2 * Math.PI, f = a / (2 * Math.PI) * lake.rim.length, i0 = Math.floor(f) % lake.rim.length, rimM = lake.rim[i0] * (1 - (f - Math.floor(f))) + lake.rim[(i0 + 1) % lake.rim.length] * (f - Math.floor(f));
      const ang = (rimM - off) / R; if (ang <= .02) continue;
      const d = norm([0, 1, 2].map((k) => lake.c[k] * Math.cos(ang) + (lake.e1[k] * Math.cos(a) + lake.e2[k] * Math.sin(a)) * Math.sin(ang)));
      if (!tooClose(d, SP.rim * scale * .7)) add(d);
    }
  }
  const NF = Math.round(4 * Math.PI * R * R / (SP.pond * scale) ** 2), ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < NF; i++) { const y = 1 - 2 * (i + .5) / NF, r = Math.sqrt(1 - y * y), d = [Math.cos(ga * i) * r, y, Math.sin(ga * i) * r]; if (!tooClose(d, want(d) * .92)) add(d); }
  const del = geoDelaunay(pts.map((d) => [Math.atan2(d[2], d[0]) * 180 / Math.PI, Math.asin(d[1]) * 180 / Math.PI]));
  const n = pts.length, P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 4), S = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const d = pts[i], r = radius(d), nr = normalAt(d), sp = splat(d, nr), lk = L.lakeAt(d);
    P.set([d[0] * r, d[1] * r, d[2] * r], i * 3); N.set(nr, i * 3); C.set(sp, i * 4);
    S[2 * i] = Math.max(-4, Math.min(4, lk)); S[2 * i + 1] = lk > -.05 ? Math.max(0, L.lakeAt.lake.level + .0 - r) : 0;
  }
  const idx = new Uint32Array(del.triangles.length * 3); let k = 0;
  for (const [a, b, c] of del.triangles) {               // outward winding
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2], n1 = cross([P[3 * b] - ax, P[3 * b + 1] - ay, P[3 * b + 2] - az], [P[3 * c] - ax, P[3 * c + 1] - ay, P[3 * c + 2] - az]);
    if (dot(n1, [ax, ay, az]) >= 0) { idx[k++] = a; idx[k++] = b; idx[k++] = c; } else { idx[k++] = a; idx[k++] = c; idx[k++] = b; }
  }
  return { P, N, C, S, idx, n, tris: del.triangles.length };
}

const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene('terrain');
const mat = doc.createMaterial('terrain_planet').setRoughnessFactor(.95).setMetallicFactor(0).setBaseColorFactor([.45, .5, .4, 1]);
for (const [name, scale] of [['LOD0', 1], ['LOD1', 1.75]]) {
  const t0 = Date.now(), g = build(scale);
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(g.P).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(g.N).setBuffer(buffer))
    .setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(g.C).setBuffer(buffer))
    .setAttribute('_SHORE', doc.createAccessor().setType('VEC2').setArray(g.S).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(g.idx).setBuffer(buffer));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  let rmin = 1e9, rmax = 0; for (let i = 0; i < g.n; i++) { const r = Math.hypot(g.P[3 * i], g.P[3 * i + 1], g.P[3 * i + 2]); rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); }
  console.log(name, g.n, 'vertices', g.tris, 'triangles', 'radius', rmin.toFixed(2), '..', rmax.toFixed(2), ((Date.now() - t0) / 1000).toFixed(1) + ' s');
}
await MeshoptEncoder.ready;
doc.createExtension(KHRMeshQuantization).setRequired(true);
await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize({ pattern: /^(NORMAL|COLOR_0)$/, quantizeNormal: 10, quantizeColor: 8 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
const out = path.join(ROOT, 'public/models/terrain/terrain.glb'); fs.mkdirSync(path.dirname(out), { recursive: true });
await new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).write(out, doc);
console.log('wrote', path.relative(ROOT, out), (fs.statSync(out).size / 1024).toFixed(0), 'KB');

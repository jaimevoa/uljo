#!/usr/bin/env node
/* Phase 7 — where every separate asset stands.
     node scripts/build_scene.mjs      -> public/models/scene.json   (read by assets/js/scene/props.js)

   The composition is the old one: trees, boulders, rocks and bushes go where the old fused mesh had them
   (assets-src/scene_layout.json, from scripts/build_layout.mjs), the camp's ten trees and the forest keep their spots.
   On top of that comes the dressing: stones round the ponds, ferns and mushrooms tucked against rocks and trunks,
   flower clumps in the lawn, a stump, a fallen log and a log seat by the fire.
   Rules: random yaw, +-10-20 % scale, a variant never stands next to itself, rocks sink into the ground.

   Tweak here: FLOWERS, MUSHROOMS, POND_STONE_GAP, the size tables, SEED. */
import fs from 'node:fs';
import path from 'node:path';
import { loadLand, ROOT, arc, norm } from './lib/land.mjs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const SEED = 20261202, FLOWERS = 46, MUSHROOMS = 12, POND_STONE_GAP = 2.7;      // (pass 2: fewer pond stones, on the bank — the blue blobs in the water read as a mess)
const L = loadLand(), { R } = L;
const layout = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/scene_layout.json'), 'utf8'));
const stats = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/qc/stats.json'), 'utf8')).map((s) => [s.id, s]));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/manifest.json'), 'utf8'));
/* scene-rebuild pass 2: the OLD firs are back (the owner liked them; the generated trees looked plastic). They were lifted
   out of the old model by scripts/extract_old_firs.py: the camp's own trees stand where they stood (old_firs_camp.glb,
   placed as is by kit.js), and three of them (old_fir_A/B/C) are planted at the yard and forest spots. Their sizes are
   read from the files themselves. */
const OLD = (() => {
  const j = path.join(ROOT, 'assets-src/old_firs.json'); if (!fs.existsSync(j)) return null;
  const info = JSON.parse(fs.readFileSync(j, 'utf8')), ids = ['old_fir_A', 'old_fir_B', 'old_fir_C'].filter((id) => fs.existsSync(path.join(ROOT, 'public/models/trees', id + '.glb')));
  return ids.length ? { info, ids, camp: fs.existsSync(path.join(ROOT, 'public/models/trees/old_firs_camp.glb')) } : null;
})();
if (OLD) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  await MeshoptDecoder.ready;
  for (const id of OLD.ids) {
    const doc = await io.read(path.join(ROOT, 'public/models/trees', id + '.glb')); let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; const tris = [];
    for (const node of doc.getRoot().listNodes()) { const m = node.getMesh(); if (!m) continue; let t = 0; for (const pr of m.listPrimitives()) { const b = getBounds(node); const a = pr.getAttribute('POSITION'); t += (pr.getIndices() ? pr.getIndices().getCount() : a.getCount()) / 3; if (/LOD0/.test(node.getName()) || !/LOD/.test(node.getName())) { mn = mn.map((v, i) => Math.min(v, b.min[i])); mx = mx.map((v, i) => Math.max(v, b.max[i])); } } tris[+(/LOD(\d)/.exec(node.getName()) || [0, 0])[1]] = t; }
    stats[id] = { id, bbox: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], triangles: tris.filter((x) => x != null) };
    manifest.assets.push({ id, category: 'trees' });
  }
}
const have = (id) => !!stats[id] && fs.existsSync(path.join(ROOT, 'public/models', manifest.assets.find((a) => a.id === id).category, id + '.glb'));
let seed = SEED; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const rr = (a, b) => a + (b - a) * rnd(), pick = (a) => a[Math.floor(rnd() * a.length)];
const CAMP = L.at(.7, -.2), FIRE = [0, 1, 0], SEAT = L.at(1.06, .14), POND = L.lakes.reduce((a, b) => (b.c[1] > a.c[1] ? b : a));      // the pond by the camp (pass 4: the far lake is gone)
const H = (id) => stats[id].bbox[1], Wd = (id) => Math.max(stats[id].bbox[0], stats[id].bbox[2]);
const offset = (d, east, toward) => { const [x, z] = L.mapOf(d); return L.at(x + east, z + toward); };      // camp side only
const around = (d, dist, ang) => {                                    // a direction dist metres from d (anywhere on the planet)
  const a = Math.abs(d[1]) < .9 ? [0, 1, 0] : [1, 0, 0], t1 = norm(L.cross(a, d)), t2 = L.cross(d, t1), k = dist / R;
  return norm([0, 1, 2].map((i) => d[i] * Math.cos(k) + (t1[i] * Math.cos(ang) + t2[i] * Math.sin(ang)) * Math.sin(k)));
};
const inHouse = (d) => { if (d[1] < .3) return false; const [x, z] = L.mapOf(d); return x > .7 && x < 4.7 && z > -5.7 && z < -1.1; };
const onTrail = (d, w) => L.trail.some((t) => arc(d, t, R) < w);
const nearPortal = (d) => arc(d, L.portal.c, R) < 3.9;
/* scene-rebuild pass 2: no tree in front of the portal (the owner asked): none within 4.8 m of it, and none in the
   open approach to it from the camp side (the map strip x 6.5 .. 13.5, z 1.4 .. 6.1) */
const portalClear = (d) => { if (arc(d, L.portal.c, R) < 4.8) return false; if (d[1] < .2) return true; const [x, z] = L.mapOf(d); return !(x > 6.5 && x < 13.5 && Math.abs(z - 3.75) < 2.35); };

const inst = {};                                                     // asset id -> [[dx,dy,dz, yaw, scale, sink], ...]
const placed = [];                                                   // {d, id, r} — for "never next to itself" and spacing
function put(id, d, { height, width, yaw = rr(0, 6.283), sink = 0, jitter = .12, r = .3, group } = {}) {
  if (!have(id)) return false;
  if (/^(tree_|old_fir)/.test(id) && (!portalClear(d) || onTrail(d, 1.8))) return false;      // (pass 3: never on the walking path)
  let s = height ? height / H(id) : width ? width / Wd(id) : 1; s *= 1 + rr(-jitter, jitter);
  (inst[id] ||= []).push([+d[0].toFixed(5), +d[1].toFixed(5), +d[2].toFixed(5), +yaw.toFixed(3), +s.toFixed(4), +(sink * H(id) * s).toFixed(3)]);      // sink = a share of the instance's height
  placed.push({ d, id, r: r * s, group: group || id });
  return true;
}
/* choose a variant so that the nearest already-placed thing of the same group within `reach` is a different one */
function variant(options, d, reach) {
  options = options.filter(have); if (!options.length) return null;
  const near = placed.filter((p) => options.includes(p.id) && arc(p.d, d, R) < reach).sort((a, b) => arc(a.d, d, R) - arc(b.d, d, R));
  const taken = new Set(near.slice(0, 2).map((p) => p.id)), free = options.filter((o) => !taken.has(o));
  if (free.length) return pick(free);
  const last = near[0] && near[0].id; const alt = options.filter((o) => o !== last); return alt.length ? pick(alt) : options[0];
}
const clear = (d, r) => !placed.some((p) => arc(p.d, d, R) < p.r + r);

/* ---------------- trees ---------------- */
const DARK = ['tree_pine_dark_A', 'tree_pine_dark_B', 'tree_pine_dark_C'], WARM = ['tree_conifer_warm_A', 'tree_conifer_warm_B', 'tree_conifer_warm_C'];
const treeH = { tree_pine_dark_A: [4.6, 6.4], tree_pine_dark_B: [4.2, 5.6], tree_pine_dark_C: [2.0, 3.3], tree_conifer_warm_A: [3.4, 4.9], tree_conifer_warm_B: [2.2, 3.6], tree_conifer_warm_C: [3.8, 5.6] };
const fit = (id, h) => Math.min(treeH[id][1], Math.max(treeH[id][0], h));
const isTree = (id) => /^(tree_|old_fir)/.test(id);
/* the old camp trees, standing as they stood: their spots are taken (nothing else is planted on them) */
const oldCamp = OLD && OLD.camp ? (OLD.info.camp || OLD.info.trees || []).filter((t) => t.dir) : [];
for (const t of oldCamp) placed.push({ d: t.dir, id: 'old_fir_camp', r: Math.max(.3, t.trunk_radius_m || .3), group: 'old_fir_camp' });
const OLDV = OLD ? OLD.ids : null;
const oldHas = (d) => oldCamp.some((t) => arc(t.dir, d, R) < 1.4);
// the old mesh's own dark firs: same spots, tall narrow / old broad / young by how tall each was (scene-rebuild pass 2:
// the ones near the camp are the old trees themselves now; further out, the old firs' three variants)
for (const o of layout.objects.filter((o) => o.kind === 'tree_dark')) {
  if (OLDV) { if (oldHas(o.dir)) continue; const id = variant(OLDV, o.dir, 5); if (id) put(id, o.dir, { height: Math.max(2.4, o.height * 1.05), sink: .02, r: .34 }); continue; }
  const opts = o.height >= 4.6 ? ['tree_pine_dark_A', 'tree_pine_dark_B'] : o.height >= 3.4 ? DARK : ['tree_pine_dark_C', 'tree_pine_dark_B'];
  const id = variant(opts, o.dir, 4.5); if (id) put(id, o.dir, { height: fit(id, o.height * 1.08), sink: .022, r: .34 });
}
// the camp's ten trees (where the old yellow trees stood): the warm conifers, amber in their own colour
for (const y of layout.planted_firs.yard) {
  if (OLDV) {                                         // as on the live site: the old fir, at the old size (3.9 m x its scale)
    if (oldHas(y.dir)) continue; const sw = (OLD.info.variants || []).find((v) => v.swap_trees_fir), yid = sw && OLDV.includes(sw.id) ? sw.id : variant(OLDV, y.dir, 4.5);      // the fir the live site planted there
    put(yid, y.dir, { height: 3.9 * y.scale, yaw: y.yaw, sink: .04, r: .34, jitter: 0 }); continue;
  }
  const want = 3.9 * y.scale * 1.12, opts = want < 2.6 ? ['tree_conifer_warm_B', 'tree_pine_dark_C'] : want > 3.7 ? ['tree_conifer_warm_A', 'tree_conifer_warm_C'] : ['tree_conifer_warm_A', 'tree_conifer_warm_B'];
  const id = variant(opts, y.dir, 4.5) || variant(DARK, y.dir, 4.5); if (id) put(id, y.dir, { height: fit(id, want), yaw: y.yaw, sink: .022, r: .34 });
}
// the forest round the planet
/* pass 3: the orange autumn trees are back, in the forest only — never in the title picture (the camp's side within 12 m,
   and the strip the title camera looks across) */
const WARMV = ['tree_conifer_warm_A', 'tree_conifer_warm_B', 'tree_conifer_warm_C'].filter(have);
const inTitle = (d) => { if (arc(d, CAMP, R) < 12.5) return true; if (d[1] < .25) return false; const [x, z] = L.mapOf(d); return z > 2 && Math.abs(x) < 9; };
let warmN = 0;
for (const f of layout.planted_firs.forest) {
  if (WARMV.length && !inTitle(f.dir) && rnd() < .42) { const id = variant(WARMV, f.dir, 5); if (id && put(id, f.dir, { height: fit(id, 3.9 * f.scale * 1.1), yaw: f.yaw, sink: .022, r: .34 })) { warmN++; continue; } }
  if (OLDV) { if (oldHas(f.dir)) continue; const id = variant(OLDV, f.dir, 5); put(id, f.dir, { height: 3.9 * f.scale * (f.sink || 1), yaw: f.yaw, sink: .04, r: .34, jitter: .06 }); continue; }
  const want = 3.9 * f.scale, id = variant(rnd() < .3 ? WARM : want < 3.6 ? DARK : ['tree_pine_dark_A', 'tree_pine_dark_B'], f.dir, 5);
  if (id) put(id, f.dir, { height: fit(id, want), yaw: f.yaw, sink: .028, r: .34 });
}

/* ---------------- boulders, rocks ---------------- */
const BOULDER = ['rock_boulder_A', 'rock_boulder_B', 'rock_boulder_C'], MEDIUM = ['rock_medium_A', 'rock_medium_B'];
for (const o of layout.objects.filter((o) => /boulder/.test(o.kind))) {
  const slim = o.height / (2 * o.radius), opts = slim > 1.15 ? ['rock_boulder_C', 'rock_boulder_A'] : slim < .6 ? ['rock_boulder_B', 'rock_boulder_A'] : BOULDER;
  const id = variant(opts, o.dir, 6); if (!id) continue;
  const w = Math.min(2.3, Math.max(1.0, o.radius * 2.25));
  put(id, o.dir, id === 'rock_boulder_C' ? { height: Math.min(2.2, Math.max(1.3, o.height * 1.05)), sink: .1, r: .5 } : { width: w, sink: id === 'rock_boulder_A' ? .3 : .16, r: w * .42 });
  // a natural cluster: one or two medium rocks and a few pebbles tucked against it
  const n = 1 + (rnd() < .6 ? 1 : 0);
  for (let k = 0; k < n; k++) { const d = around(o.dir, o.radius * 1.1 + rr(.25, .5), rr(0, 6.283)); if (L.lakeAt(d) < -.1 && !inHouse(d)) put(variant(MEDIUM, d, 3) || 'rock_medium_A', d, { width: rr(.38, .62), sink: .16, r: .25, jitter: 0 }); }
  for (let k = 0; k < 3; k++) { const d = around(o.dir, o.radius * 1.1 + rr(.3, .8), rr(0, 6.283)); if (L.lakeAt(d) < -.05 && !inHouse(d)) put(have('pebbles_A') && rnd() < .6 ? 'pebbles_A' : 'stone_pond_A', d, { width: rr(.26, .44), sink: .12, r: .05, jitter: 0 }); }
}
for (const o of layout.objects.filter((o) => o.kind === 'rock' || o.kind === 'pond_stone')) {
  if (inHouse(o.dir)) continue;
  put(variant(MEDIUM, o.dir, 4) || 'rock_medium_A', o.dir, { width: Math.min(1.0, Math.max(.45, o.radius * 1.9)), sink: .16, r: .3 });
}

/* ---------------- the ponds: flat water-worn stones along the rim, one stepping stone ---------------- */
const stones = [];
for (const lake of L.lakes) {
  const N = lake.rim.length; let a = rr(0, 1);
  while (a < 6.283 + .001) {
    const f = a / 6.283 * N, i0 = Math.floor(f) % N, rim = lake.rim[i0] * (1 - (f % 1)) + lake.rim[(i0 + 1) % N] * (f % 1);
    const inside = rr(-.34, -.02), ang = (rim - inside) / R;
    const d = norm([0, 1, 2].map((k) => lake.c[k] * Math.cos(ang) + (lake.e1[k] * Math.cos(a) + lake.e2[k] * Math.sin(a)) * Math.sin(ang)));
    const w = rr(.24, .52);
    if (clear(d, w * .45) && !inHouse(d) && !onTrail(d, .5)) { put('stone_pond_A', d, { width: w, sink: .38, r: w * .45, jitter: 0 }); stones.push(d); if (rnd() < .45) put(have('pebbles_A') && rnd() < .6 ? 'pebbles_A' : 'stone_pond_A', around(d, rr(.3, .5), rr(0, 6.283)), { width: rr(.22, .4), sink: .12, r: .05, jitter: 0 }); }
    a += (POND_STONE_GAP * rr(.6, 1.5)) / rim;
  }
}
const STEP = L.at(.95, 3.15);                                        // the stepping stone, in the camp's pond where the title camera sees it
put('stone_pond_A', STEP, { width: .74, sink: .7, r: .4, jitter: 0, yaw: 1.1 });      // its top just clears the water

/* ---------------- bushes, ferns, flowers, mushrooms ---------------- */
const treeSpots = placed.filter((p) => /^(tree_|old_fir)/.test(p.id));
const nearTree = (d, m) => treeSpots.some((t) => arc(t.d, d, R) < m);
for (const o of layout.objects.filter((o) => o.kind === 'bush')) {
  const id = variant(['bush_leafy_A', 'bush_leafy_B'], o.dir, 5); if (id && !inHouse(o.dir) && clear(o.dir, .3)) put(id, o.dir, id === 'bush_leafy_A' ? { height: rr(.8, 1.05), sink: .05, r: .45 } : { height: rr(.55, .72), sink: .05, r: .5 });
}
for (const o of layout.objects.filter((o) => o.kind === 'bush_orange_old' || o.kind === 'plant_warm')) {      // where the old mesh had its orange undergrowth
  if (inHouse(o.dir) || nearPortal(o.dir) || L.lakeAt(o.dir) > -.2 || onTrail(o.dir, .7) || nearTree(o.dir, 1.25) || arc(o.dir, FIRE, R) < 2.3 || arc(o.dir, SEAT, R) < 2.2 || !clear(o.dir, .35)) continue;
  if (o.height > .9) { const id = variant(['bush_leafy_B', 'bush_leafy_A'], o.dir, 5); if (id) put(id, o.dir, id === 'bush_leafy_A' ? { height: rr(.75, .95), sink: .05, r: .45 } : { height: rr(.5, .68), sink: .05, r: .5 }); }
  else put('fern_A', o.dir, { height: rr(.42, .62), sink: .05, r: .2 });
}
// ferns against boulders and trunks
for (const p of placed.filter((p) => /rock_boulder|tree_pine_dark|old_fir/.test(p.id))) {
  if (rnd() > (p.id.startsWith('rock') ? .9 : .45)) continue;
  for (let k = 0, n = p.id.startsWith('rock') ? 2 : 1; k < n; k++) { const d = around(p.d, p.r + rr(.18, .4), rr(0, 6.283)); if (L.lakeAt(d) < -.15 && !inHouse(d) && !onTrail(d, .55) && L.kind(d) !== 2 && clear(d, .15)) put('fern_A', d, { height: rr(.36, .6), sink: .05, r: .18 }); }
}
// glowing mushrooms: at trunks near the camp, by the pond, on the far bank
{ let n = 0; const cands = treeSpots.filter((t) => arc(t.d, CAMP, R) < 11).sort(() => rnd() - .5);
  for (const t of cands) { if (n >= MUSHROOMS - 3) break; const d = around(t.d, rr(.38, .6), rr(0, 6.283)); if (L.lakeAt(d) < -.1 && !inHouse(d) && !onTrail(d, .5) && clear(d, .12)) { put('mushrooms_A', d, { height: rr(.2, .32), sink: .07, r: .12 }); n++; } }
  for (const m of [[-1.55, 2.05], [2.55, 3.1], [-.9, 5.6]]) { const d = L.at(m[0], m[1]); if (L.lakeAt(d) < -.05) put('mushrooms_A', d, { height: rr(.22, .3), sink: .07, r: .12 }); } }
// flower clumps in the lawn round the camp (soft glowing bells)
{ let n = 0, tries = 0;
  while (n < FLOWERS && tries++ < 4000) {
    const a = rr(0, 6.283), dist = 1.8 + Math.pow(rnd(), .8) * 9, d = around(CAMP, dist, a);
    if (L.kind(d) !== 1 || L.lakeAt(d) > -.25 || inHouse(d) || onTrail(d, .7) || arc(d, FIRE, R) < 1.5 || arc(d, SEAT, R) < 1.0 || L.free(d) < .25 || !clear(d, .2)) continue;
    if (have('flowers_B') && rnd() < .28) put('flowers_B', d, { width: rr(.22, .34), sink: .08, r: .16 }); else put('flowers_A', d, { height: rr(.24, .36), sink: .12, r: .16 }); n++;
    if (rnd() < .5) { const d2 = around(d, rr(.25, .45), rr(0, 6.283)); if (L.kind(d2) === 1 && L.lakeAt(d2) < -.2 && clear(d2, .1)) put('flowers_A', d2, { height: rr(.18, .28), sink: .12, r: .12 }); }
  } }

// pass 5: the glowing mushrooms and flowers all over the planet too — in the forest he walks in, not only round the camp
{ let n = 0; const far = treeSpots.filter((t) => arc(t.d, CAMP, R) >= 11).sort(() => rnd() - .5);
  for (const t of far) {
    if (n >= 44) break;
    for (let j = 0, k = rnd() < .5 ? 3 : 1; j < k; j++) { const d = around(t.d, rr(.4, .8), rr(0, 6.283)); if (L.lakeAt(d) < -.1 && !inHouse(d) && !onTrail(d, .5) && clear(d, .1)) { put('mushrooms_A', d, { height: rr(.18, .34), sink: .07, r: .1 }); n++; } }
  }
  let m = 0, tries = 0;
  while (m < 64 && tries++ < 12000) {
    const u = rnd() * 2 - 1, a = rnd() * 6.283, q = Math.sqrt(1 - u * u), d = [q * Math.cos(a), u, q * Math.sin(a)];
    if (arc(d, CAMP, R) < 11 || L.kind(d) !== 1 || L.lakeAt(d) > -.25 || inHouse(d) || onTrail(d, .6) || L.free(d) < .2 || !clear(d, .2)) continue;
    const id = have('flowers_B') && rnd() < .3 ? 'flowers_B' : 'flowers_A';
    put(id, d, id === 'flowers_B' ? { width: rr(.22, .34), sink: .08, r: .16 } : { height: rr(.22, .36), sink: .12, r: .16 }); m++;
    if (rnd() < .6) { const d2 = around(d, rr(.25, .5), rr(0, 6.283)); if (L.kind(d2) === 1 && L.lakeAt(d2) < -.2 && clear(d2, .1)) put('flowers_A', d2, { height: rr(.18, .3), sink: .12, r: .12 }); }
  } }

/* ---------------- wood by the fire ---------------- */
const SEAT_LOG = L.at(-1.02, .42), STUMP = L.at(-2.55, 2.35), LOG = L.at(3.55, 2.35);
put('log_seat_A', SEAT_LOG, { height: .52, sink: .06, r: .22, jitter: 0, yaw: .7 });
put('stump_A', STUMP, { height: .5, sink: .07, r: .4, jitter: 0, yaw: 2.2 });
put('mushrooms_A', around(STUMP, .42, 1.2), { height: .26, sink: .07, r: .1 });
put('log_fallen_A', LOG, { width: 2.3, sink: .14, r: .5, jitter: 0, yaw: 2.5 });
put('fern_A', around(LOG, .55, 4.2), { height: .5, sink: .05, r: .15 });

/* ---------------- write ---------------- */
const assets = {};
for (const id of Object.keys(inst)) {
  const m = manifest.assets.find((a) => a.id === id), s = stats[id];
  assets[id] = { file: `${m.category}/${id}.glb`, size: s.bbox.map((v) => +v.toFixed(3)), tris: s.triangles,
    kind: /^(tree_|old_fir)/.test(id) ? 'tree' : /^(bush|fern|flowers|mushrooms)/.test(id) ? 'plant' : /^(rock|stone|pebbles)/.test(id) ? 'rock' : 'prop',
    glow: id.startsWith('mushrooms') ? 1.6 : id.startsWith('flowers') ? .55 : 0,
    collide: /^(tree_|old_fir)/.test(id) ? .3 : /rock_boulder/.test(id) ? .8 : /^(stump|log_seat)/.test(id) ? .9 : 0 };
}
const out = { version: 1, generator: 'scripts/build_scene.mjs', seed: SEED, format: 'instances[id] = [dirX, dirY, dirZ, yaw, scale, sink_m]; position = dir * (ground(dir) - sink); +Y of the asset = dir',
  anchors: { stepping_stone: STEP.map((v) => +v.toFixed(5)), log_seat: SEAT_LOG.map((v) => +v.toFixed(5)), stump: STUMP.map((v) => +v.toFixed(5)), fallen_log: LOG.map((v) => +v.toFixed(5)), pond_stones: stones.slice(0, 40).map((d) => d.map((v) => +v.toFixed(4))) },
  assets, instances: inst };
fs.writeFileSync(path.join(ROOT, 'public/models/scene.json'), JSON.stringify(out));
/* the cabin's placement travels with the models (the scene reads public/models/hero/cabin.json) */
{ const src = path.join(ROOT, 'assets-src/cabin_placement.json'); if (fs.existsSync(src)) fs.writeFileSync(path.join(ROOT, 'public/models/hero/cabin.json'), JSON.stringify(JSON.parse(fs.readFileSync(src, 'utf8')))); }
{ const src = path.join(ROOT, 'assets-src/old_firs.json'); if (fs.existsSync(src)) fs.writeFileSync(path.join(ROOT, 'public/models/trees/old_firs.json'), JSON.stringify(JSON.parse(fs.readFileSync(src, 'utf8')))); }
let total = 0, tris0 = 0; for (const [id, a] of Object.entries(inst)) { total += a.length; tris0 += a.length * stats[id].triangles[0]; console.log(' ', id.padEnd(22), String(a.length).padStart(3), 'instances'); }
console.log(total, 'instances of', Object.keys(inst).length, 'assets;', tris0.toLocaleString(), 'triangles if everything were LOD0;', (fs.statSync(path.join(ROOT, 'public/models/scene.json')).size / 1024).toFixed(1), 'KB');

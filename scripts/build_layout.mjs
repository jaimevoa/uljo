#!/usr/bin/env node
/* Phase 0 — rebuild the scene layout from the OLD fused planet mesh.
   The old island is one merged mesh, so there are no object transforms to read. This finds where every tree, boulder,
   rock and bush stands (from the land grids: "hull" = height of whatever stands on the ground, and from the old
   texture's colours), so the new scene can put separate assets in the same places and keep the composition.

     node scripts/build_layout.mjs        -> assets-src/scene_layout.json  +  assets-src/audit/layout_top.png

   Method: trees = local maxima of the hull grid (>= 2 m); low things = connected patches 0.35..2 m tall away from trunks;
   colour = the old texture sampled at the topmost vertex of each grid cell (orange = the old yellow trees, which the
   site already removes; grey/violet = stone; green = bush). The house, the portal cliff and the lakes are left out. */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import draco3d from 'draco3dgltf';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { loadLand, ROOT, arc, norm } from './lib/land.mjs';

const TREE_MIN = 2.0, TREE_SEP = 1.15, LOW_MIN = .35, LOW_MAX = 2.0, TRUNK_KEEP = 1.0;
const HOUSE = { x0: .5, x1: 4.9, z0: -5.9, z1: -.9 };             // the cabin's footprint on the lawn's map (+ margin)
const PORTAL_KEEP = 4.2, HATCH = [.55, 3.9, 1.9];                   // metres round the portal; the old hatch (x, z, r)
const YARD = [[-.1, -4.3, 1, .4], [-1.05, -1.05, .5, 2.1], [-6.5, 1.25, .92, 1.3], [-4.35, 2.4, .76, 3.9], [-6.5, -2.4, .9, 5.2], [-2.75, -8.25, .9, .9],
  [4.0, -8.4, 1, 2.6], [5.3, -7.4, .84, 4.4], [4.7, -9.4, .8, .2], [1.38, 7.2, .56, 3.3]];     // assets/js/planet-trees.js

const L = loadLand(), { W, H, R } = L;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
const doc = await io.read(path.join(ROOT, 'assets/models/planet.glb'));
const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
const pos = prim.getAttribute('POSITION').getArray(), uv = prim.getAttribute('TEXCOORD_0').getArray();
const tex = prim.getMaterial().getBaseColorTexture();
const { data: px, info: pi } = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const nV = pos.length / 3;

/* per grid cell: the colour of the topmost vertex, and of the vertex nearest the ground (the terrain's own colour) */
const topR = new Float32Array(L.n).fill(-1), topC = new Uint8Array(L.n * 3), gndD = new Float32Array(L.n).fill(1e9), gndC = new Uint8Array(L.n * 3);
for (let i = 0; i < nV; i++) {
  const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2], r = Math.hypot(x, y, z), d = [x / r, y / r, z / r], c = L.cell(d);
  let u = uv[2 * i], v = uv[2 * i + 1]; u -= Math.floor(u); v -= Math.floor(v);
  const p = (Math.min(pi.height - 1, Math.floor(v * pi.height)) * pi.width + Math.min(pi.width - 1, Math.floor(u * pi.width))) * 3;
  if (r > topR[c]) { topR[c] = r; topC[3 * c] = px[p]; topC[3 * c + 1] = px[p + 1]; topC[3 * c + 2] = px[p + 2]; }
  const h = Math.abs(r - (L.tmin + L.T[c] * L.tstep));
  if (h < gndD[c]) { gndD[c] = h; gndC[3 * c] = px[p]; gndC[3 * c + 1] = px[p + 1]; gndC[3 * c + 2] = px[p + 2]; }
}
const hull = (c) => L.HU[c] * L.hstep;
const inHouse = (d) => { if (d[1] < .3) return false; const [x, z] = L.mapOf(d); return x > HOUSE.x0 && x < HOUSE.x1 && z > HOUSE.z0 && z < HOUSE.z1; };
const nearPortal = (d) => arc(d, L.portal.c, R) < PORTAL_KEEP;
const nearHatch = (d) => { if (d[1] < .3) return false; const [x, z] = L.mapOf(d); return Math.hypot(x - HATCH[0], z - HATCH[1]) < HATCH[2]; };
const meanColor = (cells, C) => { let r = 0, g = 0, b = 0, n = 0; for (const c of cells) { if (topR[c] < 0) continue; r += C[3 * c]; g += C[3 * c + 1]; b += C[3 * c + 2]; n++; } return n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [0, 0, 0]; };
const neigh = (c, rad, fn) => {                                    // every cell within rad metres of cell c
  const j = Math.floor(c / W), i = c - j * W, [cw, ch] = L.cellSize(j), dj = Math.ceil(rad / ch), di = Math.min(48, Math.ceil(rad / Math.max(cw, .02)));
  const d0 = L.dirOf(c);
  for (let b = Math.max(0, j - dj); b <= Math.min(H - 1, j + dj); b++) for (let a = i - di; a <= i + di; a++) {
    const cc = b * W + ((a % W) + W) % W; if (arc(d0, L.dirOf(cc), R) <= rad) fn(cc);
  }
};

/* ---- trees: peaks of the hull ---- */
let peaks = [];
for (let c = 0; c < L.n; c++) {
  const h = hull(c); if (h < TREE_MIN) continue;
  const j = Math.floor(c / W); if (j < 3 || j > H - 4) continue;
  const d = L.dirOf(c); if (inHouse(d) || nearPortal(d)) continue;
  let top = true; neigh(c, .8, (cc) => { if (hull(cc) > h || (hull(cc) === h && cc < c)) top = false; });
  if (top) peaks.push({ c, d, h });
}
peaks.sort((a, b) => b.h - a.h);
const trees = [];
for (const p of peaks) { if (trees.some((t) => arc(t.d, p.d, R) < TREE_SEP)) continue; trees.push(p); }
for (const t of trees) {
  const cells = []; neigh(t.c, .75, (cc) => { if (hull(cc) > 1.2) cells.push(cc); });
  t.color = meanColor(cells, topC); const [r, g, b] = t.color;
  t.kind = (r > 1.22 * b && r > .95 * g && r > 85) ? 'tree_yellow_old' : 'tree_dark';
  t.radius = Math.sqrt(cells.reduce((s, cc) => { const [cw, ch] = L.cellSize(Math.floor(cc / W)); return s + cw * ch; }, 0) / Math.PI);
}

/* ---- low things: rocks, boulders, bushes ---- */
const seen = new Uint8Array(L.n), lows = [];
const lowOK = (c) => { const h = hull(c); if (h < LOW_MIN || h >= LOW_MAX) return false; const d = L.dirOf(c); return !(inHouse(d) || nearPortal(d) || nearHatch(d)); };
const trunkMask = new Uint8Array(L.n); for (const t of trees) neigh(t.c, TRUNK_KEEP, (cc) => { trunkMask[cc] = 1; });
for (let c0 = 0; c0 < L.n; c0++) {
  if (seen[c0] || trunkMask[c0] || !lowOK(c0)) continue;
  const j0 = Math.floor(c0 / W); if (j0 < 3 || j0 > H - 4) continue;
  const st = [c0], cells = []; seen[c0] = 1;
  while (st.length) {
    const c = st.pop(); cells.push(c); const j = Math.floor(c / W), i = c - j * W;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const jj = j + b; if (jj < 0 || jj >= H) continue; const cc = jj * W + ((i + a) % W + W) % W; if (!seen[cc] && !trunkMask[cc] && lowOK(cc)) { seen[cc] = 1; st.push(cc); } }
  }
  let area = 0, mh = 0, sx = 0, sy = 0, sz = 0;
  for (const c of cells) { const [cw, ch] = L.cellSize(Math.floor(c / W)), a = cw * ch, d = L.dirOf(c); area += a; mh = Math.max(mh, hull(c)); sx += d[0] * a; sy += d[1] * a; sz += d[2] * a; }
  if (area < .1) continue;
  const d = norm([sx, sy, sz]), color = meanColor(cells, topC), [r, g, b] = color, mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
  const radius = Math.sqrt(area / Math.PI), lake = L.lakeAt(d);
  let kind;
  if (g > r * 1.06 && g > b * 1.06 && sat > .22) kind = 'bush';
  else if (r > 1.22 * b && r > .95 * g && sat > .3) kind = mh > 1.2 ? 'bush_orange_old' : 'plant_warm';
  else kind = (mh >= .85 || radius >= .75) ? 'boulder' : 'rock';
  if ((kind === 'rock' || kind === 'boulder') && Math.abs(lake) < .55) kind = kind === 'boulder' ? 'pond_boulder' : 'pond_stone';
  if (lake > .55) kind = 'in_water';
  lows.push({ d, kind, height: mh, radius, area, color });
}

/* ---- write ---- */
const CAMP = L.at(.7, -.2), r3 = (v) => v.map((x) => +x.toFixed(4));
const obj = (o, k) => ({ id: `obj_${String(k + 1).padStart(3, '0')}`, kind: o.kind, dir: r3(o.d), map: r3(L.mapOf(o.d)), ground_r: +L.ground(o.d).toFixed(3), height: +(o.h ?? o.height).toFixed(2), radius: +o.radius.toFixed(2), color: o.color, dist_to_camp_m: +arc(o.d, CAMP, R).toFixed(2) });
const all = [...trees, ...lows].sort((a, b) => arc(a.d, CAMP, R) - arc(b.d, CAMP, R)).map(obj);
const forest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/models/forest.json'), 'utf8')).spots;
const layout = {
  frame: 'World frame of assets/js/world.js: planet centre at the origin, metres, +Y = the campfire pole ("up" at the camp), the title camera looks from +Z. A position on the ground is dir * ground(dir). "map" = [x, z] on the lawn\'s flat map (world.js at(x, z): metres east, metres toward the title camera), meaningful on the camp side only.',
  planet: { R, pole_ground: +L.ground([0, 1, 0]).toFixed(3), mesh_transform: 'identity (the old GLB is already in world metres)' },
  anchors: { FIRE: [0, 9.713, 0], CAMP: r3(CAMP), SEAT: r3(L.at(1.06, .14)), DOOR_leaf: [3.086, 9.076, -2.349], CABIN_body_map: [2.6, -3.0], PORTAL: [9.444, 1.336, 2.702], title_camera: 'REST.pos = (0, FIRE.y + 2.2, 15.4), fov 22.5, aimed between the fire and the seat' },
  lakes: L.info.lakes.map((l) => ({ c: l.c, level: l.level, e1: l.e1, rim_min: Math.min(...l.rim), rim_max: Math.max(...l.rim), map: r3(L.mapOf(l.c)) })),
  cabin: { map_footprint: HOUSE, note: 'see assets-src/cabin_placement.json (written by scripts/extract_cabin.py)' },
  counts: all.reduce((m, o) => (m[o.kind] = (m[o.kind] || 0) + 1, m), {}),
  objects: all,
  planted_firs: { yard: YARD.map(([x, z, k, yaw]) => ({ map: [x, z], dir: r3(L.at(x, z)), scale: k, yaw })), forest: forest.map((s) => ({ dir: r3(s.slice(0, 3)), scale: s[3], sink: s[4], yaw: s[5] })) },
};
fs.writeFileSync(path.join(ROOT, 'assets-src/scene_layout.json'), JSON.stringify(layout, null, 1));

/* ---- picture: the camp side seen from above (x east, z toward the camera = down) ---- */
const S = 900, M = 11, img = Buffer.alloc(S * S * 3);
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  const mx = (x / S * 2 - 1) * M, mz = (y / S * 2 - 1) * M, d = L.at(mx, mz), c = L.cell(d), o = (y * S + x) * 3;
  if (Math.hypot(mx, mz) > R * 1.45) { img[o] = img[o + 1] = img[o + 2] = 18; continue; }
  const lk = L.lakeAt(d); let col = [gndC[3 * c], gndC[3 * c + 1], gndC[3 * c + 2]];
  if (lk > 0) col = [40, 150, 200];
  const hh = hull(c); if (hh > .35) col = col.map((v) => Math.round(v * .55));
  img[o] = col[0]; img[o + 1] = col[1]; img[o + 2] = col[2];
}
const P = (m) => [((m[0] / M) + 1) / 2 * S, ((m[1] / M) + 1) / 2 * S], KC = { tree_dark: '#27e0a0', tree_yellow_old: '#ffa500', boulder: '#c9a0ff', rock: '#b0b0ff', pond_stone: '#80d0ff', pond_boulder: '#80d0ff', bush: '#7dff5a', bush_orange_old: '#ff7a00', plant_warm: '#ffd27a', in_water: '#ffffff' };
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" font-family="monospace" font-size="9">`;
for (const o of all) { if (o.dir[1] < .25) continue; const [x, y] = P(o.map), rr = Math.max(3, o.radius / M / 2 * S); svg += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${rr.toFixed(0)}" fill="none" stroke="${KC[o.kind] || '#fff'}" stroke-width="1.6"/><text x="${(x + rr + 1).toFixed(0)}" y="${(y + 3).toFixed(0)}" fill="${KC[o.kind] || '#fff'}">${o.id.slice(4)} ${o.height}</text>`; }
for (const [i, y_] of YARD.entries()) { const [x, y] = P([y_[0], y_[1]]); svg += `<rect x="${x - 4}" y="${y - 4}" width="8" height="8" fill="none" stroke="#ff4dd2" stroke-width="1.5"/><text x="${x + 6}" y="${y - 5}" fill="#ff4dd2">Y${i}</text>`; }
for (const s of layout.planted_firs.forest) { if (s.dir[1] < .25) continue; const [x, y] = P(L.mapOf(s.dir)); svg += `<path d="M${x - 4} ${y + 4}L${x} ${y - 5}L${x + 4} ${y + 4}Z" fill="none" stroke="#ffffff" stroke-width="1.2"/>`; }
const [fx, fy] = P([0, 0]), [sx_, sy_] = P([1.06, .14]), h0 = P([HOUSE.x0, HOUSE.z0]), h1 = P([HOUSE.x1, HOUSE.z1]);
svg += `<circle cx="${fx}" cy="${fy}" r="5" fill="#ff5a1f"/><text x="${fx + 7}" y="${fy + 3}" fill="#ff5a1f" font-size="11">FIRE</text><circle cx="${sx_}" cy="${sy_}" r="4" fill="#fff"/><rect x="${h0[0]}" y="${h0[1]}" width="${h1[0] - h0[0]}" height="${h1[1] - h0[1]}" fill="none" stroke="#ffe066" stroke-width="2"/><text x="${h0[0] + 4}" y="${h0[1] + 12}" fill="#ffe066" font-size="11">CABIN</text><text x="${S / 2 - 60}" y="${S - 8}" fill="#fff" font-size="12">title camera is below (+z) ↑ looks up</text><text x="6" y="14" fill="#fff" font-size="12">circles = found on the old mesh (id height m) · pink squares = YARD firs · white triangles = forest firs · ${M} m to each edge</text></svg>`;
fs.mkdirSync(path.join(ROOT, 'assets-src/audit'), { recursive: true });
await sharp(img, { raw: { width: S, height: S, channels: 3 } }).composite([{ input: Buffer.from(svg) }]).png().toFile(path.join(ROOT, 'assets-src/audit/layout_top.png'));
/* keep the terrain's own colours for the terrain builder (512x256, the land grid) */
await sharp(Buffer.from(gndC), { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(ROOT, 'assets-src/work/old_ground_colour.png'));
console.log('objects', all.length, JSON.stringify(layout.counts), '| yard', YARD.length, 'forest', forest.length);
console.log('nearest to camp:'); for (const o of all.slice(0, 26)) console.log(' ', o.id, o.kind.padEnd(16), 'map', o.map.map((v) => v.toFixed(1)).join(','), 'h', o.height, 'r', o.radius, 'rgb', o.color.join(','), 'camp', o.dist_to_camp_m);

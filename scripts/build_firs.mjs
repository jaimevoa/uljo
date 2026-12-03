#!/usr/bin/env node
/* Real firs (pass 6): three fir trees built from photographed fir twigs and bark, for every tree on the planet.
     node scripts/build_firs.mjs        -> public/models/trees/firs.glb
   Why built here and not downloaded whole: the free scanned firs (Poly Haven fir_tree_01, fir_sapling, pine_tree_01, CC0)
   are 0.4 to 17 million triangles each, with every needle modelled. Their photographed twig sprays and bark (packed by
   scripts/pack_detail.py into public/textures/detail/fir_twigs.jpg / fir_twigs_a.png / fir_bark.jpg) are put here on a
   light fir: a tapering trunk, whorls of branches, each branch carrying real twig sprays on cut-out cards; a dark core
   inside the crown so the gaps read as depth, not sky. Three LODs each (cards thinned and enlarged further away).
   Nodes: fir_<A|B|C>_LOD<k>_bark (trunk, branch stems, core: material fir_bark) and fir_<A|B|C>_LOD<k>_twig (cards:
   material fir_twig). Metres, base of the trunk at the origin, +Y up. Textures are not in the file: kit.js sets them.
   Vertex colours: how much sky and light reach that spot (dark inside and low in the crown).
   Scene extras: { variants: {A: {h, r}, ...}, camp: [{id, dir, axis, h, r, variant}] } — the camp's ten firs, measured on
   the old painted ones (public/models/trees/old_firs_camp.glb): where they stood, which way they grew, how tall and wide. */
import fs from 'node:fs';
import path from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { reorder, quantize } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { ROOT } from './lib/land.mjs';

const CELLS = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/fir_twig_cells.json'), 'utf8'));      // [u0 v0 u1 v1 w/h stem]
/*  h height, r crown radius at its foot, y0 where the crown starts (share of h), gap between whorls (m), n branches a whorl,
    card length (m), shape (crown profile exponent), tr trunk radius, pitch: branch angle at the bottom and the top (deg) */
const VARIANTS = {
  A: { h: 6.0, r: 1.55, y0: .08, gap: .26, n: 7, card: .72, shape: 1.0, tr: .17, pitch: [-16, 20], seed: 11 },      // tall, slender
  B: { h: 4.6, r: 1.75, y0: .05, gap: .24, n: 8, card: .7, shape: .85, tr: .16, pitch: [-18, 16], seed: 23 },       // broad
  C: { h: 3.2, r: 1.05, y0: .06, gap: .2, n: 6, card: .52, shape: 1.1, tr: .09, pitch: [-12, 24], seed: 37 },       // young
};
const LODS = [{ keep: .78, grow: 1.1, seg: 10, stems: true }, { keep: .42, grow: 1.38, seg: 7, stems: false }, { keep: .18, grow: 1.95, seg: 5, stems: false }];      // (fewer, larger cards: less overdraw)

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const rot = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a), d = dot(k, v); return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, d * (1 - c))); };      // Rodrigues
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function buildFir(P) {
  let s = P.seed * 7919; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const crownY0 = P.h * P.y0, rc = (y) => { const t = Math.min(1, Math.max(0, (y - crownY0) / (P.h - crownY0))); return P.r * Math.pow(1 - t, P.shape) * (1 + .06 * Math.sin(y * 5.1)); };
  const light = (p) => { const y = p[1], f = Math.min(1, Math.hypot(p[0], p[2]) / Math.max(.2, rc(y) || .2)); return (.3 + .7 * Math.pow(f, .85)) * (.78 + .22 * Math.min(1, y / P.h)); };
  const cards = [], stems = [];
  /* whorls of branches, each carrying sprays */
  let y = crownY0, w = 0;
  while (y < P.h - .3) {
    const t = (y - crownY0) / (P.h - crownY0), n = Math.max(3, Math.round(P.n * (1 - .35 * t))), a0 = rnd() * 6.283 + w * 2.39996;
    for (let b = 0; b < n; b++) {
      const az = a0 + b / n * 6.283 + (rnd() - .5) * .5, L = Math.max(.12, rc(y) * (.82 + .3 * rnd())), pitch = (P.pitch[0] + (P.pitch[1] - P.pitch[0]) * t + (rnd() - .5) * 10) * Math.PI / 180;
      const hor = [Math.cos(az), 0, Math.sin(az)], dir = norm([hor[0] * Math.cos(pitch), Math.sin(pitch), hor[2] * Math.cos(pitch)]), side = norm(cross([0, 1, 0], hor));
      const at = (u) => add(add([0, y, 0], mul(dir, u * L)), [0, -u * u * L * .1, 0]);      // the branch sags toward its tip
      stems.push({ a: at(0), b: at(.5), c: at(1), r0: Math.max(.012, .034 * L), r1: .005 });
      const scale = .72 + .28 * Math.min(1, L / P.r), cl = P.card * scale, step = cl * .3;
      for (let u = .16 * L + rnd() * step; u < L; u += step * (.8 + .4 * rnd())) {
        const p = at(u / L), d = norm(sub(at(Math.min(1, u / L + .05)), at(Math.max(0, u / L - .05))));
        for (const sd of [-1, 1]) {
          const ang = (35 + 25 * rnd()) * Math.PI / 180 * sd, cd = norm(add(rot(d, [0, 1, 0], ang), [0, -.12 - .1 * rnd(), 0]));
          cards.push({ p, d: cd, roll: (rnd() - .5) * 1.3, l: cl * (.75 + .35 * rnd()), cell: Math.floor(rnd() * 4), hash: rnd() });
        }
      }
      cards.push({ p: at(.92), d: norm(add(dir, [0, -.05, 0])), roll: (rnd() - .5) * .8, l: cl * (.85 + .3 * rnd()), cell: Math.floor(rnd() * 4), hash: rnd() });      // the tip
      cards.push({ p: at(.12), d: norm(add(hor, [0, .55, 0])), roll: (rnd() - .5) * 2, l: cl * .7, cell: Math.floor(rnd() * 4), hash: rnd() * .6 });      // filling near the trunk
    }
    /* the crown's skin: sprays hanging out and down all round, like shingles, so the silhouette is full */
    const m = Math.round(6 + 10 * rc(y) / P.r);
    for (let k = 0; k < m; k++) {
      const az = rnd() * 6.283, rr = rc(y) * (.55 + .4 * rnd()), p = [Math.cos(az) * rr, y - .05 * rnd(), Math.sin(az) * rr];
      const d = norm([Math.cos(az + (rnd() - .5) * .8), -.25 - .25 * rnd(), Math.sin(az + (rnd() - .5) * .8)]);
      cards.push({ p, d, roll: (rnd() - .5) * 1.6, l: P.card * (.6 + .3 * Math.min(1, rc(y) / P.r)) * (.8 + .3 * rnd()), cell: Math.floor(rnd() * 4), hash: rnd() });
    }
    y += P.gap * (.62 + .38 * (1 - t)) * (.85 + .3 * rnd()); w++;
  }
  for (let k = 0; k < 3; k++) cards.push({ p: [0, P.h - .45, 0], d: norm([(rnd() - .5) * .25, 1, (rnd() - .5) * .25]), roll: k * 1.05, l: P.card * .9, cell: Math.floor(rnd() * 4), hash: k * .1 });      // the leader
  return { cards, stems, rc, light, crownY0 };
}

function lodGeometry(P, F, L) {
  const bark = { pos: [], nrm: [], uv: [], col: [], idx: [] }, twig = { pos: [], nrm: [], uv: [], col: [], idx: [] };
  const vert = (g, p, n, uv, c) => { g.pos.push(...p); g.nrm.push(...n); g.uv.push(...uv); g.col.push(c[0], c[1], c[2]); return g.pos.length / 3 - 1; };
  /* a tube along a list of points (rings of `seg` sides), uv: around x2 / along per 1.1 m */
  const tube = (pts, radii, seg, col, vTile = 1.1) => {
    let along = 0; const base = bark.pos.length / 3;
    pts.forEach((p, i) => {
      if (i) along += Math.hypot(...sub(p, pts[i - 1]));
      const d = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)])), e1 = norm(cross(Math.abs(d[1]) < .9 ? [0, 1, 0] : [1, 0, 0], d)), e2 = cross(d, e1);
      for (let k = 0; k <= seg; k++) { const a = k / seg * 6.283, n = add(mul(e1, Math.cos(a)), mul(e2, Math.sin(a))); vert(bark, add(p, mul(n, radii[i])), n, [k / seg * 2, along / vTile], col(p, i)); }
    });
    for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < seg; k++) { const a = base + i * (seg + 1) + k, b = a + seg + 1; bark.idx.push(a, b, a + 1, a + 1, b, b + 1); }
  };
  /* the trunk, flared at the foot, 0.3 m into the ground */
  const tp = [], tr = []; for (let yy = -.3; yy <= P.h * .985; yy += P.h / 16) { tp.push([0, yy, 0]); tr.push(P.tr * Math.pow(Math.max(0, 1 - yy / P.h), .9) + .008 + P.tr * .45 * Math.exp(-Math.max(0, yy) / .22)); }
  tube(tp, tr, L.seg, (p) => { const k = .55 + .45 * Math.min(1, Math.max(0, p[1]) / 1.2); return [k, k, k]; });
  /* the dark core inside the crown: shaded needles and branches */
  const cp = [], cr = []; for (let yy = F.crownY0 + .15; yy <= P.h * .9; yy += (P.h - F.crownY0) / 9) { cp.push([0, yy, 0]); cr.push(Math.max(.05, F.rc(yy) * .38)); }
  tube(cp, cr, Math.max(5, L.seg - 2), () => [.22, .36, .2], .7);
  if (L.stems) for (const st of F.stems) tube([st.a, st.b, st.c], [st.r0, (st.r0 + st.r1) / 2, st.r1], 3, (p) => { const k = F.light(p) * .8; return [k, k, k]; }, .5);
  /* the twig cards */
  for (const c of F.cards) {
    if (c.hash >= L.keep) continue;
    const [u0, v0, u1, v1, asp, stem] = CELLS[c.cell], l = c.l * L.grow, wd = l * asp;
    const up0 = Math.abs(c.d[1]) > .8 ? [1, 0, 0] : [0, 1, 0];
    let nc = norm(cross(cross(c.d, up0), c.d)); if (nc[1] < 0 && Math.abs(c.d[1]) <= .8) nc = mul(nc, -1);
    nc = rot(nc, c.d, c.roll); const across = norm(cross(nc, c.d));
    const corner = (fu, fv) => add(add(c.p, mul(across, (fu - stem) * wd)), mul(c.d, fv * l));
    const ids = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([fu, fv]) => {
      const p = corner(fu, fv), out = norm([p[0], .35 * Math.hypot(p[0], p[2]) + .05, p[2]]), n = norm(add(mul(nc[1] >= 0 ? nc : mul(nc, -1), .38), mul(out, .62)));
      const k = F.light(p) * (fv ? 1.08 : .9); return vert(twig, p, n, [u0 + fu * (u1 - u0), v1 - fv * (v1 - v0)], [k * .96, k, k * .92]);
    });
    twig.idx.push(ids[0], ids[1], ids[2], ids[1], ids[3], ids[2]);
  }
  return { bark, twig };
}

/* the camp's ten firs, measured on the old painted ones */
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const old = await io.read(path.join(ROOT, 'public/models/trees/old_firs_camp.glb')), info = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/models/trees/old_firs.json'), 'utf8'));
const camp = [];
for (const node of old.getRoot().listNodes()) {
  const t = info.camp.find((c) => c.id === node.getName()); if (!t || !node.getMesh()) continue;
  const dir = norm(t.dir), base = mul(dir, t.ground_radius), P = node.getMesh().listPrimitives()[0].getAttribute('POSITION'), e = [], pts = [];
  for (let i = 0; i < P.getCount(); i++) { P.getElement(i, e); pts.push([...e]); }
  let top = 0; for (const p of pts) top = Math.max(top, dot(sub(p, base), dir));
  const hi = pts.filter((p) => dot(sub(p, base), dir) > top * .9); let apex = [0, 0, 0]; for (const p of hi) apex = add(apex, p); apex = mul(apex, 1 / hi.length);
  const axis = norm(sub(apex, base)), h = Math.hypot(...sub(apex, base));
  const rs = pts.map((p) => { const q = sub(p, base); return Math.hypot(...sub(q, mul(axis, dot(q, axis)))); }).sort((a, b) => a - b), r = rs[Math.floor(rs.length * .95)];
  const ratio = r / h, variant = h < 3.3 ? 'C' : ratio > .5 ? 'B' : 'A';
  camp.push({ id: t.id, dir: dir.map((v) => +v.toFixed(5)), axis: axis.map((v) => +v.toFixed(5)), h: +h.toFixed(3), r: +r.toFixed(3), variant, trunk: t.trunk_radius_m });
}

const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('firs');
const matB = doc.createMaterial('fir_bark').setRoughnessFactor(.95).setMetallicFactor(0), matT = doc.createMaterial('fir_twig').setRoughnessFactor(.9).setMetallicFactor(0).setAlphaMode('MASK').setAlphaCutoff(.4).setDoubleSided(true);
const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
const variants = {}; let total = [0, 0, 0];
for (const [name, P] of Object.entries(VARIANTS)) {
  const F = buildFir(P); variants[name] = { h: P.h, r: P.r };
  LODS.forEach((L, k) => {
    const g = lodGeometry(P, F, L);
    for (const [part, G, mat] of [['bark', g.bark, matB], ['twig', g.twig, matT]]) {
      const prim = doc.createPrimitive().setMaterial(mat).setAttribute('POSITION', acc('VEC3', new Float32Array(G.pos))).setAttribute('NORMAL', acc('VEC3', new Float32Array(G.nrm)))
        .setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(G.uv))).setAttribute('COLOR_0', acc('VEC3', new Float32Array(G.col))).setIndices(acc('SCALAR', new Uint32Array(G.idx)));
      scene.addChild(doc.createNode(`fir_${name}_LOD${k}_${part}`).setMesh(doc.createMesh(`fir_${name}_LOD${k}_${part}`).addPrimitive(prim)));
      total[k] += G.idx.length / 3;
      console.log(`fir_${name} LOD${k} ${part}: ${G.idx.length / 3} triangles${part === 'twig' ? ` (${G.idx.length / 6} cards)` : ''}`);
    }
  });
}
scene.setExtras({ variants, camp, note: 'scripts/build_firs.mjs' });
doc.createExtension(KHRMeshQuantization).setRequired(true);
await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize({ pattern: /^(NORMAL|TEXCOORD_0|COLOR_0)$/, quantizeNormal: 10, quantizeTexcoord: 14, quantizeColor: 8 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
const out = path.join(ROOT, 'public/models/trees/firs.glb');
await io.write(out, doc);
console.log('camp', JSON.stringify(camp.map((c) => [c.id, c.variant, c.h, c.r])));
console.log('wrote', path.relative(ROOT, out), (fs.statSync(out).size / 1024).toFixed(0), 'KB; triangles per LOD (all three firs):', total);

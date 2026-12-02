#!/usr/bin/env node
/* The lab's iPhone: a downloaded Blender export -> the small GLB the home page draws (assets/js/phone3d.js).

     node scripts/optimize_phone.mjs <in.glb> [out.glb]        (out: public/models/phone/iphone-17-pro.glb)

   Source: "Iphone 17 pro" by Ibrahim.Bhl, CC BY 4.0
           https://sketchfab.com/3d-models/iphone-17-pro-4aeeeb41f9d14f96bb3f2589edc3edac   (credited in credits.txt)

   What it does
     1 every texture of the export is a 1024 px image of one flat colour (Blender's procedural materials baked out): each becomes the
       material's own factor (base colour sRGB -> linear, roughness from G, metalness from B). The "occlusion" maps are the empty R
       channel of those images (they would black out all reflections) and the normal maps are flat: both dropped. KHR_materials_specular
       dropped (its maps were ~0, which takes every reflection off the glass). No texture is left, so no UVs either.
     2 a few materials made to read as the real phone: the display and the rim round it are black glass (the page lays the live app over
       the display), the lens covers are dark clear glass.
     3 placed in the page's terms: millimetre-ish units of the export (1 unit = 0.93 mm), Y up, the screen facing +Z, the middle of the
       display opening at the origin and the front of the black rim at z = 0. Display opening: x ±35.732, y ±77.283, corner ~8.6.
     4 flattened, joined per material, welded, lightly simplified, normals quantised (10 bits), meshopt-compressed; positions stay float
       so phone3d.js can stretch the phone's middle to the app's height without dequantising.                                         */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMaterialsSpecular } from '@gltf-transform/extensions';
import { dedup, prune, flatten, join, weld, simplify, reorder, quantize, clearNodeTransform, getBounds } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const IN = process.argv[2], OUT = process.argv[3] || 'public/models/phone/iphone-17-pro.glb';
if (!IN) { console.error('usage: node scripts/optimize_phone.mjs <in.glb> [out.glb]'); process.exit(1); }
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(IN);
const root = doc.getRoot();
const kb = (n) => (n / 1024).toFixed(0) + ' KB';
console.log('in ', IN, kb(fs.statSync(IN).size), root.listMeshes().length, 'meshes', root.listTextures().length, 'textures');

/* 1 — flat images into factors */
const stats = new Map();
async function stat(tex) {
  if (stats.has(tex)) return stats.get(tex);
  const { data, info } = await sharp(Buffer.from(tex.getImage())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height, s = [0, 0, 0, 0], q = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) { const v = data[i * 4 + c]; s[c] += v; q[c] += v * v; }
  const mean = s.map((v) => v / n), sd = q.map((v, c) => Math.sqrt(Math.max(0, v / n - mean[c] * mean[c])));
  const r = { mean, sd }; stats.set(tex, r); return r;
}
const lin = (v) => { v /= 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); };
for (const m of root.listMaterials()) {
  const bc = m.getBaseColorTexture();
  if (bc) {
    const { mean, sd } = await stat(bc);
    if (Math.max(sd[0], sd[1], sd[2], sd[3]) > 6) console.log('  (not flat, dropped all the same:', m.getName(), 'base colour)');
    const f = m.getBaseColorFactor();
    m.setBaseColorFactor([f[0] * lin(mean[0]), f[1] * lin(mean[1]), f[2] * lin(mean[2]), f[3] * mean[3] / 255]);
    m.setBaseColorTexture(null);
  }
  const mr = m.getMetallicRoughnessTexture();
  if (mr) {
    const { mean } = await stat(mr);
    m.setRoughnessFactor(m.getRoughnessFactor() * mean[1] / 255); m.setMetallicFactor(m.getMetallicFactor() * mean[2] / 255);
    m.setMetallicRoughnessTexture(null);
  }
  m.setOcclusionTexture(null); m.setNormalTexture(null); m.setEmissiveTexture(null); m.setEmissiveFactor([0, 0, 0]);
  const sp = m.getExtension('KHR_materials_specular'); if (sp) m.setExtension('KHR_materials_specular', null);
}
for (const e of root.listExtensionsUsed()) if (e instanceof KHRMaterialsSpecular) e.dispose();

/* 2 — read as the real phone */
const MAT = {
  Screen_BG:              { base: [.003, .003, .004, 1], metal: 0, rough: .2 },     // under the live app
  Screen_Rim:             { base: [.004, .004, .005, 1], metal: 0, rough: .12 },    // the black border and the island
  Camera_Pixel_Glass_002: { base: [.01, .012, .02, .38], metal: 0, rough: .04 },
  Flash_Glass_002:        { base: [.75, .72, .62, 1], metal: 0, rough: .45 },
};
for (const m of root.listMaterials()) {
  const o = MAT[m.getName()]; if (!o) continue;
  m.setBaseColorFactor(o.base); m.setMetallicFactor(o.metal); m.setRoughnessFactor(o.rough);
}
for (const m of root.listMaterials()) m.setDoubleSided(true);

/* 3 — in the page's terms. The export's body parts are at node scale 0.1 inside a 0.2518 node, under a net -90° turn about X:
   world = 0.025180 * (x, z, -(y - 1.703)) in their own units. Wanted: (x, z, -y) - centre of the display opening. */
const k = 1 / (0.2518 * 0.1);
const C = [0, (77.34 - 77.225) / 2, 3.316 + 1.703];          // middle of the opening (y) and the rim's front (z), in the wanted frame
const scene = root.listScenes()[0];
const top = doc.createNode('phone').setScale([k, k, k]);
const place = doc.createNode('place').setTranslation([-C[0], -C[1], -C[2]]).addChild(top);
for (const n of scene.listChildren()) { scene.removeChild(n); top.addChild(n); }
scene.addChild(place);
await doc.transform(flatten());
for (const n of scene.listChildren()) clearNodeTransform(n);
for (const n of root.listNodes()) if (!n.getMesh() && n.listChildren().length === 0) n.dispose();

/* no textures: no UVs */
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives())
  for (const s of p.listSemantics()) if (/^TEXCOORD_/.test(s)) p.setAttribute(s, null);
for (const t of root.listTextures()) t.dispose();

/* 4 — geometry */
await doc.transform(
  dedup(), prune(),
  join({ keepNamed: false }),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0, error: 0.00012 }),
  prune()
);
let verts = 0, tris = 0;
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) { verts += p.getAttribute('POSITION').getCount(); tris += (p.getIndices() ? p.getIndices().getCount() : verts) / 3; }
for (const n of root.listNodes()) if (n.getMesh()) n.setName(n.getMesh().listPrimitives()[0].getMaterial().getName());
console.log('    ', root.listMeshes().length, 'meshes', verts, 'vertices', Math.round(tris), 'triangles', 'bounds', JSON.stringify(getBounds(scene)));
await doc.transform(
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ pattern: /^NORMAL$/, quantizeNormal: 10 })
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
await io.write(OUT, doc);
console.log('out', OUT, kb(fs.statSync(OUT).size));
for (const m of root.listMaterials()) console.log('    ', m.getName().padEnd(24), JSON.stringify(m.getBaseColorFactor().map((v) => +v.toFixed(3))), 'metal', +m.getMetallicFactor().toFixed(2), 'rough', +m.getRoughnessFactor().toFixed(2), m.getAlphaMode());

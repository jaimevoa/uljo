#!/usr/bin/env node
/* The lab's tablet: a downloaded Sketchfab export -> the small GLB the home page draws for Easy-Checkout and Manic GT (phone3d.js).

     node scripts/optimize_tablet.mjs <scene.gltf> [out.glb]        (out: public/models/tablet/ipad-pro.glb)

   Source: "Ipad Pro 12.9 (2020)" by Konstantin Koretskyi, CC BY 4.0
           https://sketchfab.com/3d-models/ipad-pro-129-2020-f0f7674522124f3bbc2d0f898963457e   (credited in credits.txt)

   What it does
     1 placed in the page's terms, landscape: centimetres, the long side along X, the screen facing +Z, the middle of the glass at the
       origin and its front at z = 0 (the export is tilted ~16° and sits off-centre; everything is expressed in the body's own axes)
     2 materials: the body, its buttons and its connector one clean silver aluminium (factors, no textures); the glass black (the
       page lays the live app over it, phone3d.js keeps a black border round the app as the real thing has); the logo a dark mirror;
       the lenses, flash and sensor keep the export's atlas, made 1024 px WebP (it was 4096 px PNG); its flat normal and emissive maps,
       and the blending it did not need, dropped
     3 joined per material, welded, lightly simplified, normals quantised, meshopt-compressed; positions stay float (phone3d.js
       widens the tablet's middle to the app's shape)                                                                         */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, flatten, join, weld, simplify, reorder, quantize, clearNodeTransform, getBounds, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const IN = process.argv[2], OUT = process.argv[3] || 'public/models/tablet/ipad-pro.glb';
if (!IN) { console.error('usage: node scripts/optimize_tablet.mjs <scene.gltf> [out.glb]'); process.exit(1); }
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(IN);
const root = doc.getRoot(), scene = root.listScenes()[0];
const kb = (n) => (n / 1024).toFixed(0) + ' KB';
const inSize = fs.readdirSync(path.dirname(IN), { recursive: true }).map((f) => path.join(path.dirname(IN), f)).filter((f) => fs.statSync(f).isFile() && !/license/i.test(f)).reduce((a, f) => a + fs.statSync(f).size, 0);
console.log('in ', IN, kb(inSize), '(with its bin and textures)', root.listMeshes().length, 'meshes', root.listTextures().length, 'textures');

/* 1 — the body's own axes: its mesh is x ±0.1075 (short side), y ±0.003 (thickness, the glass on +y), z ±0.1403 (long side), at
   node scale 100. Canonical = P · S(100) · (body's world matrix)⁻¹, P: X <- -z, Y <- -x, Z <- y (a turn, not a mirror) */
const body = root.listNodes().find((n) => n.getName() === 'main.body');
const inv = (m) => {                                        // 4x4 inverse, column-major
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
  return [(a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d, (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d, (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d, (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d, (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d];
};
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const S100 = [100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 1];
const P = [0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1];  // columns: x -> -Y, y -> Z, z -> -X (the camera at the top corner)
const Zf = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -0.3, 1]; // the glass's front (y = +0.003 x 100) to z = 0
const fix = mul(Zf, mul(P, mul(S100, inv(body.getWorldMatrix()))));
const place = doc.createNode('place').setMatrix(fix);
for (const n of scene.listChildren()) { scene.removeChild(n); place.addChild(n); }
scene.addChild(place);
await doc.transform(flatten());
for (const n of scene.listChildren()) clearNodeTransform(n);
for (const n of root.listNodes()) if (!n.getMesh() && n.listChildren().length === 0) n.dispose();

/* 2 — materials */
const atlas = root.listMaterials().find((m) => m.getName() === 'mainbody');
const alu = doc.createMaterial('aluminium').setBaseColorFactor([.62, .635, .65, 1]).setMetallicFactor(1).setRoughnessFactor(.34).setDoubleSided(true);
const ALU = /^(main\.body|Cube\.00[1235])_/;                 // the body, the top button and the two volume keys, the connector
for (const n of root.listNodes()) {
  const m = n.getMesh(); if (!m) continue;
  if (ALU.test(n.getName())) for (const p of m.listPrimitives()) p.setMaterial(alu);
}
atlas.setAlphaMode('OPAQUE').setNormalTexture(null).setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]).setDoubleSided(true);
const glass = root.listMaterials().find((m) => m.getName() === 'screen');
glass.setBaseColorTexture(null).setBaseColorFactor([.004, .004, .005, 1]).setMetallicFactor(0).setRoughnessFactor(.12).setDoubleSided(true);
const logo = root.listMaterials().find((m) => m.getName() === 'logo');
logo.setBaseColorTexture(null).setMetallicRoughnessTexture(null).setBaseColorFactor([.03, .03, .032, 1]).setMetallicFactor(1).setRoughnessFactor(.18);
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {      // UVs only where a texture is
  const mt = p.getMaterial(); if (mt.getBaseColorTexture() || mt.getMetallicRoughnessTexture()) continue;
  for (const s of p.listSemantics()) if (/^TEXCOORD_/.test(s)) p.setAttribute(s, null);
}
await doc.transform(prune());

/* 3 — geometry and the atlas */
await doc.transform(
  dedup(),
  join({ keepNamed: false }),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0, error: 0.00015 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 88 }),
  prune()
);
let verts = 0;
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) verts += p.getAttribute('POSITION').getCount();
for (const n of root.listNodes()) if (n.getMesh()) n.setName(n.getMesh().listPrimitives()[0].getMaterial().getName());
console.log('    ', root.listMeshes().length, 'meshes', verts, 'vertices', 'bounds', JSON.stringify(getBounds(scene), (k, v) => typeof v === 'number' ? +v.toFixed(3) : v));
await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }), quantize({ pattern: /^(NORMAL|TEXCOORD_\d)$/, quantizeNormal: 10, quantizeTexcoord: 12 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
await io.write(OUT, doc);
console.log('out', OUT, kb(fs.statSync(OUT).size));

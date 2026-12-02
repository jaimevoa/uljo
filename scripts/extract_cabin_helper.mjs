#!/usr/bin/env node
/* Helper of scripts/extract_cabin.py (Python has no Draco decoder at hand, Node has).

   node scripts/extract_cabin_helper.mjs decode <planet.glb> <out dir>
       the one mesh of the file as raw little-endian arrays + its textures as they are stored:
       pos.f32 (xyz) · nrm.f32 (xyz) · uv.f32 (uv) · idx.u32 · base.<ext> · normal.<ext> · meta.json
   node scripts/extract_cabin_helper.mjs stats <file.glb>
       triangles / vertices / materials / textures of any GLB (Draco, meshopt, KTX2), as JSON on stdout
   node scripts/extract_cabin_helper.mjs dump <file.glb> <out dir>
       every primitive of a finished GLB as raw arrays (p<i>_pos.f32, p<i>_uv.f32, p<i>_idx.u32, de-quantised) + its textures as
       stored (KTX2 / PNG / WebP); the list as JSON on stdout. Used to draw the final file again for the check picture.      */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';

const [cmd, file, outDir] = process.argv.slice(2);
if (!cmd || !file) { console.error('usage: extract_cabin_helper.mjs decode <in.glb> <out dir> | stats <file.glb> | dump <file.glb> <out dir>'); process.exit(2); }
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(file), root = doc.getRoot();
const EXT = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/ktx2': 'ktx2' };

if (cmd === 'decode') {
  fs.mkdirSync(outDir, { recursive: true });
  const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
  if (prims.length !== 1) throw new Error(`expected one primitive, found ${prims.length}`);
  const p = prims[0], n = p.getAttribute('POSITION').getCount();
  const f32 = (sem, size) => { const a = p.getAttribute(sem), out = new Float32Array(n * size), el = []; for (let i = 0; i < n; i++) { a.getElement(i, el); out.set(el, i * size); } return out; };
  const put = (name, arr) => fs.writeFileSync(path.join(outDir, name), Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
  put('pos.f32', f32('POSITION', 3)); put('nrm.f32', f32('NORMAL', 3)); put('uv.f32', f32('TEXCOORD_0', 2));
  put('idx.u32', Uint32Array.from(p.getIndices().getArray()));
  const mat = p.getMaterial(), meta = { vertices: n, triangles: p.getIndices().getCount() / 3, material: mat.getName(), textures: {} };
  for (const [slot, tex] of [['base', mat.getBaseColorTexture()], ['normal', mat.getNormalTexture()]]) {
    if (!tex) continue;
    const name = `${slot}.${EXT[tex.getMimeType()] || 'bin'}`;
    fs.writeFileSync(path.join(outDir, name), tex.getImage());
    meta.textures[slot] = { file: name, size: tex.getSize() };
  }
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta));
  console.log(JSON.stringify(meta));
} else if (cmd === 'stats') {
  const out = { bytes: fs.statSync(file).size, extensions: root.listExtensionsUsed().map((e) => e.extensionName), nodes: [], materials: [], textures: [] };
  for (const node of root.listNodes()) {
    const mesh = node.getMesh(); if (!mesh) continue;
    out.nodes.push({ name: node.getName(), translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale(),
      primitives: mesh.listPrimitives().map((p) => ({ material: p.getMaterial()?.getName(), triangles: p.getIndices().getCount() / 3, vertices: p.getAttribute('POSITION').getCount(),
        min: p.getAttribute('POSITION').getMin([]), max: p.getAttribute('POSITION').getMax([]) })) });
  }
  for (const m of root.listMaterials()) out.materials.push({ name: m.getName(), metallic: m.getMetallicFactor(), roughness: m.getRoughnessFactor(), doubleSided: m.getDoubleSided(),
    emissiveFactor: m.getEmissiveFactor(), normalScale: m.getNormalScale(), base: m.getBaseColorTexture()?.getName(), normal: m.getNormalTexture()?.getName(), emissive: m.getEmissiveTexture()?.getName() });
  for (const t of root.listTextures()) { const im = t.getImage(), d = new DataView(im.buffer, im.byteOffset, im.byteLength);
    out.textures.push({ name: t.getName(), mime: t.getMimeType(), bytes: im.byteLength, size: t.getMimeType() === 'image/ktx2' ? [d.getUint32(20, true), d.getUint32(24, true)] : t.getSize() }); }
  console.log(JSON.stringify(out, null, 1));
} else if (cmd === 'dump') {
  fs.mkdirSync(outDir, { recursive: true });
  const put = (name, arr) => fs.writeFileSync(path.join(outDir, name), Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
  const out = { primitives: [], textures: {} };
  const texFile = (tex) => {
    if (!tex) return undefined;
    const name = tex.getName() || `tex${Object.keys(out.textures).length}`;
    if (!out.textures[name]) { const f = `${name}.${EXT[tex.getMimeType()] || 'bin'}`; fs.writeFileSync(path.join(outDir, f), tex.getImage()); out.textures[name] = { file: f }; }
    return name;
  };
  let i = 0;
  for (const node of root.listNodes()) {
    const mesh = node.getMesh(); if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const pa = p.getAttribute('POSITION'), ua = p.getAttribute('TEXCOORD_0'), n = pa.getCount(), P = new Float32Array(n * 3), U = new Float32Array(n * 2), el = [];
      for (let k = 0; k < n; k++) {
        pa.getElement(k, el); const [x, y, z] = el;
        P[k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]; P[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; P[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        ua.getElement(k, el); U[k * 2] = el[0]; U[k * 2 + 1] = el[1];
      }
      put(`p${i}_pos.f32`, P); put(`p${i}_uv.f32`, U); put(`p${i}_idx.u32`, Uint32Array.from(p.getIndices().getArray()));
      const mat = p.getMaterial();
      out.primitives.push({ pos: `p${i}_pos.f32`, uv: `p${i}_uv.f32`, idx: `p${i}_idx.u32`, material: mat.getName(), triangles: p.getIndices().getCount() / 3,
        base: texFile(mat.getBaseColorTexture()), emissive: texFile(mat.getEmissiveTexture()), normal: texFile(mat.getNormalTexture()) });
      i++;
    }
  }
  console.log(JSON.stringify(out));
} else { console.error('unknown command ' + cmd); process.exit(2); }

#!/usr/bin/env node
/* Helper of scripts/extract_old_firs.py (Python has no Draco / meshopt / KTX2 reader and no WebGL at hand; Node has).

   node scripts/extract_old_firs_helper.mjs decode <planet.glb> <out dir>
       the one mesh of the file as raw little-endian arrays + its textures as they are stored:
       pos.f32 (xyz) · nrm.f32 (xyz) · uv.f32 (uv) · idx.u32 · base.<ext> · normal.<ext> · meta.json
   node scripts/extract_old_firs_helper.mjs stats <file.glb>
       nodes / triangles / materials / textures of any GLB (Draco, meshopt, KTX2), as JSON on stdout
   node scripts/extract_old_firs_helper.mjs dump <file.glb> <out dir>
       every primitive of a finished GLB as raw arrays in world space (p<i>_pos.f32, p<i>_uv.f32, p<i>_idx.u32, de-quantised) + its
       textures as stored; the list as JSON on stdout (used to check the finished files against the source)
   node scripts/extract_old_firs_helper.mjs reorigin <in.glb> <out.glb> <dx> <dy> <dz>
       adds (dx, dy, dz) to every POSITION of the file and writes it again (meshopt, textures untouched). process_asset.mjs puts y = 0
       at the lowest vertex and centres x / z on the base; the variants want their origin at the trunk base instead.
   node scripts/extract_old_firs_helper.mjs simplify <dir> <triangles> <error>
       pos.f32 / nrm.f32 / uv.f32 / idx.u32 in <dir> -> idx_simplified.u32 (meshoptimizer simplifyWithAttributes, open borders locked)
   node scripts/extract_old_firs_helper.mjs render <job.json>
       pictures from a fixed camera with three.js in headless Chromium (software GL), the same lights for every model:
       job = { out: [png, ...] (one per view), width, height, views: [{ eye, target, up, fov, bg, models: [{ file, look: 'texture'|'grey'|'tint'|'solid'|'flat', tint }] }] }
*/
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, file, outArg, ...rest] = process.argv.slice(2);
if (!cmd || !file) { console.error('usage: extract_old_firs_helper.mjs decode <in.glb> <dir> | stats <glb> | dump <glb> <dir> | reorigin <in> <out> dx dy dz | render <job.json>'); process.exit(2); }
/* the page that draws: the model(s) as they are in the file (world coordinates), a sky light, a sun with a shadow, no tone mapping */
const STAGE = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/assets/vendor/three.module.min.js"}}</script></head>
<body style="margin:0;background:#000"><script type="module">
import * as THREE from 'three';
import { makeLoader } from '/assets/js/scene/loaders.js';
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const cache = new Map();
async function get(url) {
  if (!cache.has(url)) { const g = await makeLoader(renderer).loadAsync(url); cache.set(url, g.scene); }
  return cache.get(url);
}
window.stage = { ready: true, async render(o) {
  const scene = new THREE.Scene(); scene.background = new THREE.Color(o.bg ?? 0x9fb2c8);
  scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x5a5048, 1.25));
  const sun = new THREE.DirectionalLight(0xfff4e6, 2.2); sun.position.set(-6, 22, 12); sun.target.position.set(0, 9, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 50 });
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = .02; scene.add(sun, sun.target);
  for (const m of o.models) {
    const src = await get(m.url), obj = src.clone(true);
    obj.traverse((x) => {
      if (!x.isMesh) return;
      x.castShadow = x.receiveShadow = true;
      if (m.look === 'grey') x.material = new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 1, metalness: 0, side: THREE.DoubleSide });
      else if (m.look === 'tint') { const mt = x.material.clone(); mt.color = new THREE.Color(...(m.tint || [1, .55, .55])); x.material = mt; }
      else if (m.look === 'solid') x.material = new THREE.MeshStandardMaterial({ color: new THREE.Color(...(m.tint || [1, 0, 0])), roughness: .9, metalness: 0, side: THREE.DoubleSide });
      else if (m.look === 'flat') { x.material = new THREE.MeshBasicMaterial({ color: new THREE.Color(...(m.tint || [1, 0, 0])), side: THREE.DoubleSide }); x.castShadow = false; }
    });
    scene.add(obj);
  }
  const cam = new THREE.PerspectiveCamera(o.fov, o.width / o.height, .05, 200); cam.position.set(...o.eye); if (o.up) cam.up.set(...o.up); cam.lookAt(new THREE.Vector3(...o.target));
  renderer.setSize(o.width, o.height, false); renderer.render(scene, cam);
  return renderer.domElement.toDataURL('image/png');
} };
</script></body></html>`;
const EXT = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/ktx2': 'ktx2' };
async function getIO() {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  return new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
}
const put = (dir, name, arr) => fs.writeFileSync(path.join(dir, name), Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));

if (cmd === 'decode') {
  const io = await getIO(), root = (await io.read(file)).getRoot(), outDir = outArg;
  fs.mkdirSync(outDir, { recursive: true });
  const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
  if (prims.length !== 1) throw new Error(`expected one primitive, found ${prims.length}`);
  const p = prims[0], n = p.getAttribute('POSITION').getCount();
  const f32 = (sem, size) => { const a = p.getAttribute(sem), out = new Float32Array(n * size), el = []; for (let i = 0; i < n; i++) { a.getElement(i, el); out.set(el, i * size); } return out; };
  put(outDir, 'pos.f32', f32('POSITION', 3)); put(outDir, 'nrm.f32', f32('NORMAL', 3)); put(outDir, 'uv.f32', f32('TEXCOORD_0', 2));
  put(outDir, 'idx.u32', Uint32Array.from(p.getIndices().getArray()));
  const mat = p.getMaterial(), meta = { vertices: n, triangles: p.getIndices().getCount() / 3, material: mat.getName(), doubleSided: mat.getDoubleSided(),
    roughness: mat.getRoughnessFactor(), metallic: mat.getMetallicFactor(), normalScale: mat.getNormalScale(), textures: {} };
  for (const [slot, tex] of [['base', mat.getBaseColorTexture()], ['normal', mat.getNormalTexture()]]) {
    if (!tex) continue;
    const name = `${slot}.${EXT[tex.getMimeType()] || 'bin'}`;
    fs.writeFileSync(path.join(outDir, name), tex.getImage());
    meta.textures[slot] = { file: name, size: tex.getSize() };
  }
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta));
  console.log(JSON.stringify(meta));
} else if (cmd === 'stats') {
  const io = await getIO(), root = (await io.read(file)).getRoot();
  const out = { bytes: fs.statSync(file).size, extensions: root.listExtensionsUsed().map((e) => e.extensionName), nodes: [], materials: [], textures: [] };
  for (const node of root.listNodes()) {
    const mesh = node.getMesh(); if (!mesh) continue;
    out.nodes.push({ name: node.getName(), mesh: mesh.getName(), translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale(),
      primitives: mesh.listPrimitives().map((p) => ({ material: p.getMaterial()?.getName(), triangles: p.getIndices().getCount() / 3, vertices: p.getAttribute('POSITION').getCount(),
        min: p.getAttribute('POSITION').getMin([]), max: p.getAttribute('POSITION').getMax([]) })) });
  }
  for (const m of root.listMaterials()) out.materials.push({ name: m.getName(), metallic: m.getMetallicFactor(), roughness: m.getRoughnessFactor(), doubleSided: m.getDoubleSided(),
    normalScale: m.getNormalScale(), base: m.getBaseColorTexture()?.getName(), normal: m.getNormalTexture()?.getName() });
  for (const t of root.listTextures()) { const im = t.getImage(), d = new DataView(im.buffer, im.byteOffset, im.byteLength);
    const ktx = t.getMimeType() === 'image/ktx2';
    // KTX2: supercompression 1 = BasisLZ (ETC1S), otherwise UASTC (+ zstd = 2)
    out.textures.push({ name: t.getName(), mime: t.getMimeType(), bytes: im.byteLength, size: ktx ? [d.getUint32(20, true), d.getUint32(24, true)] : t.getSize(),
      codec: ktx ? (d.getUint32(44, true) === 1 ? 'etc1s' : 'uastc') : t.getMimeType() }); }
  console.log(JSON.stringify(out, null, 1));
} else if (cmd === 'dump') {
  const io = await getIO(), root = (await io.read(file)).getRoot(), outDir = outArg;
  fs.mkdirSync(outDir, { recursive: true });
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
      put(outDir, `p${i}_pos.f32`, P); put(outDir, `p${i}_uv.f32`, U); put(outDir, `p${i}_idx.u32`, Uint32Array.from(p.getIndices().getArray()));
      const mat = p.getMaterial();
      out.primitives.push({ node: node.getName(), pos: `p${i}_pos.f32`, uv: `p${i}_uv.f32`, idx: `p${i}_idx.u32`, material: mat.getName(), triangles: p.getIndices().getCount() / 3,
        base: texFile(mat.getBaseColorTexture()), normal: texFile(mat.getNormalTexture()) });
      i++;
    }
  }
  console.log(JSON.stringify(out));
} else if (cmd === 'reorigin') {
  const io = await getIO(), doc = await io.read(file), root = doc.getRoot(), off = rest.slice(0, 3).map(Number);
  if (off.length !== 3 || off.some((v) => !Number.isFinite(v))) throw new Error('reorigin needs dx dy dz');
  const done = new Set();
  for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
    const a = p.getAttribute('POSITION');
    if (done.has(a)) continue; done.add(a);
    if (a.getNormalized() || !(a.getArray() instanceof Float32Array)) throw new Error('reorigin: quantised positions are not handled');
    const arr = a.getArray();
    for (let i = 0; i < arr.length; i += 3) { arr[i] += off[0]; arr[i + 1] += off[1]; arr[i + 2] += off[2]; }
    a.setArray(arr);
  }
  fs.writeFileSync(outArg, await io.writeBinary(doc));
  console.log(JSON.stringify({ moved: done.size, by: off }));
} else if (cmd === 'simplify') {
  await MeshoptSimplifier.ready;
  const rd = (n, C) => { const b = fs.readFileSync(path.join(file, n)); return new C(b.buffer, b.byteOffset, b.byteLength / C.BYTES_PER_ELEMENT); };
  const P = rd('pos.f32', Float32Array), N = rd('nrm.f32', Float32Array), U = rd('uv.f32', Float32Array), I = rd('idx.u32', Uint32Array), n = P.length / 3;
  const A = new Float32Array(n * 5); for (let i = 0; i < n; i++) { A.set(N.subarray(i * 3, i * 3 + 3), i * 5); A.set(U.subarray(i * 2, i * 2 + 2), i * 5 + 3); }
  const [out, err] = MeshoptSimplifier.simplifyWithAttributes(I, P, 3, A, 5, [.5, .5, .5, 1, 1], null, Number(outArg) * 3, Number(rest[0]), ['LockBorder']);
  fs.writeFileSync(path.join(file, 'idx_simplified.u32'), Buffer.from(out.buffer, out.byteOffset, out.byteLength));
  console.log(JSON.stringify({ triangles: out.length / 3, error: err }));
} else if (cmd === 'render') {
  const job = JSON.parse(fs.readFileSync(file, 'utf8'));
  const require = createRequire(import.meta.url), { chromium } = require('playwright');
  const ORIGIN = 'http://127.0.0.1:4322', FS = '/__oldfirs_fs__';
  const MIME = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', wasm: 'application/wasm', glb: 'model/gltf-binary', ktx2: 'image/ktx2', png: 'image/png', webp: 'image/webp' };
  const answer = (r, f) => { if (fs.existsSync(f) && fs.statSync(f).isFile()) r.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f).slice(1)] || 'application/octet-stream' }); else r.fulfill({ status: 404, body: '' }); };
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
    await context.route(ORIGIN + '/**', (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === '/__oldfirs__/stage.html') return r.fulfill({ body: STAGE, contentType: 'text/html' });
      if (u.pathname.startsWith(FS + '/')) return answer(r, decodeURIComponent(u.pathname.slice(FS.length)));
      answer(r, path.join(ROOT, decodeURIComponent(u.pathname)));
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message || e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(ORIGIN + '/__oldfirs__/stage.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.stage && window.stage.ready, null, { timeout: 120000 });
    const url = (f) => ORIGIN + FS + path.resolve(f).split(path.sep).map(encodeURIComponent).join('/');
    for (const [k, v] of job.views.entries()) {
      const opts = { ...v, width: job.width, height: job.height, models: v.models.map((m) => ({ ...m, url: url(m.file) })) };
      const dataUrl = await page.evaluate((o) => window.stage.render(o), opts);
      if (!dataUrl) throw new Error('render failed: ' + errors.join(' | '));
      fs.writeFileSync(job.out[k], Buffer.from(dataUrl.split(',')[1], 'base64'));
    }
    if (errors.length) console.error(errors.join('\n'));
    console.log(JSON.stringify({ written: job.out }));
  } finally { await browser.close(); }
} else { console.error('unknown command ' + cmd); process.exit(2); }


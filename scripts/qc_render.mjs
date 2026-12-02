#!/usr/bin/env node
/* QC renders: lets an art director LOOK at a 3D asset.

   One asset   node scripts/qc_render.mjs --asset <file.glb> [--out <png>] [--beside <file.glb>|human|none] [--label "text"]
                                           [--size 512] [--lod N] [--lods] [--night] [--json]
   Everything  node scripts/qc_render.mjs --all [--raw] [--only id,id] [--category trees] [--no-night] [--sheet-size 256]

   A row is: 4 turntable views (yaw 0/90/180/270, 15° up, framed to the bounding sphere, always the same neutral light, no tone
   mapping) · the asset beside a reference model and a 1.75 m grey capsule, at true scale · the asset under the site's night light.
   Above the frames: the label and what was measured (triangles, bounding box in metres, textures, file size).
   --all reads assets-src/manifest.json and writes assets-src/qc/contact_sheet.png (+ pages, + one PNG per asset, + a JSON of the numbers).

   The pictures are made by scripts/qc/qc.html in headless Chromium with software GL; this file drives it and lays the frames out with sharp.
   As a library:  import { renderAsset, openSession } from './qc_render.mjs'                                                        */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://127.0.0.1:4322';            // never listened on: Playwright answers these requests from disk
const FS = '/__qcfs__';                            // ORIGIN + FS + <absolute path>: a model anywhere on this machine
const STAGE = ORIGIN + '/scripts/qc/qc.html';
export const DEFAULT_BESIDE = path.join(ROOT, 'public/models/hero/cabin.glb');
const MIME = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', wasm: 'application/wasm',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', ktx2: 'image/ktx2' };
const MODEL_FILES = new Set(['glb', 'gltf', 'bin', 'png', 'jpg', 'jpeg', 'webp', 'ktx2']);
const GL_ARGS = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

const ext = (f) => path.extname(f).slice(1).toLowerCase();
const withDefaults = (d, opts) => { const o = { ...d }; for (const k in opts) if (opts[k] !== undefined) o[k] = opts[k]; return o; };   // an option left undefined keeps its default
const short = (f) => { const r = rel(f), parts = r.split(path.sep); return r.length > 72 && parts.length > 3 ? '…/' + parts.slice(-3).join('/') : r; };
const rel = (f) => { const r = path.relative(ROOT, f); return r && !r.startsWith('..') ? r : f; };
const fsUrl = (f) => ORIGIN + FS + path.resolve(f).split(path.sep).map(encodeURIComponent).join('/');
function answer(route, file) {
  if (fs.existsSync(file) && fs.statSync(file).isFile()) route.fulfill({ body: fs.readFileSync(file), contentType: MIME[ext(file)] || 'application/octet-stream' });
  else route.fulfill({ status: 404, body: '' });
}

/* ---------- the browser ---------- */
/* One Chromium, one stage page; reuse it for many assets (pass it as opts.session) and close() it at the end. */
export async function openSession() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ args: GL_ARGS });
  const context = await browser.newContext({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
  const helper = path.join(ROOT, 'scripts/dev/serve-route.cjs');                       // the repo, as every other test here serves it
  if (fs.existsSync(helper)) await require(helper)(context, ROOT);
  else await context.route(ORIGIN + '/**', (r) => answer(r, path.join(ROOT, decodeURIComponent(new URL(r.request().url()).pathname))));
  await context.route(ORIGIN + FS + '/**', (r) => {                                    // registered last, so asked first
    const f = decodeURIComponent(new URL(r.request().url()).pathname.slice(FS.length));
    if (MODEL_FILES.has(ext(f))) answer(r, f); else r.fulfill({ status: 404, body: '' });
  });
  const session = { browser, context, page: null, log: [], close: () => browser.close().catch(() => {}) };
  await freshPage(session);
  return session;
}
async function freshPage(session) {
  if (session.page) await session.page.close().catch(() => {});
  const page = session.page = await session.context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') session.log.push(m.text()); });
  page.on('pageerror', (e) => session.log.push(String(e && e.message || e)));
  await page.goto(STAGE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.qc && window.qc.ready, null, { timeout: 60000 });
}

/* ---------- words and numbers ---------- */
const int = (n) => Math.round(n).toLocaleString('en-US');
const metres = (v) => (v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3));
const bytes = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + ' MB' : n >= 1e3 ? (n / 1e3).toFixed(0) + ' kB' : n + ' B');
const texName = (t) => `${t.slots.join('+')} ${t.width === t.height ? t.width + '²' : t.width + '×' + t.height}${t.mime ? ' ' + t.mime : ''}`;

/* What goes above the frames: a few short items; they are wrapped to the row's width later. */
export function statItems(stats, fileSize) {
  const [x, y, z] = stats.bbox, items = [];
  items.push(`${int(stats.triangles)} tris`, `${int(stats.vertices)} verts`);
  items.push(`bbox ${metres(x)} × ${metres(y)} × ${metres(z)} m (W×H×D)`);
  items.push(`file ${bytes(fileSize)}`);
  items.push(stats.textures.length ? 'tex: ' + stats.textures.map(texName).join(', ') : 'no textures');
  const xs = stats.extensions, geo = xs.includes('EXT_meshopt_compression') ? 'meshopt' : xs.includes('KHR_draco_mesh_compression') ? 'draco' : 'uncompressed';
  items.push(`geometry ${geo}${xs.includes('KHR_mesh_quantization') ? ', quantized' : ''}`);
  items.push(`${stats.meshes} mesh${stats.meshes === 1 ? '' : 'es'}, ${stats.materials} material${stats.materials === 1 ? '' : 's'}`);
  if (stats.lods) items.push(`LOD ${stats.lods.shown} shown of ${stats.lods.available.map((l) => `LOD${l} ${int(stats.lods.triangles[l])}`).join(' / ')} tris`);
  const flags = [];
  if (stats.skinned) flags.push(`skinned (${stats.bones} bones)`);
  if (stats.animations.length) flags.push(`${stats.animations.length} animation${stats.animations.length === 1 ? '' : 's'} (rest pose shown)`);
  if (stats.morphTargets) flags.push('morph targets');
  if (stats.instances) flags.push(`${stats.instances} GPU instances`);
  if (stats.doubleSided) flags.push('double-sided');
  if (stats.blend) flags.push('alpha blend');
  if (stats.mask) flags.push('alpha cutout');
  if (stats.unlit) flags.push('unlit');
  if (stats.metallic) flags.push('metallic > 0');
  if (stats.vertexColors) flags.push('vertex colours');
  if (stats.lightsInFile) flags.push(`${stats.lightsInFile} light(s) in file, ignored`);
  if (flags.length) items.push(flags.join(', '));
  return items;
}

/* The manifest's wishes for this asset, and where the file misses them (only a processed file is held to them). */
export function manifestNotes(entry, stats, { raw = false } = {}) {
  const target = [], warnings = [];
  if (!entry) return { target, warnings };
  if (entry.target_polycount) target.push(`≤ ${int(entry.target_polycount)} tris`);
  if (entry.real_height_m) target.push(`${entry.real_height_m} m tall`);
  if (entry.real_width_m) target.push(`${entry.real_width_m} m wide`);
  if (entry.texture_resolution) target.push(`tex ≤ ${entry.texture_resolution}`);
  if (entry.lods) target.push('LODs');
  if (raw || !stats) return { target, warnings };
  const [x, y, z] = stats.bbox, tris0 = stats.lods && stats.lods.triangles[0] !== undefined ? stats.lods.triangles[0] : stats.triangles;
  if (entry.target_polycount && tris0 > entry.target_polycount * 1.1) warnings.push(`over budget: ${int(tris0)} tris > ${int(entry.target_polycount)}`);
  if (entry.scale_axis === 'width' && entry.real_width_m) {
    const w = Math.max(x, z); if (Math.abs(w - entry.real_width_m) > 0.1 * entry.real_width_m) warnings.push(`width ${metres(w)} m, wanted ${entry.real_width_m} m`);
  } else if (entry.real_height_m && Math.abs(y - entry.real_height_m) > 0.1 * entry.real_height_m) warnings.push(`height ${metres(y)} m, wanted ${entry.real_height_m} m`);
  const big = Math.max(0, ...stats.textures.map((t) => Math.max(t.width, t.height)));
  if (entry.texture_resolution && big > entry.texture_resolution) warnings.push(`texture ${big} px > ${entry.texture_resolution}`);
  if (entry.lods && !stats.lods) warnings.push('no LOD nodes in the file');
  return { target, warnings };
}

/* ---------- laying out ---------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const SANS = "'DejaVu Sans','Liberation Sans','Inter',Arial,sans-serif", MONO = "'DejaVu Sans Mono','Liberation Mono',monospace";
const INK = '#1b1e24', GAP = 2;
function wrap(items, max, sep = '  ·  ') {
  const lines = []; let cur = '';
  for (const it of items) {
    if (!cur) cur = it; else if ((cur + sep + it).length <= max) cur += sep + it; else { lines.push(cur); cur = it; }
    while (cur.length > max) { let cut = cur.lastIndexOf(' ', max); if (cut < max * 0.5) cut = max; lines.push(cur.slice(0, cut)); cur = cur.slice(cut).trimStart(); }
  }
  if (cur) lines.push(cur);
  return lines;
}

/* One row: a header (title, path, stat lines, warnings) over the frames. frames: [{ png, caption }], drawn at size × size. */
export async function composeRow({ frames, size = 512, title = '', subtitle = '', items = [], target = [], warnings = [], error = '', minWidth = 0 }) {
  const n = Math.max(1, frames.length), W = Math.max(n * size + (n - 1) * GAP, minWidth);
  const tp = Math.max(17, Math.min(34, Math.round(size * 0.06))), sp = Math.max(13, Math.min(23, Math.round(size * 0.044))), pad = Math.round(tp * 0.6);
  const cols = Math.floor((W - 2 * pad) / (sp * 0.6021)), lh = Math.round(sp * 1.38);
  const body = [];
  for (const l of wrap(items, cols)) body.push([l, '#d3d8e2']);
  if (target.length) for (const l of wrap(['target: ' + target.join(', ')], cols)) body.push([l, '#8fb7ff']);
  if (warnings.length) for (const l of wrap(warnings.map((w) => '! ' + w), cols, '   ')) body.push([l, '#ffb347']);
  if (error) for (const l of wrap(['FAILED: ' + error], cols).slice(0, 4)) body.push([l, '#ff6b6b']);
  const top = pad + tp, H = Math.round(top + pad * 0.55 + body.length * lh + pad * 0.5), fh = frames.length ? size : 0;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${INK}"/>`;
  svg += `<text x="${pad}" y="${top - Math.round(tp * 0.12)}" font-family="${SANS}" font-size="${tp}" font-weight="700" fill="#ffffff">${esc(title)}`;
  if (subtitle) svg += `<tspan dx="${Math.round(tp * 0.7)}" font-weight="400" font-size="${Math.round(tp * 0.66)}" fill="#8d95a3">${esc(subtitle)}</tspan>`;
  svg += '</text>';
  body.forEach(([l, fill], i) => { svg += `<text x="${pad}" y="${Math.round(top + pad * 0.55 + (i + 0.78) * lh)}" font-family="${MONO}" font-size="${sp}" fill="${fill}">${esc(l)}</text>`; });
  svg += '</svg>';
  const layers = [{ input: Buffer.from(svg), left: 0, top: 0 }];
  const cp0 = Math.max(12, Math.round(size * 0.036)), cpad = Math.round(cp0 * 0.5);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]; let img = sharp(f.png);
    const meta = await img.metadata();
    if (meta.width !== size || meta.height !== size) img = img.resize(size, size, { kernel: 'lanczos3' });
    const left = i * (size + GAP);
    layers.push({ input: await img.png().toBuffer(), left, top: H });
    if (f.caption) {                                                                    // a long caption is set smaller rather than cut
      const cp = Math.max(8, Math.min(cp0, Math.floor((size - 4 * cpad) / (f.caption.length * 0.56))));
      const w = Math.min(size - 2 * cpad, Math.round(f.caption.length * cp * 0.56 + 2 * cpad)), h = Math.round(cp0 * 1.7);
      const tag = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${Math.round(h * 0.25)}" fill="#000000" fill-opacity="0.5"/>` +
        `<text x="${cpad}" y="${Math.round(h * 0.7)}" font-family="${SANS}" font-size="${cp}" fill="#ffffff">${esc(f.caption)}</text></svg>`;
      layers.push({ input: Buffer.from(tag), left: left + cpad, top: H + cpad });
    }
  }
  const png = await sharp({ create: { width: W, height: H + fh, channels: 3, background: INK } }).composite(layers).png().toBuffer();
  return { png, width: W, height: H + fh };
}

/* Rows under one another, under a banner. rows: [{ png, width, height }] */
export async function composeSheet(rows, banner = '') {
  const W = Math.max(...rows.map((r) => r.width)), bp = 18, bh = banner ? 40 : 0, sep = 8;
  const layers = []; let y = bh;
  if (banner) layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${bh}"><rect width="100%" height="100%" fill="#0f1115"/>` +
    `<text x="12" y="27" font-family="${SANS}" font-size="${bp}" fill="#c9cfda">${esc(banner)}</text></svg>`), left: 0, top: 0 });
  for (const r of rows) { layers.push({ input: r.png, left: 0, top: y }); y += r.height + sep; }
  return sharp({ create: { width: W, height: y - sep, channels: 3, background: '#0f1115' } }).composite(layers).png().toBuffer();
}

/* ---------- one asset ---------- */
const CAPTION = { yaw0: 'yaw 0° · front (+Z)', yaw90: 'yaw 90° · from +X', yaw180: 'yaw 180° · back (−Z)', yaw270: 'yaw 270° · from −X', night: 'night: moon + fire 3 m away' };

/* renderAsset({ asset, out?, beside?, label?, size = 512, lod = 0, lods = false, night = false, session?, ... })
     beside   a .glb to stand next to (default: public/models/hero/cabin.glb if it exists, else no scale frame),
              'human' for the scale frame with only the 1.75 m capsule, 'none'/null/false for no scale frame
     session  from openSession(), to render many assets in one browser; without it a browser is opened and closed here
     entry    the asset's manifest entry (targets and warnings in the header); raw: true = do not hold the file to it
   Resolves to { out, png, width, height, frames: [{ name, caption, png }], stats, fileSize, items, target, warnings, timings }.
   Rejects when the file cannot be loaded or drawn. */
export async function renderAsset(opts = {}) {
  const o = withDefaults({ size: 512, lod: 0, lods: false, night: false, ss: 2, timeout: 240000 }, opts);
  if (!o.asset) throw new Error('renderAsset: opts.asset (a .glb path) is required');
  const asset = path.resolve(o.asset);
  if (!fs.existsSync(asset)) throw new Error(`no such file: ${asset}`);
  let beside = o.beside === undefined ? (fs.existsSync(DEFAULT_BESIDE) ? DEFAULT_BESIDE : null) : o.beside, scale = false, besideFile = null;
  if (beside === 'human') scale = true;
  else if (beside && beside !== 'none') {
    besideFile = path.resolve(beside);
    if (!fs.existsSync(besideFile)) throw new Error(`--beside: no such file: ${besideFile}`);
    scale = true; if (besideFile === asset) besideFile = null;                         // the reference itself: only the human beside it
  }
  const own = !o.session, session = o.session || await openSession(), t0 = Date.now();
  try {
    const job = { url: fsUrl(asset), size: o.size, ss: o.ss, lod: Number(o.lod) || 0, lods: !!o.lods, night: !!o.night, scale, besideUrl: besideFile ? fsUrl(besideFile) : null };
    let timer, res;
    session.log.length = 0;
    try {
      res = await Promise.race([
        session.page.evaluate((j) => window.qc.render(j), job),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error(`timed out after ${o.timeout / 1000} s`)), o.timeout); }),
      ]);
    } catch (e) {
      const tidy = (t) => String(t).split('\n')[0].replace(/^page\.evaluate: /, '').replace(/^Error: /, '').replace(/blob:\S+/g, '(embedded)').replace(/https?:\/\/127\.0\.0\.1:4322(\/__qcfs__)?/g, '').trim();
      const said = session.log.slice(-2).map(tidy), first = tidy(e && e.message || e).replace(said.length ? /: error$/ : /$^/, '');
      const why = [...new Set([first, ...said])].join(' — ');
      if (!own) await freshPage(session).catch(() => {});                              // a stuck or crashed stage must not sink the next asset
      throw Object.assign(new Error(`${rel(asset)}: ${why}`), { why });
    } finally { clearTimeout(timer); }

    const stats = res.stats, fileSize = fs.statSync(asset).size, besideName = besideFile ? path.basename(besideFile, path.extname(besideFile)) : '';
    const frames = [];
    for (const f of res.frames) {
      let png = Buffer.from(f.dataUrl.slice(f.dataUrl.indexOf(',') + 1), 'base64');
      if (o.ss !== 1) png = await sharp(png).resize(o.size, o.size, { kernel: 'lanczos3' }).png().toBuffer();
      let caption = CAPTION[f.name] || f.name.replace(/^yaw(\d+)$/, 'yaw $1°');
      if (f.name === 'scale') caption = `scale · human 1.75 m${besideName ? ' · ' + besideName : ''} · grid ${f.grid || 1} m`;
      if (/^lod\d+$/.test(f.name)) caption = `LOD${f.name.slice(3)} · ${int(stats.lods.triangles[f.name.slice(3)])} tris`;
      frames.push({ name: f.name, caption, png });
    }
    const { target, warnings } = manifestNotes(o.entry, stats, { raw: !!o.raw });
    const head = { title: o.label || path.basename(asset, path.extname(asset)), subtitle: o.subtitle === undefined ? short(asset) : o.subtitle, items: statItems(stats, fileSize), target, warnings };
    const row = await composeRow({ frames, size: o.size, ...head });
    if (o.out) { fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true }); fs.writeFileSync(o.out, row.png); }
    return { out: o.out || null, ...row, frames, stats, fileSize, ...head, timings: { ...res.timings, wall: Date.now() - t0 } };
  } finally { if (own) await session.close(); }
}

/* ---------- the manifest ---------- */
function readManifest(file) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!m || !Array.isArray(m.assets)) throw new Error(`${rel(file)} has no "assets" array`);
  return m.assets.filter((a) => a && a.id);
}
const processedFile = (a, dir) => path.join(dir, a.category || '', a.id + '.glb');
const rawFile = (a, dir) => ['model.glb', 'preview.glb'].map((n) => path.join(dir, a.id, n)).find((f) => fs.existsSync(f)) || null;

/* renderAll({ raw, only, category, size, sheetSize, pageRows, night, lod, lods, beside, manifest, outDir, modelsDir, rawDir, log })
   -> { sheet, pages, json, rendered, failed, missing } */
export async function renderAll(opts = {}) {
  const o = withDefaults({ raw: false, size: 512, sheetSize: 256, pageRows: 5, night: true, lod: 0, log: console.log }, opts);
  const manifest = path.resolve(o.manifest || path.join(ROOT, 'assets-src/manifest.json'));
  if (!fs.existsSync(manifest)) throw Object.assign(new Error(`${rel(manifest)} does not exist yet, so --all has nothing to list. Write the manifest ({ "assets": [ { "id", "category" } ] }) first, or render one file with --asset <file.glb>.`), { expected: true });
  const outDir = path.resolve(o.outDir || path.join(ROOT, 'assets-src/qc')), modelsDir = path.resolve(o.modelsDir || path.join(ROOT, 'public/models')), rawDir = path.resolve(o.rawDir || path.join(ROOT, 'assets-src/raw'));
  let list = readManifest(manifest);
  if (o.only) { const ids = new Set(String(o.only).split(',').map((s) => s.trim()).filter(Boolean)); list = list.filter((a) => ids.has(a.id)); }
  if (o.category) list = list.filter((a) => a.category === o.category);
  const todo = [], missing = [];
  for (const a of list) { const f = o.raw ? rawFile(a, rawDir) : processedFile(a, modelsDir); if (f && fs.existsSync(f)) todo.push({ a, file: f }); else missing.push(a.id); }
  const what = o.raw ? `raw files (${rel(rawDir)}/<id>/model.glb or preview.glb)` : `processed files (${rel(modelsDir)}/<category>/<id>.glb)`;
  if (!todo.length) throw Object.assign(new Error(`none of the ${list.length} manifest assets has its ${what} yet: nothing to render.`), { expected: true });
  o.log(`qc: ${todo.length} of ${list.length} manifest assets have ${what}${missing.length ? `; not there yet: ${missing.join(', ')}` : ''}`);

  const name = o.raw ? 'contact_sheet_raw' : 'contact_sheet', perAsset = path.join(outDir, o.raw ? 'raw' : 'assets');
  fs.mkdirSync(perAsset, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (new RegExp(`^${name}_p\\d+\\.png$`).test(f)) fs.rmSync(path.join(outDir, f));      // last run's pages
  const session = await openSession(), done = [];
  try {
    for (const { a, file } of todo) {
      const base = { id: a.id, category: a.category || '', file: rel(file) }, title = a.id, subtitle = `${a.category || ''}${o.raw ? ' · raw' : ''} · ${short(file)}`;
      try {
        const r = await renderAsset({ asset: file, session, out: path.join(perAsset, a.id + '.png'), label: title, subtitle, entry: a, raw: o.raw,
          size: o.size, lod: o.lod, lods: o.lods, night: o.night, beside: o.beside, ss: o.ss, timeout: o.timeout });
        done.push({ ...base, r, title, subtitle });
        o.log(`  ok   ${a.id.padEnd(24)} ${int(r.stats.triangles).padStart(9)} tris  ${r.stats.bbox.map(metres).join(' × ')} m  ${(r.timings.wall / 1000).toFixed(1)} s${r.warnings.length ? '   ! ' + r.warnings.join('; ') : ''}`);
      } catch (e) {
        done.push({ ...base, error: String(e.why || e.message || e), title, subtitle });
        o.log(`  FAIL ${a.id.padEnd(24)} ${e.why || e.message || e}`);
      }
    }
  } finally { await session.close(); }

  const n = Math.max(1, ...done.map((d) => (d.r ? d.r.frames.length : 0))), minWidth = n * o.sheetSize + (n - 1) * GAP, rows = [];
  for (const d of done) {
    rows.push(d.r ? await composeRow({ frames: d.r.frames, size: o.sheetSize, title: d.title, subtitle: d.subtitle, items: d.r.items, target: d.r.target, warnings: d.r.warnings, minWidth })
      : await composeRow({ frames: [], size: o.sheetSize, title: d.title, subtitle: d.subtitle, error: d.error, minWidth }));
  }
  const failed = done.filter((d) => d.error).map((d) => d.id), stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const banner = (page) => `QC contact sheet${page} · ${o.raw ? 'raw' : 'processed'} · ${done.length - failed.length} rendered${failed.length ? `, ${failed.length} FAILED` : ''}${missing.length ? `, ${missing.length} not there yet` : ''} · neutral light, no tone mapping · ${stamp} UTC`;
  const sheet = path.join(outDir, name + '.png'), pages = [];
  fs.writeFileSync(sheet, await composeSheet(rows, banner('')));
  if (rows.length > o.pageRows) {                                                       // the same rows a few at a time: readable without zooming
    const count = Math.ceil(rows.length / o.pageRows);
    for (let p = 0; p < count; p++) {
      const f = path.join(outDir, `${name}_p${String(p + 1).padStart(2, '0')}.png`);
      fs.writeFileSync(f, await composeSheet(rows.slice(p * o.pageRows, (p + 1) * o.pageRows), banner(` ${p + 1}/${count}`))); pages.push(f);
    }
  }
  const json = path.join(outDir, name + '.json');
  fs.writeFileSync(json, JSON.stringify({ generated: new Date().toISOString(), mode: o.raw ? 'raw' : 'processed', missing,
    assets: done.map((d) => (d.r ? { id: d.id, category: d.category, file: d.file, png: rel(d.r.out), fileSize: d.r.fileSize, stats: d.r.stats, target: d.r.target, warnings: d.r.warnings }
      : { id: d.id, category: d.category, file: d.file, error: d.error })) }, null, 1) + '\n');
  return { sheet, pages, json, rendered: done.filter((d) => d.r).map((d) => d.id), failed, missing };
}

/* ---------- command line ---------- */
const USAGE = `QC renders of 3D assets (turntable · true scale · night), with their numbers printed on them.

  node scripts/qc_render.mjs --asset <file.glb> [options]      one asset -> one PNG row
  node scripts/qc_render.mjs --all [--raw] [options]           every manifest asset -> contact sheet + one PNG each

One asset
  --out <png>          where to write the row (default: ${path.join(os.tmpdir(), 'qc_render')}/<name>.png)
  --label "text"       title printed on the row (default: the file name)
  --beside <glb>       reference model for the true-scale frame (default: public/models/hero/cabin.glb if it exists;
                       without it there is no scale frame). "human": only the 1.75 m capsule. "none": no scale frame.
  --night              add the frame lit like the site's night scene
  --json               also print what was measured, as JSON
--all  (reads assets-src/manifest.json; renders public/models/<category>/<id>.glb where it exists)
  --raw                render assets-src/raw/<id>/model.glb (or preview.glb) instead; writes contact_sheet_raw.png and qc/raw/<id>.png
  --only a,b  --category c    a part of the manifest
  --no-night           leave the night frame out (it is on by default here)
  --sheet-size 256     frame size in the contact sheet;  --page-rows 5  rows per contact_sheet_pNN.png page
  --manifest, --out-dir, --models-dir, --raw-dir      other places than assets-src/manifest.json, assets-src/qc, public/models, assets-src/raw
Both
  --size 512           frame size in pixels
  --lod N              which of the nodes/meshes named LOD0, LOD1, LOD2 to show (default 0)
  --lods               add one frame per other LOD in the file
  --ss 2               supersampling: frames are drawn at size × ss and scaled down`;

function parseArgs(argv) {
  const flags = new Set(['all', 'raw', 'night', 'no-night', 'json', 'lods', 'help']), values = new Set(['asset', 'out', 'beside', 'label', 'size', 'lod', 'ss', 'only', 'category',
    'sheet-size', 'page-rows', 'manifest', 'out-dir', 'models-dir', 'raw-dir', 'timeout']), o = {};
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]; if (a === '-h') a = '--help';
    if (!a.startsWith('--')) { if (o.asset === undefined) { o.asset = a; continue; } throw new Error(`unexpected argument: ${a}`); }
    const eq = a.indexOf('='), k = a.slice(2, eq < 0 ? undefined : eq);
    if (flags.has(k)) { o[k] = true; continue; }
    if (!values.has(k)) throw new Error(`unknown option --${k}`);
    const v = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (v === undefined) throw new Error(`--${k} needs a value`);
    o[k] = v;
  }
  for (const k of ['size', 'lod', 'ss', 'sheet-size', 'page-rows', 'timeout']) if (o[k] !== undefined) { o[k] = Number(o[k]); if (!Number.isFinite(o[k]) || o[k] < 0) throw new Error(`--${k} must be a number`); }
  return o;
}

/* the manifest entry of a file given by path, if it is one of the manifest's (processed or raw) */
function entryFor(asset) {
  try {
    const list = readManifest(path.join(ROOT, 'assets-src/manifest.json')), a = path.resolve(asset);
    for (const e of list) {
      if (a === processedFile(e, path.join(ROOT, 'public/models'))) return { entry: e, raw: false };
      if (path.dirname(a) === path.join(ROOT, 'assets-src/raw', e.id)) return { entry: e, raw: true };
    }
  } catch (e) { /* no manifest: no targets */ }
  return {};
}

async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(`qc_render: ${e.message}\n\n${USAGE}`); return 2; }
  if (o.help || (!o.all && !o.asset)) { console.log(USAGE); return o.help ? 0 : 2; }
  const common = { size: o.size || 512, lod: o.lod || 0, lods: !!o.lods, ss: o.ss || 2, beside: o.beside };
  if (o.timeout) common.timeout = o.timeout * 1000;
  try {
    if (o.all) {
      const r = await renderAll({ ...common, raw: !!o.raw, only: o.only, category: o.category, night: !o['no-night'], sheetSize: o['sheet-size'] || 256, pageRows: o['page-rows'] || 5,
        manifest: o.manifest, outDir: o['out-dir'], modelsDir: o['models-dir'], rawDir: o['raw-dir'] });
      console.log(`qc: contact sheet ${rel(r.sheet)}${r.pages.length ? ` (+ ${r.pages.length} pages ${rel(r.pages[0])} …)` : ''}, numbers ${rel(r.json)}, ${r.rendered.length} rendered${r.failed.length ? `, FAILED: ${r.failed.join(', ')}` : ''}`);
      return r.failed.length ? 1 : 0;
    }
    const out = path.resolve(o.out || path.join(os.tmpdir(), 'qc_render', path.basename(o.asset, path.extname(o.asset)) + '.png'));
    const r = await renderAsset({ ...common, ...entryFor(o.asset), asset: o.asset, out, label: o.label, night: !!o.night && !o['no-night'] });
    console.log(`qc: ${out}  (${r.width}×${r.height}, ${r.frames.map((f) => f.name).join(' ')}, ${(r.timings.wall / 1000).toFixed(1)} s)`);
    console.log('    ' + r.items.join('  ·  '));
    if (r.target.length) console.log('    target: ' + r.target.join(', '));
    for (const w of r.warnings) console.log('    ! ' + w);
    if (o.json) console.log(JSON.stringify({ out, fileSize: r.fileSize, stats: r.stats, target: r.target, warnings: r.warnings, timings: r.timings }, null, 1));
    return 0;
  } catch (e) {
    console.error(`qc_render: ${process.env.QC_DEBUG ? e.stack || e : e.message || e}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main(process.argv.slice(2)).then((code) => process.exit(code));

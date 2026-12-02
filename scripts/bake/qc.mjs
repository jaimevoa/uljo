#!/usr/bin/env node
/* The QC pictures of the baked ground map (scripts/bake_ground.mjs runs this at its end; it also runs on its own):
     node scripts/bake/qc.mjs [--png]      (--png: use assets-src/work/ground_albedo.png instead of the KTX2)
   -> assets-src/qc/ground_bake.png        the camp, 16 m square round world.js CAMP, north up, east right:
                                           the map's own texels | the map on the new terrain from above | the old fused mesh from above
      assets-src/qc/ground_bake_view.png   the new terrain with the map from the title camera (1440 x 900)
   The renders are made by scripts/bake/view.html in headless Chromium with software GL. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { loadLand, ROOT } from '../lib/land.mjs';

const require = createRequire(import.meta.url);
const HALF = 8, PANEL = 900, CAMP = [.75, -.2];

export async function renderQC({ map = 'ktx2', log = console.log } = {}) {
  const OUT = { sheet: path.join(ROOT, 'assets-src/qc/ground_bake.png'), view: path.join(ROOT, 'assets-src/qc/ground_bake_view.png') };
  const PNG = path.join(ROOT, 'assets-src/work/ground_albedo.png');
  const mapUrl = map === 'png' ? '../../assets-src/work/ground_albedo.png' : '../../public/models/terrain/ground_albedo.ktx2';
  const L = loadLand();
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const shot = async (query, w, h) => {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await require(path.join(ROOT, 'scripts/dev/serve-route.cjs'))(context, ROOT);
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') log('page:', m.text()); });
    await page.goto(`http://127.0.0.1:4322/scripts/bake/view.html?map=${encodeURIComponent(mapUrl)}&w=${w}&h=${h}&${query}`);
    await page.waitForFunction(() => window.__done === true, null, { timeout: 900000, polling: 500 });
    const err = await page.evaluate(() => window.__error); if (err) throw new Error(err);
    const png = await page.screenshot({ type: 'png' }); await context.close(); return png;
  };
  try {
    const label = (text, w) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="38"><rect width="${w}" height="38" fill="#101218"/><text x="12" y="25" font-family="DejaVu Sans, sans-serif" font-size="17" fill="#e8e8e8">${text}</text></svg>`);
    /* the map's own texels round the camp, a quarter turn clockwise so that north is up and east is right */
    const { width: W, height: H } = await sharp(PNG).metadata();
    const d = L.at(CAMP[0], CAMP[1]), ci = Math.round((Math.atan2(d[2], d[1]) + Math.PI) / (2 * Math.PI) * W), cj = Math.round(Math.acos(d[0]) / Math.PI * H), r = Math.round(HALF / (Math.PI * L.R / H));
    const raw = await sharp(PNG).extract({ left: ci - r, top: cj - r, width: 2 * r, height: 2 * r }).png().toBuffer();
    const crop = await sharp(raw).rotate(90).resize(PANEL, PANEL, { kernel: 'lanczos3' }).png().toBuffer();
    const top = await shot(`mode=top&src=new&half=${HALF}`, PANEL, PANEL);
    const old = await shot(`mode=top&src=old&half=${HALF}`, PANEL, PANEL);
    const lab = [`The map: texels ${ci - r}..${ci + r} x ${cj - r}..${cj + r} (camp at u .5, v .5)`, `The map on the new terrain, from above (unlit, ${map.toUpperCase()})`, 'The old fused mesh, from above (unlit)'];
    await sharp({ create: { width: PANEL * 3 + 20, height: PANEL + 38, channels: 3, background: '#101218' } })
      .composite([crop, top, old].flatMap((img, n) => [{ input: img, left: n * (PANEL + 10), top: 38 }, { input: label(lab[n], PANEL), left: n * (PANEL + 10), top: 0 }]))
      .png().toFile(OUT.sheet);
    log('wrote', path.relative(ROOT, OUT.sheet), `(${2 * HALF} m square round at(${CAMP}), north up, east right)`);
    fs.writeFileSync(OUT.view, await shot('mode=title', 1440, 900));
    log('wrote', path.relative(ROOT, OUT.view));
  } finally { await browser.close(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await renderQC({ map: process.argv.includes('--png') ? 'png' : 'ktx2' });

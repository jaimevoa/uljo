#!/usr/bin/env node
// Shoot the case-study screens straight from the live prototypes in assets/proto/.
//
//   node scripts/dev/shoot_cases.mjs              # every project
//   node scripts/dev/shoot_cases.mjs recyco gt    # only some (recyco, track-on, easy-checkout, manic-gt)
//
// Each app is opened in Playwright at deviceScaleFactor 2, driven to its key screens with its own
// functions/buttons, and saved as webp (< 400 KB) to assets/img/case/<project>/<shot>.webp.
// Re-runnable: it overwrites the same files. No web server needed: the repo is served to the browser
// through a Playwright route (scripts/dev/serve-route.cjs). If a CDN the apps use (cdnjs, jsdelivr)
// is unreachable, the same library version is fetched once from the npm registry (`npm pack`) into
// the OS temp dir and served instead. Stock avatars (i.pravatar.cc) fall back to local ones.
//
// Needs: playwright (any install: it is looked up in node_modules, then NODE_PATH),
//        sharp (repo devDependency) or, failing that, python3 + Pillow.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'assets/img/case');
const ORIGIN = 'http://127.0.0.1:4322/';
const MAX_BYTES = 400 * 1024;
const require = createRequire(import.meta.url);

function need(name) {
  const tries = [ROOT, ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean), '/opt/node-tools/node_modules'];
  for (const t of tries) { try { return require(require.resolve(name, { paths: [t] })); } catch (e) { /* next */ } }
  return null;
}
const pw = need('playwright');
if (!pw) { console.error('playwright not found: npm i -D playwright (or set NODE_PATH)'); process.exit(1); }
const sharp = need('sharp');
const serveRoute = require('./serve-route.cjs');

/* ---------- CDN fallback: same versions, from the npm registry ---------- */
const VENDOR = path.join(os.tmpdir(), 'uljo-shoot-vendor');
const CDN = [
  [/leaflet\/1\.9\.4\/leaflet\.min\.js/, 'leaflet@1.9.4', 'dist/leaflet.js'],
  [/jsqr\/1\.4\.0\/jsQR\.js/, 'jsqr@1.4.0', 'dist/jsQR.js'],
  [/three\.js\/r128\/three\.min\.js/, 'three@0.128.0', 'build/three.min.js'],
  [/three@0\.128\.0\/examples\/js\/loaders\/GLTFLoader\.js/, 'three@0.128.0', 'examples/js/loaders/GLTFLoader.js'],
];
function vendorFile(spec, file) {
  const dir = path.join(VENDOR, spec.replace('@', '-'));
  const f = path.join(dir, 'package', file);
  if (fs.existsSync(f)) return f;
  fs.mkdirSync(dir, { recursive: true });
  const tgz = execFileSync('npm', ['pack', spec, '--silent', '--pack-destination', dir], { encoding: 'utf8' }).trim().split('\n').pop();
  execFileSync('tar', ['-xzf', path.join(dir, tgz), '-C', dir]);
  return f;
}
async function route(ctx) {
  await serveRoute(ctx, ROOT);
  for (const host of ['https://cdnjs.cloudflare.com/**', 'https://cdn.jsdelivr.net/**']) {
    await ctx.route(host, async r => {
      try { const res = await r.fetch({ timeout: 8000 }); if (res.ok()) return r.fulfill({ response: res }); } catch (e) { /* offline: fall back */ }
      const m = CDN.find(x => x[0].test(r.request().url()));
      if (!m) return r.abort();
      try { r.fulfill({ body: fs.readFileSync(vendorFile(m[1], m[2])), contentType: 'text/javascript' }); } catch (e) { r.abort(); }
    });
  }
  await ctx.route('https://i.pravatar.cc/**', async r => {
    try { const res = await r.fetch({ timeout: 6000 }); if (res.ok()) return r.fulfill({ response: res }); } catch (e) { /* fall back */ }
    const n = +(new URL(r.request().url()).searchParams.get('img') || 0);
    const av = ['av-felix.webp', 'av-lea.webp', 'av-maya.webp', 'av-noah.webp'][n % 4];
    r.fulfill({ body: fs.readFileSync(path.join(ROOT, 'assets/proto/manic-gt/img', av)), contentType: 'image/webp' });
  });
}

/* ---------- png -> webp under 400 KB ---------- */
async function saveWebp(png, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const q of [86, 80, 72, 64, 56, 48]) {
    let buf;
    if (sharp) buf = await sharp(png).webp({ quality: q, effort: 5, smartSubsample: true }).toBuffer();
    else {
      const tmp = path.join(os.tmpdir(), 'uljo-shot.png'); fs.writeFileSync(tmp, png);
      execFileSync('python3', ['-I', '-c', `import sys;from PIL import Image;Image.open(sys.argv[1]).convert('RGB').save(sys.argv[2],'WEBP',quality=int(sys.argv[3]),method=5)`, tmp, file + '.tmp', String(q)]);
      buf = fs.readFileSync(file + '.tmp'); fs.unlinkSync(file + '.tmp');
    }
    if (buf.length <= MAX_BYTES || q === 48) { fs.writeFileSync(file, buf); return { q, kb: Math.round(buf.length / 1024) }; }
  }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(page, fn, ms = 30000, arg) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await page.evaluate(fn, arg).catch(() => false)) return true; await wait(400); }
  return false;
}

/* ---------- Track On: the same demo ideas the home page gives it (main.js SEED_TO), so the screens are not empty ---------- */
function trackOnSeed() {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/main.js'), 'utf8');
  const m = src.match(/var SEED_TO = ([\s\S]*?);\n\s*var VMIC_TO/);
  if (!m) { console.warn('main.js SEED_TO not found: Track On is shot with its own (empty) library'); return ''; }
  return new Function('return ' + m[1])();
}
const TO_SEED = trackOnSeed();

/* ---------- the shots ---------- */
const P = {
  recyco: {
    url: 'assets/proto/recyco.html?inphone', vw: 440, vh: 956,
    shots: [
      ['welcome', async p => { await wait(2600); }],
      ['home', async p => { await p.evaluate(() => goTo('s-home', 'tab')); await wait(3200); }],
      ['contribute', async p => { await p.evaluate(() => goTo('s-opts', 'tab')); await wait(1800); }],
      ['photos', async p => { await p.evaluate(() => goTo('s-dropoff-photos', 'tab')); await wait(2200); }],
      ['scan', async p => { await p.evaluate(() => goTo('s-scan', 'tab')); await wait(1800); }],
      ['map', async p => { await p.evaluate(() => goTo('s-map', 'tab')); await wait(1800); await p.evaluate(() => selectPoint(0)); await wait(1600); }],
      ['directions', async p => { await p.evaluate(() => goTo('s-map', 'tab')); await wait(1500); await p.evaluate(() => { selectPoint(0); }); await wait(900);
        await p.evaluate(() => document.getElementById('mc-go').click()); await wait(5200); }],
      ['claim', async p => { await p.evaluate(() => { const px = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='; Object.keys(photos.drop).forEach(k => { photos.drop[k] = px; }); goTo('s-reclamer', 'tab'); setTimeout(() => startReclamer(photos.drop), 350); }); await wait(3600); }],
      ['rewards', async p => { await p.evaluate(() => goTo('s-rewards', 'tab')); await wait(2000); }],
      ['calendar', async p => { await p.evaluate(() => goTo('s-calendar', 'tab')); await wait(2000); }],
      ['donations', async p => { await p.evaluate(() => goTo('s-dons', 'tab')); await wait(2000); }],
    ],
  },
  'track-on': {
    url: 'assets/proto/track-on/index.html?inphone&noob', vw: 402, vh: 874, media: true, seed: true,
    shots: [
      ['ideas', async p => { await wait(2600); }],
      ['song', async p => { await p.evaluate(() => { location.hash = 'song'; }); await wait(3000); }],
      ['moodboard', async p => { await p.evaluate(() => { location.hash = 'song'; }); await wait(1800); await p.click('[data-tab="mood"]'); await wait(1800); }],
      ['record', async p => { await p.evaluate(() => { location.hash = 'record'; }); await wait(1500); await p.evaluate(() => TrackOn.toggleRecord()); await wait(4200); }],
      ['friends', async p => { await p.evaluate(() => goSection('friends')); await wait(3500); }],
      ['chat', async p => { await p.evaluate(() => { location.hash = 'chat'; }); await wait(2200); }],
      ['welcome', async p => { await p.evaluate(() => { location.hash = 'onboarding'; }); await wait(2200); }],
    ],
  },
  'easy-checkout': {
    url: 'assets/proto/screen.html', vw: 1224, vh: 792,
    shots: [
      ['welcome', async p => { await wait(2200); }],
      ['accessibility', async p => { await p.click('#u-access'); await wait(1100); }],
      ['language', async p => { await p.click('#u-lang'); await wait(1100); }],
      ['help', async p => { await p.click('#u-help'); await wait(1100); }],
      ['scan', async p => { await kioskGo(p, 'scan'); await wait(1600); }],
      ['cart', async p => { await kioskGo(p, 'scan'); await wait(5200); }],
      ['pay', async p => { await kioskGo(p, 'scan'); await wait(4800); await kioskGo(p, 'pay'); await wait(1500); }],
      ['terminal', async p => { await kioskGo(p, 'scan'); await wait(4800); await kioskGo(p, 'pay'); await wait(900); await kioskGo(p, 'term'); await wait(1500); }],
      ['success', async p => { await kioskGo(p, 'scan'); await wait(4800); await kioskGo(p, 'pay'); await wait(900); await kioskGo(p, 'term'); await wait(900); await p.click('#termblock'); await wait(3300); }],
      ['receipt', async p => { await kioskGo(p, 'scan'); await wait(4800); await kioskGo(p, 'pay'); await wait(900); await kioskGo(p, 'term'); await wait(900); await p.click('#termblock'); await wait(5600); }],
    ],
  },
  'easy-pad': {
    dir: 'easy-checkout', prefix: 'pad-', url: 'assets/proto/easy-pad.html', vw: 1224, vh: 792,
    shots: [
      ['home', async p => { await wait(4200); }],
      ['guide', async p => { await wait(3000); await p.click('#startBtn'); await wait(1600); }],
      ['use', async p => { await wait(3000); await p.click('#startBtn'); await wait(1000); await p.click('#kOk', { force: true }); await wait(2200);
        await p.click('#kNext', { force: true }); await wait(700); await p.click('#kOk', { force: true }); await wait(2400); }],
      ['help', async p => { await wait(3000); await p.click('#startBtn'); await wait(1000); await p.click('#kOk', { force: true }); await wait(2200);
        await p.click('#kHelp', { force: true }); await wait(1600); }],
    ],
  },
  'manic-gt': {
    url: 'assets/proto/manic-gt/index.html', vw: 1280, vh: 832, settle: 6500,
    shots: [
      ['map', async p => { await wait(800); }],
      ['place', async p => { await gtPlace(p); await wait(2600); }],
      ['route', async p => { await gtPlace(p); await wait(1200); await p.evaluate(() => GT.openRoute()); await wait(2800); }],
      ['drive', async p => { await gtPlace(p); await p.evaluate(() => GT.openRoute()); await wait(1000); await p.evaluate(() => GT.startDrive(false)); await wait(7000); }],
      // one drive, three moments: a free spot found (its chip shows until when), the manoeuvre, parked
      ['parking', async (p, snap) => {
        if (!await gtToParking(p)) return;
        await wait(1500); await snap('parking');
        await p.evaluate(() => GT.world.park()); await wait(9000); await snap('manoeuvre');
        await until(p, () => GT.S.drive && GT.S.drive.ph === 'parked', 90000); await wait(2500); await snap('parked');
        return 'done';
      }],
      ['phone', async p => { await p.evaluate(() => GT.go('phone')); await wait(2200); }],
      ['music', async p => { await p.evaluate(() => GT.go('spotify')); await wait(2200); }],
      ['settings', async p => { await p.evaluate(() => GT.go('profile')); await wait(2200); }],
    ],
  },
};
async function kioskGo(p, v) {
  await p.evaluate(v => { const all = [...document.querySelectorAll(`[data-go="${v}"]`)]; (all.find(x => x.offsetParent) || all[0]).click(); }, v);
}
async function gtPlace(p) {
  await p.evaluate(() => {
    const me = GT.S.me; const near = GEO.places.filter(x => { const d = Math.hypot(x.x - me[0], x.y - me[1]); return d > 700 && d < 2500 && /caf/i.test(x.name + ' ' + (x.sub || '')); });
    GT.openPlace(near[0] || GEO.places.find(x => /caf/i.test(x.name + ' ' + (x.sub || ''))) || GEO.places[0], false);
  });
}
async function gtToParking(p) {
  await gtPlace(p); await p.evaluate(() => GT.openRoute()); await wait(1000); await p.evaluate(() => GT.startDrive(false)); await wait(4000);
  await p.click('#simSkip').catch(() => {});
  // cruise the street until a stretch where parking is allowed is in view, then pick it (as a tap on its chip would)
  return until(p, () => { const w = GT.world; if (!w || !w.zones) return false; for (let i = 0; i < w.zones.length; i++) if (w.zones[i].st && w.zones[i].st.ok && w.select(i)) return true; return false; }, 180000);
}

/* ---------- run ---------- */
const want = process.argv.slice(2).map(a => ({ gt: 'manic-gt', ec: 'easy-checkout', pad: 'easy-pad', re: 'recyco', to: 'track-on' }[a] || a));
const projects = Object.keys(P).filter(k => !want.length || want.includes(k) || (want.includes('easy-checkout') && k === 'easy-pad'));
const browser = await pw.chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let failed = 0;
for (const key of projects) {
  const cfg = P[key], dir = path.join(OUT, cfg.dir || key);
  for (const [name, step] of cfg.shots) {
    const ctx = await browser.newContext({ viewport: { width: cfg.vw, height: cfg.vh }, deviceScaleFactor: 2, permissions: cfg.media ? ['microphone'] : [] });
    await route(ctx);
    const page = await ctx.newPage(), errs = [];
    page.on('pageerror', e => errs.push(String(e).slice(0, 160)));
    try {
      await page.goto(ORIGIN + cfg.url, { waitUntil: 'load', timeout: 120000 });
      await wait(cfg.settle || 1200);
      if (cfg.seed && TO_SEED) await page.evaluate(code => { (0, eval)(code); }, TO_SEED);
      const snap = async n => {
        const png = await page.screenshot({ type: 'png' });
        const r = await saveWebp(png, path.join(dir, (cfg.prefix || '') + n + '.webp'));
        console.log(`${cfg.dir || key}/${(cfg.prefix || '') + n}.webp  q${r.q}  ${r.kb} KB${errs.length ? '  (page errors: ' + errs.join(' | ') + ')' : ''}`);
      };
      if (await step(page, snap) !== 'done') await snap(name);
    } catch (e) { failed++; console.log(`${key}/${name}: FAILED ${String(e.message || e).split('\n')[0]}`); }
    await ctx.close();
  }
}
await browser.close();
process.exit(failed ? 1 : 0);

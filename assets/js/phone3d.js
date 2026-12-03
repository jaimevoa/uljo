/* scene-rebuild pass 5: the lab's devices are real ones: an iPhone for the phones, an aluminium tablet for the two screens.
   main.js still flies each device (.dev) with its CSS 3D transform and keeps its live screen (.dev__glass: the poster, the prototype in
   its iframe, the island, the hand of light). This module draws the real device (three.js) in a small canvas just under each one,
   posed every frame from that very transform, with the stage's own perspective, so that the model's display lies exactly where the
   glass is. The screen stays the page itself (live, clickable, as crisp as before) and the CSS body (slices, walls, back, bezel) is put
   away once the model is drawn. If WebGL or a model fails, nothing changes for those devices: the CSS one stays.
   Light, the same studio for every device: while it turns, a soft key up on one side, a rim behind it on the other and a studio room
   in its reflections (they sweep over the metal and the glass as it turns); at rest, turned in three-quarters, it stays softly lit;
   opened to be used (flat, facing you) it goes neutral. It follows main.js's own light on the glass (lightDev's k), and like it, it is
   mirrored for the devices that stand on the left, so every one of them catches the light the same way.
   The phones wear their project's colour, anodised (Recyco's green, Track On's red); the tablet is plain silver aluminium.
   Only drawn while a device is on screen and only when something has moved; the drawing buffer is given back when it is not.
   The models: "Iphone 17 pro" by Ibrahim.Bhl and "Ipad Pro 12.9 (2020)" by Konstantin Koretskyi, both CC BY 4.0 (credits.txt), made
   small by scripts/optimize_phone.mjs and scripts/optimize_tablet.mjs. */
import * as THREE from 'three';

/* each model in its own units (see its script): the display (x, y sizes), its corner; which side of the glass sets the scale and
   which side grows to the app's shape (in two bands where nothing crosses: no button, lens, logo or corner, half in each); the
   outline (half width, half height, corner) for the soft shadow under it at rest; its box (x0 x1 y0 y1 z0 z1, with the lenses) */
const KINDS = {
  phone: {                 /* display opening x ±35.732, y ±77.283, the black rim's front at z = 0. The glass is the app's own size
                              (440 × 956, 402 × 874: an iPhone's screen in points): a hair taller than the opening (half a percent) */
    sel: '.dev--phone', url: new URL('../../public/models/phone/iphone-17-pro.glb?v=1', import.meta.url).href,
    open: [71.464, 154.565], r: 9.2, fixed: 0, axis: 1, cuts: [-59.9, -11.2],
    body: [38.9, 80.44, 12.4], box: [-39.4, 39.4, -80.5, 80.5, -10.7, .6], t: 0, dark: /^Screen_(Rim|BG)$/,
    anodised: { Rim_Buttons: [1, .3], 'Material.002': [.9, .4], 'Material.004': [1, .3] }      // which parts take the colour: metalness, roughness
  },
  tablet: {                /* centimetres, landscape; the glass x ±13.668, y ±10.383, its front at z = 0; the display keeps a black
                              border of 0.52 cm inside it, as the real one (19.7 cm high). The apps are wider than an iPad (1224 × 792,
                              1280 × 832: about 1.54 to 1, the iPad 1.33): it widens by about 4 cm, the shape of a 16:10 tablet */
    sel: '.dev--screen', url: new URL('../../public/models/tablet/ipad-pro.glb?v=1', import.meta.url).href,
    open: [26.296, 19.726], r: .38, fixed: 1, axis: 0, cuts: [-5.9, 5.75],
    body: [14.1, 10.8, 1.25], box: [-14.2, 14.05, -10.75, 10.9, -.9, .01], t: .6, dark: /^screen$/
  }
};
/* the projects' own colours: Recyco's --glow (assets/proto/recyco.html), Track On's --red (assets/proto/track-on/css/app.css) */
const TINT = { re: '#9CC487', to: '#E3261F' };
const R = 4096;                                                   // half the side of the virtual view the camera's window is cut from
const DPR = () => Math.min(window.devicePixelRatio || 1, 2);

const sec = document.querySelector('[data-lab]');
const devs = [];
if (sec) Array.prototype.forEach.call(sec.querySelectorAll('[data-show-item]'), (item, i) => {
  const dev = item.querySelector('[data-dev]'); if (!dev) return;
  const kind = Object.keys(KINDS).find((k) => dev.matches(KINDS[k].sel));
  if (kind) devs.push({ dev, item, kind, mir: i % 2 ? -1 : 1, key: (item.className.match(/show__item--(\w+)/) || [])[1] || '' });      // (every other one stands on the left: main.js)
});
if (devs.length) boot();

function boot() {
  let started = false;
  const go = () => {
    if (started) return; started = true;
    const run = () => start().catch((e) => { console.warn('[phone3d] the CSS devices stay:', e); });
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1500 }); else setTimeout(run, 60);
  };
  if (!('IntersectionObserver' in window)) { go(); return; }
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); go(); } }, { rootMargin: '35% 0px 35% 0px' });
  io.observe(sec);
}

async function start() {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('../vendor/GLTFLoader.js'), import('../vendor/meshopt_decoder.module.js')]);
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const calm = sec.classList.contains('lab--still') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const all = [];
  await Promise.all(Object.keys(KINDS).map(async (k) => {
    const mine = devs.filter((d) => d.kind === k); if (!mine.length) return;
    let gltf;
    try { gltf = await loader.loadAsync(KINDS[k].url); } catch (e) { console.warn('[phone3d] the CSS ' + k + 's stay:', e); return; }
    const parts = [];
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      let g = o.geometry;
      if (!o.matrixWorld.equals(new THREE.Matrix4())) { g = g.clone(); g.applyMatrix4(o.matrixWorld); }
      parts.push({ geo: g, mat: o.material, name: o.material.name || o.name });
    });
    for (const d of mine) {
      try { const P = makeDevice(d, KINDS[k], parts, calm); if (P) all.push(P); } catch (e) { console.warn('[phone3d] one ' + k + ' stays CSS:', e); }
    }
  }));
  if (all.length) watch(all, calm);
}

/* ——— one device: its own canvas and renderer, its own copy of the model grown to its app's shape ——— */
function makeDevice(d, K, parts, calm) {
  const { dev, item } = d, stage = dev.parentNode, glass = dev.querySelector('.dev__glass'), front = dev.querySelector('.dev__front');
  if (!stage || !glass || !front) return null;
  const gw = glass.offsetWidth, gh = glass.offsetHeight;
  if (!gw || !gh) return null;
  const s = (K.fixed === 0 ? gw : gh) / K.open[K.fixed];                   // px per model unit
  const grow = Math.max(0, (K.axis === 1 ? gh : gw) / s - K.open[K.axis]);  // how much longer (model units)

  const canvas = document.createElement('canvas');
  canvas.className = 'dev3d'; canvas.setAttribute('aria-hidden', 'true'); canvas.width = canvas.height = 1;
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true }); } catch (e) { return null; }
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  renderer.setPixelRatio(DPR());

  const scene = new THREE.Scene();
  scene.environment = studio(renderer, d.mir);
  const key = new THREE.DirectionalLight(0xfff6ee, 0); key.position.set(-.5 * d.mir, .55, .67);      // where main.js's light on the glass comes from
  const rim = new THREE.DirectionalLight(0xdce8ff, 0); rim.position.set(.75 * d.mir, .25, -.62);
  const fill = new THREE.HemisphereLight(0xf2f4f8, 0x1a1c22, .6);
  scene.add(key, rim, fill);

  const model = new THREE.Group(); model.matrixAutoUpdate = false; scene.add(model);
  const mats = [], ax = K.axis, tint = K.anodised && TINT[d.key] ? new THREE.Color(TINT[d.key]) : null;
  for (const p of parts) {
    const g = new THREE.BufferGeometry();
    if (p.geo.index) g.setIndex(p.geo.index);
    for (const k in p.geo.attributes) if (k !== 'position') g.setAttribute(k, p.geo.attributes[k]);
    const src = p.geo.attributes.position, arr = new Float32Array(src.count * 3);
    for (let i = 0; i < src.count; i++) {
      arr[i * 3] = src.getX(i); arr[i * 3 + 1] = src.getY(i); arr[i * 3 + 2] = src.getZ(i);
      const v = arr[i * 3 + ax]; arr[i * 3 + ax] = v > K.cuts[1] ? v + grow / 2 : v < K.cuts[0] ? v - grow / 2 : v;
    }
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    g.computeBoundingSphere();
    const m = p.mat.clone();
    const an = tint && K.anodised[p.name];                    // the project's colour, anodised: the metal itself coloured, satin
    if (an) { m.color.copy(tint); m.metalness = an[0]; m.roughness = an[1]; }
    m.userData.env = K.dark.test(p.name) ? .45 : 1;           // the black glass round the display: few reflections, so it stays black
    mats.push(m);
    const mesh = new THREE.Mesh(g, m); mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;
    model.add(mesh);
  }
  const camera = new THREE.PerspectiveCamera(30, 1, 10, 9000); camera.matrixAutoUpdate = false;

  stage.insertBefore(canvas, stage.firstChild);
  const P = {
    dev, item, stage, glass, front, canvas, renderer, scene, camera, model, key, rim, fill, mats, s, grow, calm, K,
    cs: getComputedStyle(dev), scs: getComputedStyle(stage),
    lay: null, cw: 0, ch: 0, key0: '', on: false, ready: false, dead: false, busy: 0, seen: !calm
  };
  /* the corners of its box, grown */
  const b = K.box.slice(); b[ax * 2] -= grow / 2; b[ax * 2 + 1] += grow / 2;
  P.box = [];
  for (const x of [b[0], b[1]]) for (const y of [b[2], b[3]]) for (const z of [b[4], b[5]]) P.box.push(new THREE.Vector3(x, y, z));
  /* the CSS that fits the page round it (system.css, .dev.is-3d): the glass's corners, the outline for its shadow */
  const fw = dev.offsetWidth, fh = dev.offsetHeight, bx = K.body[0] + (ax === 0 ? grow / 2 : 0), by = K.body[1] + (ax === 1 ? grow / 2 : 0);
  dev.style.setProperty('--gr3d', (K.r * s).toFixed(2) + 'px');
  dev.style.setProperty('--out3d-x', (fw / 2 - bx * s).toFixed(2) + 'px');
  dev.style.setProperty('--out3d-y', (fh / 2 - by * s).toFixed(2) + 'px');
  dev.style.setProperty('--r3d', (K.body[2] * s).toFixed(2) + 'px');
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); P.dead = true; dev.classList.remove('is-3d'); dev.style.removeProperty('--t'); canvas.style.display = 'none'; });
  return P;
}

/* the studio in its reflections: a dark room, a large soft key up on one side in front, a tall strip behind on the other, a soft
   top, and a cool strip behind (the lab's blue). Nothing straight in front, so the glass stays dark when it faces us. Mirrored (mir)
   for a device that stands on the left. */
function studio(renderer, mir) {
  const env = new THREE.Scene(), geos = [], mats = [];
  const add = (geo, mat, f) => { geos.push(geo); mats.push(mat); const m = new THREE.Mesh(geo, mat); if (f) f(m); env.add(m); return m; };
  add(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshBasicMaterial({ color: 0x08090c, side: THREE.BackSide }));
  const box = (w, h, x, y, z, color, k) => add(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide }),
    (m) => { m.position.set(x * mir, y, z).normalize().multiplyScalar(8); m.lookAt(0, 0, 0); });
  box(8, 5.5, -.7, .62, .45, 0xffffff, 3.4);
  box(2.2, 13, .92, .08, -.42, 0xf1f5ff, 5);
  box(14, 3, 0, 1, -.1, 0xffffff, 1.3);
  box(2.6, 11, -.9, -.05, -.55, 0x9cc8ff, 1.8);
  box(16, 3, 0, -1, .2, 0xffffff, .22);
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, .035).texture;
  pm.dispose(); geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose());
  return tex;
}

/* ——— following main.js ——— */
const F = new THREE.Matrix4().makeScale(1, -1, 1), Mk = new THREE.Matrix4(), Mcss = new THREE.Matrix4(), Ms = new THREE.Matrix4(), Mt = new THREE.Matrix4(), Mp = new THREE.Matrix4(), W = new THREE.Matrix4(), V = new THREE.Vector3();
function cssMatrix(str, out) {
  if (!str || str === 'none') return out.identity();
  const v = str.slice(str.indexOf('(') + 1, -1).split(',').map(parseFloat);
  if (str.indexOf('matrix3d') === 0) return out.fromArray(v);
  return out.set(v[0], v[2], 0, v[4], v[1], v[3], 0, v[5], 0, 0, 1, 0, 0, 0, 0, 1);
}
function cssScale(str, out) {
  if (!str || str === 'none') return out.identity();
  const v = str.trim().split(/\s+/).map(parseFloat);
  return out.makeScale(v[0], v.length > 1 ? v[1] : v[0], v.length > 2 ? v[2] : 1);
}
function layout(P) {                                   // what changes only with the layout (read again on resize)
  const cs = P.cs, scs = P.scs;
  const per = parseFloat(scs.perspective);
  const po = (scs.perspectiveOrigin || '').split(/\s+/).map(parseFloat);
  const bl = parseFloat(scs.borderLeftWidth) || 0, bt = parseFloat(scs.borderTopWidth) || 0;
  const w = P.dev.offsetWidth, h = P.dev.offsetHeight;
  const ox = (isFinite(po[0]) ? po[0] : P.stage.clientWidth / 2) - bl, oy = (isFinite(po[1]) ? po[1] : P.stage.clientHeight / 2) - bt;
  const dx = (parseFloat(cs.left) || 0) + (parseFloat(cs.marginLeft) || 0) + w / 2, dy = (parseFloat(cs.top) || 0) + (parseFloat(cs.marginTop) || 0) + h / 2;
  const t = parseFloat(cs.getPropertyValue('--t')) || 40;
  P.lay = { per: per > 0 ? per : 1e6, ox, oy, dx: dx - ox, dy: dy - oy, z: t / 2, sh: P.stage.clientHeight || window.innerHeight, sw: P.stage.clientWidth || window.innerWidth, v: (P.lay ? P.lay.v : 0) + 1 };
}
function setSize(P, cw, ch) {
  P.cw = cw; P.ch = ch;
  P.renderer.setPixelRatio(DPR());
  P.renderer.setSize(cw, ch, false);
  P.canvas.style.width = cw + 'px'; P.canvas.style.height = ch + 'px';
}
function sleep(P) {
  if (!P.on) return;
  P.on = false; P.key0 = '';
  P.canvas.style.display = 'none';
  setSize(P, 1, 1); P.cw = P.ch = 0;                  // the drawing buffer is given back
}
/* draws P if anything has moved since its last frame; true if it drew */
function sync(P, force) {
  if (P.dead || !P.ready) return false;
  const on = P.calm ? P.seen : P.item.classList.contains('is-on') && secOn;
  if (!on) { sleep(P); return false; }
  if (!P.lay) layout(P);
  const L = P.lay, tf = P.cs.transform, sc = P.cs.scale, lit = Math.max(0, Math.min(1, +P.dev._lit || 0));
  const k0 = tf + '|' + sc + '|' + lit.toFixed(3) + '|' + L.v;
  if (!force && P.on && k0 === P.key0) return false;
  /* where it is: the stage's centre of perspective is the origin; CSS is y-down, three y-up (F); the model's display at the glass */
  cssMatrix(tf, Mcss); cssScale(sc, Ms);
  Mt.makeTranslation(L.dx, L.dy, 0);
  Mp.makeTranslation(0, 0, L.z).multiply(Mk.makeScale(P.s, P.s, P.s));
  W.copy(F).multiply(Mt).multiply(Ms).multiply(Mcss).multiply(F).multiply(Mp);
  /* what it covers on the stage */
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const c of P.box) {
    V.copy(c).applyMatrix4(W);
    const d = L.per - V.z; if (d < 1) return false;
    const px = V.x * L.per / d, py = -V.y * L.per / d;
    if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
  }
  const bw = x1 - x0 + 8, bh = y1 - y0 + 8;
  /* the canvas: about the size of the phone at rest (so it is not reallocated while it turns), larger only if it must be */
  const tall = P.K.axis === 1;                          // (a phone stands, its height sets it; a tablet lies, its width does)
  const baseH = tall ? Math.ceil(L.sh * .96 / 8) * 8 : Math.ceil(L.sw * .74 / 8) * 8, baseW = tall ? Math.ceil(baseH * .6 / 8) * 8 : Math.ceil(L.sw * 1.02 / 8) * 8;
  let cw = P.cw, ch = P.ch;
  if (!P.on || bw > cw || bh > ch || cw > Math.max(baseW, bw) * 1.7 || ch > Math.max(baseH, bh) * 1.7) {
    cw = Math.max(baseW, Math.ceil(bw * 1.1 / 8) * 8); ch = Math.max(baseH, Math.ceil(bh * 1.1 / 8) * 8);
  }
  if (cw !== P.cw || ch !== P.ch) setSize(P, cw, ch);
  if (!P.on) { P.on = true; P.canvas.style.display = ''; }
  P.key0 = k0;
  const cx = Math.round(L.ox + (x0 + x1) / 2 - cw / 2), cy = Math.round(L.oy + (y0 + y1) / 2 - ch / 2);
  P.canvas.style.transform = 'translate(' + cx + 'px,' + cy + 'px)';
  /* the camera: CSS's eye at the perspective distance, a window of the virtual view the size and place of the canvas */
  const cam = P.camera;
  cam.fov = 2 * Math.atan(R / L.per) * 180 / Math.PI; cam.aspect = 1; cam.near = Math.max(1, L.per * .04); cam.far = L.per + 6000;
  cam.setViewOffset(2 * R, 2 * R, cx - L.ox + R, cy - L.oy + R, cw, ch);
  cam.matrix.makeTranslation(0, 0, L.per); cam.matrixWorld.copy(cam.matrix); cam.matrixWorldInverse.copy(cam.matrix).invert();
  P.model.matrix.copy(W); P.model.matrixWorldNeedsUpdate = true;
  /* the light: studio while it turns, soft once it rests, flat when it faces you to be used (main.js's k) */
  P.key.intensity = 2.6 * lit; P.rim.intensity = 2.2 * lit;
  P.fill.intensity = .35 + .55 * (1 - lit);
  const env = .5 + .7 * lit;
  for (const m of P.mats) m.envMapIntensity = m.userData.env * env;
  P.renderer.render(P.scene, cam);
  return true;
}

let secOn = true;
function watch(list, calm) {
  let raf = 0, idle = 0;
  const tick = () => {
    raf = 0;
    let drew = false;
    for (const P of list) drew = sync(P) || drew;
    const busy = list.some((P) => P.busy > performance.now());
    idle = drew || busy ? 0 : idle + 1;
    if (idle < 24) raf = requestAnimationFrame(tick);
  };
  const kick = () => { idle = 0; if (!raf) raf = requestAnimationFrame(tick); };
  /* main.js calls this at the end of its own frame (the flight is in the same frame as the glass) */
  window.__uljoPhone3d = () => { for (const P of list) sync(P); kick(); };
  const relayout = () => { for (const P of list) { P.lay = null; P.key0 = ''; if (P.on) P.cw = P.ch = 0; } kick(); };      // (sizes and pixel ratio again)
  window.addEventListener('resize', relayout);
  if ('ResizeObserver' in window) { const ro = new ResizeObserver(relayout); list.forEach((P) => ro.observe(P.stage)); }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => { secOn = es[es.length - 1].isIntersecting; kick(); }, { rootMargin: '10% 0px' }).observe(sec);
    if (calm) list.forEach((P) => new IntersectionObserver((es) => { P.seen = es[es.length - 1].isIntersecting; kick(); }, { rootMargin: '25% 0px' }).observe(P.item));
  }
  const mo = new MutationObserver(kick);
  for (const P of list) {
    mo.observe(P.dev, { attributes: true, attributeFilter: ['style', 'class'] });
    mo.observe(P.item, { attributes: true, attributeFilter: ['class'] });
    const on = (e) => { if (e.target === P.dev) { P.busy = performance.now() + 1300; kick(); } };
    P.dev.addEventListener('transitionrun', on); P.dev.addEventListener('transitionend', kick);
    P.dev.addEventListener('pointerenter', kick); P.dev.addEventListener('pointerleave', kick);
  }
  /* first frames out of sight (its programs compiled), then the CSS body goes and the model is there */
  list.forEach((P) => {
    const ready = () => {
      if (P.dead) return;
      P.ready = true; P.dev.classList.add('is-3d');
      if (P.K.t) { P.dev.style.setProperty('--t', (P.K.t * P.s).toFixed(2) + 'px'); P.lay = null; }      // (its glass half its own thickness in front of the turning centre)
      sync(P, true); kick();
    };
    layout(P);
    const c = P.renderer.compileAsync ? P.renderer.compileAsync(P.scene, P.camera) : null;
    if (c && c.then) c.then(ready, ready); else ready();
  });
}

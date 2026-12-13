/* MusiMath, the device itself, in three.js: Jaime's music-and-maths toy (with Guillaume Ducharme and Étienne Rochefort).
   Ported from the "MusiMath 3D" model made in Claude (the wedge drawn by topH / normalAt, the holes with an LED at the bottom
   of each, the knobs, the screen, the card slot, the réglettes) and brought to the final Fusion look of the renders: a charcoal
   wedge, a recessed board of 3 rows × 16 holes in four measures, translucent réglettes (ronde: orange, blanche: frosted,
   noire: smoke), two black knobs and the logo on the back band, a speaker grille and the screen, three orange knobs by the
   rows, a drawer at the front, and a card standing in the slot at the back.
   No audio, no controls: a transparent canvas for the site's dark space.

   mount(container, opts) → { setPose(p), setLit(on), setOpen(k), dispose(), canvas }
     p    0 = far in the dark, turning on itself · .5 = landing, turning into three-quarters · .6 landed · 1 = at rest
          (the card drops into its slot from .64 to .86, then the LED runs). It is main.js's own `e` for a device on its way in.
          1 → 2: it turns away and goes back into the dark (main.js's 'out', its x = p − 1).
     setOpen(k)  0 = three-quarters · 1 = opened flat, facing you (eased over .7 s)
     opts.auto   plays 0 → 1 by itself over opts.duration (2.6 s), then idles (floats, LED running)
     opts.mir    1 (a device on the right of its words) or -1 (on the left): the rest pose and the studio are mirrored, as phone3d.js
     opts.lit    'auto' (default: the LED runs once the card is in) · true · false — setLit(on) overrides it ('auto' again too)
     opts.bpm    tempo of the LED (one hole = one eighth; 104 by default)
     opts.float  gentle idle float at rest (true; off with prefers-reduced-motion)
     opts.maxDpr pixel ratio cap (2)
   Only renders while the container is on screen and something moves; the drawing buffer is kept small; dispose() frees it all. */
import * as THREE from 'three';

/* ---------- the plan (1 unit = 1 cm) ---------- */
const COLS = 16, HOLE = 2.15, HOLE_R = .47, HOLE_D = .95;
const W = 44, D = 24, ZB = -D / 2, ZF = D / 2, RAD = 1.2;
const H0 = 3.7, H1 = 4.7, H2 = 7.9;                 // height at the front edge, at the crease, on the back top
const ZC = -3.2, ZT = -9.8;                          // the crease (deck → back band) and the top edge of the band
const FD = .3;                                       // how deep the board sits in the deck
const BX0 = -15.5, BX1 = 20.25, BZ0 = -2.0, BZ1 = 8.75;
const ROWZ = [0.0, 3.4, 6.8];
const HOLES_X = Array.from({ length: COLS }, (_, i) => -13.75 + i * HOLE);
const SLOPE = (H1 - H0) / (ZF - ZC);
const deckH = (z) => H0 + (H1 - H0) * (ZF - z) / (ZF - ZC);
const bandL = (z) => H1 + (H2 - H1) * (ZC - z) / (ZC - ZT);
const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * .25; };
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * .25; };
const topH = (x, z) => smin(smax(deckH(z), bandL(z), .5), H2, .6);
function normalAt(x, z) { const e = .02; return new THREE.Vector3((topH(x - e, z) - topH(x + e, z)) / (2 * e), 1, (topH(x, z - e) - topH(x, z + e)) / (2 * e)).normalize(); }
const DECKN = new THREE.Vector3(0, 1, SLOPE).normalize();
const UP = new THREE.Vector3(0, 1, 0);
const floorAt = (x, z) => new THREE.Vector3(x, deckH(z) - FD, z);

/* the réglettes on the board: [row, first hole, length] — a little tune, the right-hand measure left open so the holes show */
const PIECES = [
  [0, 0, 4], [0, 4, 4], [0, 8, 1], [0, 9, 1], [0, 10, 2],
  [1, 0, 2], [1, 2, 2], [1, 4, 4], [1, 8, 1], [1, 9, 1], [1, 12, 2],
  [2, 0, 1], [2, 1, 1], [2, 2, 2], [2, 4, 2], [2, 6, 2], [2, 8, 4]
];
/* ronde (4): translucent orange · blanche (2): frosted · noire (1): smoke — [colour, opacity, roughness, its light, how much it glows] */
const RTYPE = {
  4: ['#FF6A1C', .86, .3, 0xFF7A26, 1.0],
  2: ['#E8EBEE', .7, .42, 0xFFE2BC, .8],
  1: ['#2B2B2E', .9, .28, 0xFFB46A, .55]
};
const LEDC = new THREE.Color(0xFFA03E);           // the playhead's amber
const REST = { y: -24, z: -2.5, tilt: 21, lit: .3 };   // three-quarters (phone: rotateY -24, a hair of roll); tilt = how much of the top we see

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
const out3 = (t) => 1 - Math.pow(1 - t, 3);
const ease = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const DEG = Math.PI / 180;

export function mount(container, opts = {}) {
  const o = Object.assign({ auto: false, mir: 1, lit: 'auto', bpm: 104, float: true, maxDpr: 2, duration: 2600 }, opts);
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mir = o.mir < 0 ? -1 : 1;

  const canvas = document.createElement('canvas');
  canvas.className = 'mm3d'; canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'display:block;width:100%;height:100%;opacity:0';
  container.appendChild(canvas);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' }); }
  catch (e) { canvas.remove(); console.warn('[musimath3d] no WebGL', e); return { setPose() {}, setLit() {}, setOpen() {}, dispose() {}, canvas: null }; }
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const EXPO = 1.08;

  const disposables = [];
  const keep = (x) => { disposables.push(x); return x; };
  const scene = new THREE.Scene();
  const envTex = keep(studio(renderer, mir));
  scene.environment = envTex;

  /* ---------- light: a soft key up front on one side, a cool rim behind on the other (it outlines the charcoal on the dark), a top ---------- */
  const key = new THREE.DirectionalLight(0xfff3e6, 2.4); key.position.set(-.55 * mir, .75, .62).multiplyScalar(80);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 20, far: 160 });
  key.shadow.bias = -.0006; key.shadow.normalBias = .025; key.shadow.radius = 3;
  const rim = new THREE.DirectionalLight(0xc4d8ff, 2.2); rim.position.set(.8 * mir, .35, -.6).multiplyScalar(80);
  const rim2 = new THREE.DirectionalLight(0xa9c6ff, .9); rim2.position.set(.95 * mir, .1, .22).multiplyScalar(80);     // (the flank we see, so it does not sink into the dark)
  const top = new THREE.DirectionalLight(0xffffff, .6); top.position.set(.15 * mir, 1, .15).multiplyScalar(80);
  const fill = new THREE.HemisphereLight(0xe8eef8, 0x141519, .35);
  const front = new THREE.DirectionalLight(0xf4f1ec, .45); front.position.set(-.1 * mir, .05, 1).multiplyScalar(80);
  scene.add(key, key.target, rim, rim2, top, fill, front);

  /* ---------- the device: pivot (turns) → tilt (how we look at its top) → yaw (turntable) → body ---------- */
  const pivot = new THREE.Group(), tilt = new THREE.Group(), yawG = new THREE.Group(), dev = new THREE.Group();
  scene.add(pivot); pivot.add(tilt); tilt.add(yawG); yawG.add(dev);
  dev.position.set(-2.4, -4.6, -1);                 // its middle on the pivot (the card makes it a little taller at the back right)

  const mat = (color, rough = .6, extra = {}) => keep(new THREE.MeshStandardMaterial(Object.assign({ color, roughness: rough, metalness: 0 }, extra)));
  const M = {
    body: keep(new THREE.MeshPhysicalMaterial({ color: 0x252427, roughness: .64, sheen: .25, sheenRoughness: .55, sheenColor: new THREE.Color(0x70737c), envMapIntensity: 1 })),
    board: mat(0x1f1e1d, .78, { envMapIntensity: .6 }),
    base: mat(0x1b1a19, .7),
    hole: mat(0x070707, .95),
    well: mat(0x0d0c0c, .9, { side: THREE.BackSide }),
    black: mat(0x181818, .42), blackTop: mat(0x222222, .35),
    orange: mat(0xF0621F, .44), orangeTop: mat(0xF77434, .4),
    tick: mat(0xE9E4DA, .5), ink: mat(0x2A2827, .5),
    line: mat(0x34312f, .7),
    card: mat(0xF4F1EC, .55)
  };
  const shadowed = (m, c = true, r = true) => { m.castShadow = c; m.receiveShadow = r; return m; };
  const add = (m, parent = dev) => { parent.add(m); return m; };
  const geo = (g) => keep(g);
  function seat(obj, x, z, lift = 0, n = normalAt(x, z)) { obj.position.set(x, topH(x, z), z).addScaledVector(n, lift); obj.quaternion.setFromUnitVectors(UP, n); return obj; }
  function rrShape(w, d, r, path = new THREE.Shape(), cx = 0, cy = 0) {
    const x = cx - w / 2, y = cy - d / 2;
    path.moveTo(x + r, y); path.lineTo(x + w - r, y); path.quadraticCurveTo(x + w, y, x + w, y + r); path.lineTo(x + w, y + d - r); path.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
    path.lineTo(x + r, y + d); path.quadraticCurveTo(x, y + d, x, y + d - r); path.lineTo(x, y + r); path.quadraticCurveTo(x, y, x + r, y); return path;
  }
  /* a rounded block lying flat, its underside at y = 0 (w along x, d along z); caps get uv 0–1 over the top, the sides one plain spot */
  function block(w, h, d, r, bev, sideUV) {
    const g = new THREE.ExtrudeGeometry(rrShape(w - 2 * bev, d - 2 * bev, Math.max(.01, r - bev)), { depth: Math.max(.001, h - 2 * bev), bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelSegments: 3, curveSegments: 8 });
    const p = g.attributes.position, uv = g.attributes.uv, caps = g.groups[0];
    for (let i = 0; i < p.count; i++) {
      const isCap = i >= caps.start && i < caps.start + caps.count;
      if (isCap || !sideUV) uv.setXY(i, clamp(p.getX(i) / w + .5, 0, 1), clamp(p.getY(i) / d + .5, 0, 1));
      else uv.setXY(i, sideUV[0], sideUV[1]);
    }
    g.clearGroups();
    g.rotateX(-Math.PI / 2); g.translate(0, bev, 0);
    return geo(g);
  }
  function label(w, d, r) {                          // a printed flat top for a rounded plate: uv 0–1 over it
    const g = new THREE.ShapeGeometry(rrShape(w, d, r), 10), p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + .5, p.getY(i) / d + .5);
    g.rotateX(-Math.PI / 2); return geo(g);
  }
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    const t = keep(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.userData = { c, g };
    if (draw) draw(g, w, h); t.needsUpdate = true; return t;
  }

  /* --- the top: one fine grid over the whole footprint (corners rounded by squeezing it), the board's opening left out --- */
  {
    const st = .25, nx = Math.round(W / st), nz = Math.round(D / st), pos = [], nor = [], idx = [];
    const cx = W / 2 - RAD;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      let x = -W / 2 + i * st, z = ZB + j * st;
      const dx = Math.abs(x) - cx, czz = z < 0 ? ZB + RAD : ZF - RAD, dz = Math.abs(z - czz) * ((z < 0 ? z < czz : z > czz) ? 1 : -1);
      if (dx > 0 && dz > 0) { const k = Math.max(dx, dz) / Math.hypot(dx, dz); x = Math.sign(x) * (cx + dx * k); z = czz + Math.sign(z) * dz * k; }
      const n = normalAt(x, z); pos.push(x, topH(x, z), z); nor.push(n.x, n.y, n.z);
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const mx = -W / 2 + (i + .5) * st, mz = ZB + (j + .5) * st;
      if (mx > BX0 && mx < BX1 && mz > BZ0 && mz < BZ1) continue;
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1; idx.push(a, c, b, b, c, c + 1);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
    add(shadowed(new THREE.Mesh(geo(g), M.body)));
  }
  function outline(inset = 0) {                      // the footprint, a closed ring of points every 3 mm
    const w = W / 2 - inset, d = D / 2 - inset, r = RAD - inset, P = [], seg = 10;
    [[w - r, d - r, 0], [-w + r, d - r, .5], [-w + r, -d + r, 1], [w - r, -d + r, 1.5]].forEach(([cx, cz, a0]) => { for (let i = 0; i <= seg; i++) { const a = (a0 + i / seg / 2) * Math.PI; P.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]); } });
    const outP = []; P.forEach((p, i) => { const q = P[(i + 1) % P.length], n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / .3)); for (let k = 0; k < n; k++) outP.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]); });
    return outP;
  }
  { // the side wall, straight up from the base to the top's edge
    const P = outline(), N = P.length, pos = [], nor = [], idx = [];
    P.forEach(([x, z], i) => { const a = P[(i + N - 1) % N], b = P[(i + 1) % N], tx = b[0] - a[0], tz = b[1] - a[1], l = Math.hypot(tx, tz); pos.push(x, topH(x, z) - .02, z, x, .35, z); nor.push(tz / l, 0, -tx / l, tz / l, 0, -tx / l); });
    for (let i = 0; i < N; i++) { const t = i * 2, b = t + 1, t2 = (i + 1) % N * 2, b2 = t2 + 1; idx.push(b, t, b2, t, t2, b2); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
    add(shadowed(new THREE.Mesh(geo(g), M.body)));
  }
  { // a small round on the top edge all round (it catches the rim light)
    const r = .26, pts = outline(r * .9).map(([x, z]) => new THREE.Vector3(x, topH(x, z) - r * .92, z));
    add(shadowed(new THREE.Mesh(geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), pts.length * 2, r, 10, true)), M.body), false, true));
  }
  { // the base it stands on, a hair wider: a dark seam at the foot
    const b = new THREE.Mesh(block(W + .2, .42, D + .2, RAD + .1, .1), M.base); add(shadowed(b, true, true));
    const bottom = new THREE.Mesh(geo(new THREE.PlaneGeometry(W, D)), M.base); bottom.rotation.x = Math.PI / 2; bottom.position.y = .001; add(bottom);
  }
  { // the drawer at the front, the réglettes kept inside showing orange through its window
    const front = (w, h, r, b, m, y, z) => { const x = add(new THREE.Mesh(block(w, .3, h, r, b), m)); x.rotation.x = Math.PI / 2; x.position.set(0, y, z); return x; };
    shadowed(front(40.6, 2.4, .3, .08, M.body, 2.0, ZF - .16), false, true);
    front(8.8, .66, .24, .06, M.hole, 2.55, ZF - .08);
    front(8.2, .34, .14, .05, mat(0xE8581C, .5), 2.55, ZF - .05);
  }

  /* --- the board: a recess in the deck, 3 rows × 16 holes, a line every measure --- */
  {
    const pos = [], nor = [], push = (a, b, n) => { // a vertical quad from top edge a→b down to the board
      const i0 = pos.length / 3;
      [[a, 0], [b, 0], [a, 1], [b, 1]].forEach(([p, lo]) => { pos.push(p[0], lo ? deckH(p[1]) - FD - .01 : deckH(p[1]) + .005, p[1]); nor.push(n[0], n[1], n[2]); });
      return i0;
    };
    const idx = [];
    const q = (i0, flip) => flip ? idx.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2) : idx.push(i0, i0 + 2, i0 + 1, i0 + 1, i0 + 2, i0 + 3);
    q(push([BX0, BZ0], [BX1, BZ0], [0, 0, 1]), true);
    q(push([BX0, BZ1], [BX1, BZ1], [0, 0, -1]), false);
    q(push([BX0, BZ0], [BX0, BZ1], [1, 0, 0]), false);
    q(push([BX1, BZ0], [BX1, BZ1], [-1, 0, 0]), true);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
    add(shadowed(new THREE.Mesh(geo(g), new THREE.MeshStandardMaterial({ color: 0x1c1b1a, roughness: .8, side: THREE.DoubleSide }))));
    disposables.push(dev.children[dev.children.length - 1].material);

    const s = new THREE.Shape(); s.moveTo(BX0, -BZ1); s.lineTo(BX1, -BZ1); s.lineTo(BX1, -BZ0); s.lineTo(BX0, -BZ0); s.closePath();
    ROWZ.forEach((z) => HOLES_X.forEach((x) => { const h = new THREE.Path(); h.absarc(x, -z, HOLE_R, 0, Math.PI * 2, true); s.holes.push(h); }));
    const fg = new THREE.ShapeGeometry(s, 24); fg.rotateX(-Math.PI / 2);
    const p = fg.attributes.position, n = fg.attributes.normal;
    for (let i = 0; i < p.count; i++) { p.setY(i, deckH(p.getZ(i)) - FD); n.setXYZ(i, DECKN.x, DECKN.y, DECKN.z); }
    add(shadowed(new THREE.Mesh(geo(fg), M.board), false, true));
    [4, 8, 12].forEach((c) => {                     // the measures
      const x = (HOLES_X[c - 1] + HOLES_X[c]) / 2, ln = new THREE.Mesh(block(.07, .03, BZ1 - BZ0 - .3, .02, 0), M.line);
      ln.position.copy(floorAt(x, (BZ0 + BZ1) / 2)).addScaledVector(DECKN, -.012); ln.quaternion.setFromUnitVectors(UP, DECKN); add(ln);
    });
  }

  /* --- the holes: a little well each, an LED at the bottom; all instanced (their light is per hole) --- */
  const NH = COLS * 3, qDeck = new THREE.Quaternion().setFromUnitVectors(UP, DECKN), m4 = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
  const glowTex = canvasTex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.22, 'rgba(255,255,255,.6)'); r.addColorStop(.55, 'rgba(255,255,255,.14)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
  const wellTex = canvasTex(4, 64, (g) => { const r = g.createLinearGradient(0, 0, 0, 64); r.addColorStop(0, 'rgba(255,255,255,0)'); r.addColorStop(1, 'rgba(255,255,255,1)'); g.fillStyle = r; g.fillRect(0, 0, 4, 64); });
  const wells = add(new THREE.InstancedMesh(geo(new THREE.CylinderGeometry(HOLE_R, HOLE_R, HOLE_D, 24, 1, true)), M.well, NH));
  const floors = add(new THREE.InstancedMesh(geo(new THREE.CircleGeometry(HOLE_R, 24).rotateX(-Math.PI / 2)), M.hole, NH));
  const ledGeo = new THREE.SphereGeometry(.3, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2); ledGeo.scale(1, .5, 1);
  const leds = add(new THREE.InstancedMesh(geo(ledGeo), keep(new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })), NH));
  const inner = add(new THREE.InstancedMesh(geo(new THREE.CylinderGeometry(HOLE_R * .96, HOLE_R * .96, HOLE_D, 24, 1, true)),
    keep(new THREE.MeshBasicMaterial({ color: 0xffffff, map: wellTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide, toneMapped: false })), NH));
  const glows = add(new THREE.InstancedMesh(geo(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    keep(new THREE.MeshBasicMaterial({ color: 0xffffff, map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4 })), NH));
  inner.renderOrder = 1; glows.renderOrder = 1;
  const holeCol = [], OFF = new THREE.Color(0x1e1c1a);
  ROWZ.forEach((z, r) => HOLES_X.forEach((x, c) => {
    const i = r * COLS + c, f = floorAt(x, z), at = (d) => f.clone().addScaledVector(DECKN, d);
    wells.setMatrixAt(i, m4.compose(at(-HOLE_D / 2 + .005), qDeck, one));
    inner.setMatrixAt(i, m4.compose(at(-HOLE_D / 2 + .005), qDeck, one));
    floors.setMatrixAt(i, m4.compose(at(-HOLE_D + .01), qDeck, one));
    leds.setMatrixAt(i, m4.compose(at(-HOLE_D + .01), qDeck, one));
    glows.setMatrixAt(i, m4.compose(at(.015), qDeck, new THREE.Vector3(3, 1, 3)));
    leds.setColorAt(i, OFF); inner.setColorAt(i, new THREE.Color(0)); glows.setColorAt(i, new THREE.Color(0));
    holeCol.push({ r, c, x, z });
  }));
  [wells, floors, leds, inner, glows].forEach((m) => { m.frustumCulled = false; m.instanceMatrix.needsUpdate = true; });

  /* --- the réglettes: translucent blocks, a seam at every hole and the note drawn on top; they light from below --- */
  function regTex(n) {
    const tw = 64 * n * 2, th = 112;
    return canvasTex(tw, th, (g) => {
      g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th);
      g.fillStyle = 'rgba(0,0,0,.22)'; for (let k = 1; k < n; k++) g.fillRect(k * tw / n - 2, 0, 4, th);        // the seams between the holes
      const ink = n === 1 ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.38)', cx = tw / 2 + (n === 4 ? 0 : -4), cy = th / 2 + (n === 4 ? 0 : 14);
      g.strokeStyle = g.fillStyle = ink; g.lineWidth = 5;
      g.save(); g.translate(cx, cy); g.rotate(n === 4 ? 0 : -.35); g.beginPath(); g.ellipse(0, 0, n === 4 ? 17 : 13, n === 4 ? 11 : 9, 0, 0, Math.PI * 2); if (n === 1) g.fill(); else g.stroke(); g.restore();
      if (n !== 4) { g.lineWidth = 4; g.beginPath(); g.moveTo(cx + 12, cy - 4); g.lineTo(cx + 12, cy - 42); g.stroke(); }
    });
  }
  const REGH = .85, REGD = 1.95, texCache = {};
  const regs = PIECES.map(([r, c, n]) => {
    const T = RTYPE[n], len = n * HOLE - .17;
    const u = { uHead: { value: new THREE.Vector2(0, 0) }, uGlow: { value: 0 }, uLed: { value: new THREE.Color(T[3]).multiplyScalar(T[4]) }, uH: { value: REGH } };
    const m = keep(new THREE.MeshStandardMaterial({ color: T[0], map: texCache[n] || (texCache[n] = regTex(n)), roughness: T[2], metalness: 0, transparent: true, opacity: T[1], envMapIntensity: 1.2 }));
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vRP;\nuniform vec2 uHead;\nuniform float uGlow;\nuniform vec3 uLed;\nuniform float uH;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float lowK = 1.0 - 0.5 * clamp(vRP.y / uH, 0.0, 1.0);
          float dx = (vRP.x - uHead.x) / 1.05;
          float spot = exp(-dx * dx) * uHead.y;
          totalEmissiveRadiance += uLed * (uGlow * 1.1 + spot * 3.2) * lowK;`);
    };
    m.customProgramCacheKey = () => 'mm-reglette';
    const mesh = new THREE.Mesh(block(len, REGH, REGD, .2, .08, [.5 / n * .35, .12]), m);
    const x = HOLES_X[c] + (n - 1) * HOLE / 2;
    mesh.position.copy(floorAt(x, ROWZ[r])).addScaledVector(DECKN, .004); mesh.quaternion.copy(qDeck);
    mesh.renderOrder = 2; shadowed(mesh, true, true); add(mesh);
    return { r, c, n, x, u, glow: 0 };
  });
  const covered = new Set(); regs.forEach((g) => { for (let k = 0; k < g.n; k++) covered.add(g.r * COLS + g.c + k); });

  /* --- the knobs: two black on the band (volume, tempo), three orange by the rows (each row's instrument) --- */
  function makeKnob(x, z, side, topM, tick, size, deg) {
    const g = new THREE.Group(), spin = new THREE.Group(), rb = 1.08 * size, rt = .96 * size, h = 1.9 * size; seat(g, x, z); g.add(spin);
    const kg = new THREE.CylinderGeometry(rt, rb, h, 72, 1), p = kg.attributes.position;
    for (let i = 0; i < p.count; i++) { const vx = p.getX(i), vz = p.getZ(i); if (Math.hypot(vx, vz) < .01) continue; const k = 1 + .028 * Math.cos(24 * Math.atan2(vz, vx)); p.setX(i, vx * k); p.setZ(i, vz * k); }
    kg.computeVertexNormals();
    const body = shadowed(new THREE.Mesh(geo(kg), side)); body.position.y = h / 2; spin.add(body);
    const cap = shadowed(new THREE.Mesh(geo(new THREE.CylinderGeometry(rt * .86, rt * .97, .12, 48)), topM)); cap.position.y = h + .06; spin.add(cap);
    const line = new THREE.Mesh(block(.13, .05, rt * .62, .02, 0), tick); line.position.set(0, h + .11, -rt * .5); spin.add(line);
    const skirt = shadowed(new THREE.Mesh(geo(new THREE.CylinderGeometry(rb * 1.08, rb * 1.12, .16, 48)), M.black)); skirt.position.y = .08; g.add(skirt);
    spin.rotation.y = -deg * DEG; add(g); return g;
  }
  makeKnob(-17.4, -4.75, M.black, M.blackTop, M.tick, .78, -40); makeKnob(-13.2, -4.75, M.black, M.blackTop, M.tick, .78, 25);
  ROWZ.forEach((z, r) => makeKnob(-18.6, z, M.orange, M.orangeTop, M.ink, .86, [-60, 0, 60][r]));

  /* --- printed on the band: the logo, the speaker grille --- */
  function printOn(x, z, w, d, tex, extra = {}) {
    const g = geo(new THREE.PlaneGeometry(w, d)); g.rotateX(-Math.PI / 2);
    const m = keep(new THREE.MeshStandardMaterial(Object.assign({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, roughness: .7 }, extra)));
    const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true; add(seat(mesh, x, z, .012)); return mesh;
  }
  const FONT = '"Arial Black","Helvetica Neue",Arial,"DejaVu Sans",sans-serif';
  printOn(-15.7, -7.85, 4.6, 2.3, canvasTex(520, 260, (g, w, h) => {
    g.fillStyle = '#EEEAE3'; g.textBaseline = 'alphabetic';
    g.font = `900 ${h * .98}px ${FONT}`; g.fillText('M', 4, h * .9);
    const mw = g.measureText('M').width + 12;
    g.font = `900 ${h * .48}px ${FONT}`; g.fillText('USI', mw, h * .44); g.fillText('ATH', mw, h * .92);
  }));
  printOn(9.0, -6.5, 5.0, 3.6, canvasTex(400, 288, (g, w, h) => {
    g.fillStyle = '#060606'; for (let y = 10; y < h; y += 16) for (let x = 10 + ((y / 16) % 2) * 8; x < w - 4; x += 16) { g.beginPath(); g.arc(x, y, 4.6, 0, 7); g.fill(); }
  }), { roughness: .9 });

  /* --- the screen, a dark glossy window; while the music runs it shows the card's number and the playhead --- */
  const SCR = { x: 15.2, z: -6.5, w: 6.4, h: 4.0 };
  const scr = canvasTex(384, 240);
  {
    const g = new THREE.Group(); seat(g, SCR.x, SCR.z);
    const bezel = new THREE.Mesh(block(SCR.w + .5, .12, SCR.h + .5, .5, .03), M.hole); bezel.position.y = -.05; g.add(bezel);
    const glass = new THREE.Mesh(label(SCR.w, SCR.h, .35), keep(new THREE.MeshPhysicalMaterial({ color: 0x030303, roughness: .12, clearcoat: 1, clearcoatRoughness: .05, envMapIntensity: .8, emissive: 0xffffff, emissiveMap: scr, emissiveIntensity: 1 })));
    glass.position.y = .075; g.add(glass); add(g);
  }
  let scrStep = -2, scrLevel = -1;
  function drawScreen(step, level) {
    const g = scr.userData.g, w = 384, h = 240;
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    if (level > .02) {
      g.globalAlpha = level;
      g.fillStyle = '#FFB347'; g.font = `700 92px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText('23', 22, 78);
      g.fillStyle = '#8A7350'; g.font = `600 26px ${FONT}`; g.textAlign = 'right'; g.fillText('POP', w - 24, 56); g.fillText('104', w - 24, 100);
      for (let r = 0; r < 3; r++) for (let c = 0; c < COLS; c++) {
        const on = covered.has(r * COLS + c), x = 22 + c * 21.2, y = 150 + r * 26;
        g.fillStyle = c === step ? '#FFD08A' : on ? '#7A5A2E' : '#2A241C'; g.fillRect(x, y, 17, 18);
      }
      g.globalAlpha = 1;
    }
    scr.needsUpdate = true;
  }
  drawScreen(-1, 0);
  { const s = new THREE.Mesh(block(6.6, .06, .42, .08, 0), M.hole); add(seat(s, 15.2, -11.05, -.02)); }      // the card slot, on the top at the back

  /* --- the card: "Calculs · Pop · 23", standing in its slot --- */
  const CW = 5.8, CH = 8.2, CT = .09;
  const cardTex = canvasTex(512, 724, (g, w, h) => {
    const OR = '#F26A22';
    g.fillStyle = '#F5F2ED'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(242,106,34,.16)'; for (let y = 230; y < h - 120; y += 44) for (let x = 30 + ((y / 44) % 2) * 22; x < w - 20; x += 44) { g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
    g.fillStyle = OR; g.fillRect(0, 0, w, 190);
    g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    g.font = `900 92px ${FONT}`; g.fillText('M', 30, 108); const mw = g.measureText('M').width + 36;
    g.font = `900 44px ${FONT}`; g.fillText('USI', mw, 62); g.fillText('ATH', mw, 108);
    g.font = `700 38px ${FONT}`; g.fillText('CALCULS', 32, 164);
    g.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 13 : 30; g.lineTo(450 + r * Math.cos(a), 62 + r * Math.sin(a)); } g.closePath(); g.fill();
    g.fillStyle = OR; g.textAlign = 'center';
    g.font = `600 46px ${FONT}`; g.fillText('POP', w / 2, 290);
    g.font = `900 240px ${FONT}`; g.fillText('23', w / 2, 540);
  });
  const card = new THREE.Group();
  const cardMats = [M.card, keep(new THREE.MeshStandardMaterial({ map: cardTex, roughness: .5, transparent: true, polygonOffset: true, polygonOffsetFactor: -2 }))];
  {
    const body = shadowed(new THREE.Mesh(block(CW, CT, CH, .45, .03), M.card)); body.position.y = -CT / 2; card.add(body);
    const face = new THREE.Mesh(label(CW - .08, CH - .08, .42), cardMats[1]); face.position.y = CT / 2 + .003; card.add(face);
    card.rotation.x = Math.PI / 2 - 7 * DEG;                   // standing up, its face to the front, leaning back a little
    add(card);
  }
  M.card.transparent = true;
  const cardHome = new THREE.Vector3(15.2, H2 + CH / 2 - 1.5, -11.05);

  /* --- the LED's own light, spilling on the deck round the playhead --- */
  const ledLight = new THREE.PointLight(0xFFAA48, 0, 14, 1.6); add(ledLight);

  /* ---------- camera, size ---------- */
  const camera = new THREE.PerspectiveCamera(22, 1, 10, 900);
  let cw = 0, ch = 0, dist = 140, viewH = 1, viewW = 1;
  /* framed on its resting pose (and opened), the card in: it turns while it is still far, so that is the largest it gets */
  const BOXES = [[-22.3, 22.3, 0, 8.1, -12.2, 12.5], [12.2, 18.2, 7.8, 13.9, -11.7, -10.4]];
  const corners = []; BOXES.forEach((b) => { for (const x of [b[0], b[1]]) for (const y of [b[2], b[3]]) for (const z of [b[4], b[5]]) corners.push(new THREE.Vector3(x, y, z)); });
  function fit() {
    const sp = p, so = openK, pts = [];
    for (const ok of [0, 1]) { p = 1; openK = ok; pose(0); scene.updateMatrixWorld(true); corners.forEach((c) => pts.push(c.clone().applyMatrix4(dev.matrixWorld))); }
    p = sp; openK = so; pose(t);
    const vf = camera.fov * DEG / 2, tv = Math.tan(vf), th = tv * camera.aspect, MX = .9, MY = .86;
    let d = 30, cx = 0, cy = 0;
    for (let it = 0; it < 3; it++) {
      for (d = 30; d < 900; d += 1) {
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        for (const q of pts) { const z = d - q.z, nx = (q.x - cx) / (z * th), ny = (q.y - cy) / (z * tv); x0 = Math.min(x0, nx); x1 = Math.max(x1, nx); y0 = Math.min(y0, ny); y1 = Math.max(y1, ny); }
        if (x1 - x0 < 2 * MX && y1 - y0 < 2 * MY) { cx += (x0 + x1) / 2 * d * th; cy += (y0 + y1) / 2 * d * tv; break; }
      }
    }
    return [d, cx, cy];
  }
  function resize() {
    const r = container.getBoundingClientRect(), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (w === cw && h === ch) return;
    cw = w; ch = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, o.maxDpr, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const [d, cx, cy] = fit(); dist = d;
    camera.position.set(cx, cy, dist); camera.lookAt(cx, cy, 0); camera.near = dist * .2; camera.far = dist * 4; camera.updateProjectionMatrix();
    viewH = 2 * dist * Math.tan(camera.fov * DEG / 2); viewW = viewH * camera.aspect;
    key.target.position.set(0, 0, 0);
    dirty = true;
  }

  /* ---------- the pose (main.js's flight for a device coming in, then rest, then idle) ---------- */
  let p = o.auto ? 0 : 1, openK = 0, openT = 0, dirty = true;
  const qA = new THREE.Quaternion(), eA = new THREE.Euler();
  function pose(t) {
    const e = clamp(p, 0, 1), oo = out3(ramp(e, 0, .6)), back = 1 - oo;
    const q = Math.pow(clamp(p - 1, 0, 1), 3);                      // p in (1, 2]: it turns away and goes (main.js's 'out', x = p − 1)
    const fl = o.float && !calm ? ramp(e, .62, 1) * (1 - ramp(p, 1, 1.15)) : 0, ok = ease(openK);
    const ang = -back * 440;                                       // turning on itself: its side first, its back, its face again
    const ry = REST.y * mir * (1 - ok), rz = REST.z * mir * (1 - ok);
    yawG.rotation.y = (mir * ang + mir * q * 115 + ry + fl * Math.sin(t * .42) * 1.6) * DEG;
    tilt.rotation.x = (REST.tilt + ok * 26) * DEG;
    // camera-space turn (CSS's rotateX(back·16) rotateZ(-back·6 + rz); CSS y is down: three's x and z are the other way)
    eA.set(-(back * 16 - q * 8 + fl * Math.sin(t * .63 + 1) * .5) * DEG, 0, -(-back * 6 + rz) * DEG, 'XYZ');
    pivot.quaternion.copy(qA.setFromEuler(eA));
    pivot.position.set(mir * (back * .1 - q * .18) * viewW, (-back * .05 - q * .03) * viewH + fl * Math.sin(t * .9) * .35, -(back * 1500 + q * 1100) / 1900 * dist);
    // the card drops into its slot once it has landed
    const ci = ease(ramp(e, .64, .86));
    card.position.copy(cardHome); card.position.y += (1 - ci) * 6.5;
    const co = ramp(e, .6, .68); card.visible = co > 0; M.card.opacity = co; cardMats[1].opacity = co;
    // light: studio while it turns, soft once at rest; dark far away
    const x = clamp(p - 1, 0, 1), lk = x > 0 ? REST.lit + (1 - REST.lit) * ramp(x, 0, .12) : 1 - (1 - REST.lit) * ramp(e, .5, .62);
    const lum = (.1 + .9 * ramp(e, .03, .4)) * (1 - .85 * ramp(x, .1, .9));
    key.intensity = 1.5 + 1.3 * lk; rim.intensity = 1.6 + 1.4 * lk; rim2.intensity = .5 + .6 * lk; top.intensity = .55 + .2 * (1 - lk); fill.intensity = .3 + .15 * (1 - lk);
    renderer.toneMappingExposure = EXPO * lum;
    const op = (ramp(e, 0, .2) * (1 - ramp(x, .35, 1))).toFixed(3); if (canvas.style.opacity !== op) canvas.style.opacity = op;
  }

  /* ---------- the LED: a playhead stepping hole by hole, the three rows together, in tempo ---------- */
  let ledMode = o.lit, ledLevel = 0, phase = -.35, headX = HOLES_X[0], frozen = false;
  const stepDur = () => 30 / clamp(o.bpm, 40, 240);              // an eighth
  const tmpC = new THREE.Color(), hotC = LEDC.clone().multiplyScalar(4);
  function colB(c, ph) {                                         // how bright column c is (1 under the playhead, then a short tail)
    const age = ((ph - c) % COLS + COLS) % COLS;
    if (age < 1) return 1;
    return Math.exp(-(age - 1) * stepDur() / .2);
  }
  function led(dt) {
    const want = ledMode === 'auto' ? (p >= .86 && p < 1.25 ? 1 : 0) : ledMode ? 1 : 0;
    const was = ledLevel;
    ledLevel = clamp(ledLevel + (want ? dt * 2.2 : -dt * 1.6), 0, 1);
    if (ledLevel <= 0) { if (was > 0) { phase = -.35; paintLeds(0); drawScreen(-1, 0); return true; } return false; }
    if (!frozen) phase += dt / stepDur();
    paintLeds(ledLevel);
    return true;
  }
  function paintLeds(L) {
    const ph = Math.max(0, phase), step = phase < 0 ? -1 : Math.floor(ph) % COLS;
    const accent = step % 4 === 0 ? 1 : .82;
    for (let i = 0; i < NH; i++) {
      const { c } = holeCol[i], b = phase < 0 ? 0 : colB(c, ph) * L * (c % 4 === 0 ? 1 : .85);
      const cov = covered.has(i);
      leds.setColorAt(i, tmpC.copy(OFF).lerp(hotC, Math.min(1, b)));
      inner.setColorAt(i, tmpC.copy(LEDC).multiplyScalar(b * (cov ? 1.6 : 1.4)));
      glows.setColorAt(i, tmpC.copy(LEDC).multiplyScalar(b * (cov ? 1.1 : 2.6)));
    }
    leds.instanceColor.needsUpdate = inner.instanceColor.needsUpdate = glows.instanceColor.needsUpdate = true;
    // the réglettes: the whole one glows while its note is held, brightest where the playhead is
    const tx = step < 0 ? HOLES_X[0] : HOLES_X[step];
    headX += (tx - headX) * (Math.abs(tx - headX) > 20 ? 1 : .55);
    for (const g of regs) {
      const held = step >= g.c && step < g.c + g.n;
      let glow;
      if (held) { const k = (ph - g.c) / g.n; glow = 1 - .3 * clamp(k, 0, 1); }
      else { const age = ((ph - (g.c + g.n)) % COLS + COLS) % COLS; glow = phase < 0 ? 0 : Math.exp(-age * stepDur() / .28) * .7; }
      g.u.uGlow.value = glow * L;
      g.u.uHead.value.set(headX - g.x, held ? L * accent : 0);
    }
    ledLight.position.copy(floorAt(headX, ROWZ[1])).addScaledVector(DECKN, 2.2);
    ledLight.intensity = L * (step < 0 ? 0 : 40 * accent);
    if (step !== scrStep || Math.abs(L - scrLevel) > .04) { scrStep = step; scrLevel = L; drawScreen(step, L); }
  }

  /* ---------- the loop: only while on screen and something moves ---------- */
  let raf = 0, seen = true, last = 0, t = 0, autoT0 = o.auto ? -1 : 0, alive = true;
  const IDLE = 1000 / (o.idleFps || 30);
  const frame = (now) => {
    raf = 0; if (!alive) return;
    if (last && !dirty && autoT0 === 0 && openT === openK && now - last < IDLE - 4) { raf = requestAnimationFrame(frame); return; }      // only floating, the LED stepping: 30 frames a second is plenty
    const dt = last ? Math.min(.05, (now - last) / 1000) : 0; last = now; t += dt;
    let busy = false;
    if (autoT0 !== 0) {
      if (autoT0 < 0) autoT0 = now;
      p = calm ? 1 : clamp((now - autoT0) / o.duration, 0, 1); dirty = true;
      if (p >= 1) autoT0 = 0; else busy = true;
    }
    if (openT !== openK) { openK += clamp(openT - openK, -dt / .7, dt / .7); dirty = true; busy = true; }
    const lit = led(dt);
    const floating = o.float && !calm && p > .62 && p < 1.15;
    if (dirty || lit || floating || busy) { pose(t); renderer.render(scene, camera); dirty = false; }
    if (seen && !document.hidden && (busy || lit || floating || ledLevel > 0 || autoT0 !== 0)) raf = requestAnimationFrame(frame);
    else last = 0;
  };
  const kick = () => { if (!raf && alive && seen && !document.hidden) raf = requestAnimationFrame(frame); };
  const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { resize(); kick(); }) : null; if (ro) ro.observe(container);
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) { dirty = true; kick(); } }, { rootMargin: '10% 0px' }) : null; if (io) io.observe(container);
  const onVis = () => { if (!document.hidden) { dirty = true; kick(); } }; document.addEventListener('visibilitychange', onVis);
  resize(); pose(0);
  if (renderer.compileAsync) renderer.compileAsync(scene, camera).then(() => { dirty = true; kick(); }, () => { dirty = true; kick(); }); else kick();
  if (o.onReady) Promise.resolve().then(() => o.onReady());

  return {
    canvas,
    setPose(v) { v = clamp(+v || 0, 0, 2); autoT0 = 0; if (v !== p) { p = v; dirty = true; kick(); } },
    setLit(on) { ledMode = on === 'auto' ? 'auto' : !!on; kick(); },
    setOpen(k) { openT = clamp(+k || 0, 0, 1); if (calm) openK = openT; dirty = true; kick(); },
    _phase(v, freeze) { phase = v; ledLevel = 1; frozen = !!freeze; dirty = true; kick(); },        // (tests: put the playhead on a hole)
    _info() { return renderer.info; },
    replay() { autoT0 = -1; p = 0; phase = -.35; dirty = true; kick(); },
    dispose() {
      alive = false; if (raf) cancelAnimationFrame(raf); raf = 0;
      if (ro) ro.disconnect(); if (io) io.disconnect(); document.removeEventListener('visibilitychange', onVis);
      scene.traverse((x) => { if (x.geometry) x.geometry.dispose(); if (x.isInstancedMesh) x.dispose(); });
      for (const d of disposables) if (d && d.dispose) d.dispose();
      for (const k in M) M[k].dispose();
      if (key.shadow.map) key.shadow.map.dispose();
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    }
  };
}

/* the studio in its reflections (as phone3d.js): a dark room, a large soft key up front on one side, a tall strip behind on the
   other, a soft top, and a cool strip behind (the lab's blue). Mirrored for a device on the left. */
function studio(renderer, mir) {
  const env = new THREE.Scene(), geos = [], mats = [];
  const add = (g, m, f) => { geos.push(g); mats.push(m); const x = new THREE.Mesh(g, m); if (f) f(x); env.add(x); return x; };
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

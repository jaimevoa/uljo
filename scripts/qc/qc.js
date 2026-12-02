/* QC stage — the browser half of scripts/qc_render.mjs.

   window.qc.render(opts) loads ONE glb and returns turntable frames of it as PNG data URLs, plus what it measured.
   Every asset is lit the same way, so two renders can be compared:
     day   — a soft grey sky (image-based, so metal has something to reflect) + one white key light with a shadow + a weak fill.
             No tone mapping, sRGB output: a matte white surface facing the key comes out just under white, so albedo reads honestly.
     night — close to the site's night scene (assets/js/world.js): its blue/violet hemisphere, a cool moon key, and the campfire's
             orange point light 3 m to one side (real metres), through a filmic curve as the site's last pass does.
   The lights turn with the camera: all four turntable views are lit from the same side of the picture.

   opts: { url, size, ss (supersampling), lod, lods: bool, yaws, elevation, scale: bool, besideUrl: string|null, night: bool }
   -> { frames: [{ name: 'yaw0'|…|'lodN'|'scale'|'night', dataUrl }], stats, timings }                                               */
import * as THREE from 'three';
import { makeLoader } from '../../assets/js/scene/loaders.js';

const D2R = Math.PI / 180;
const FOV = 28;                                   // a long lens: little perspective distortion
const HUMAN_H = 1.75, HUMAN_R = 0.22;             // the grey capsule in the scale frame
const SCALE_YAW = 22, SCALE_ELEV = 11;

const DAY = {
  bg: 0x808080,
  sky: [0.40, 0.40, 0.40], horizon: [0.33, 0.33, 0.33], ground: [0.15, 0.15, 0.15],      // radiance of the sky dome (linear)
  key: { color: 0xffffff, intensity: 1.9, dir: [-0.42, 0.78, 0.46] },                     // from the upper left, a little in front
  fill: { color: 0xffffff, intensity: 0.35, dir: [0.80, 0.15, 0.45] },                    // sky + key + fill: a matte surface facing the key shows 1.0 × its albedo
  disc: 0x8e8e8e,
};
const NIGHT = {
  bg: 0x0a0f22,
  hemi: { sky: 0x9db8ff, ground: 0x5a4a9a, intensity: 1.3 },                              // world.js: hemisphere .92 + its sky as ambient: the night is never black
  key: { color: 0x9ab4ff, intensity: 2.2, dir: [-0.50, 0.72, 0.42] },                     // the moon (world.js: 1.7, and a violet rim of 1.05)
  fire: { color: 0xff8a35, intensity: 6.5, distance: 11, decay: 1.25, away: 3.0, height: 0.6, bearing: 58 },   // fireLight + fireFill
  disc: 0x5c606b,
};

let renderer = null, canvas = null, S = null, besideCache = null;

/* ---------- the stage: renderer, lights, ground ---------- */
function gradientEnv(sky, horizon, ground) {
  const geo = new THREE.SphereGeometry(10, 64, 32), pos = geo.attributes.position, col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 10;
    const b = y >= 0 ? sky : ground, t = y >= 0 ? Math.pow(y, 0.55) : Math.min(1, -y * 3.5);       // horizon -> zenith, horizon -> ground
    for (let k = 0; k < 3; k++) col[i * 3 + k] = horizon[k] + (b[k] - horizon[k]) * t;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, toneMapped: false, fog: false });
  const sc = new THREE.Scene(); sc.add(new THREE.Mesh(geo, mat));
  const pm = new THREE.PMREMGenerator(renderer), tex = pm.fromScene(sc, 0, 0.1, 100).texture;
  pm.dispose(); geo.dispose(); mat.dispose();
  return tex;
}
function lin(hex, k = 1) { const c = new THREE.Color(hex); return [c.r * k, c.g * k, c.b * k]; }

function boot(px) {
  if (!renderer) {
    canvas = document.createElement('canvas');                                           // never attached: nothing to composite
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    const rig = new THREE.Group();                                                       // turned to the camera's yaw, scaled to the subject
    const key = new THREE.DirectionalLight(0xffffff, 1); key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
    const fill = new THREE.DirectionalLight(0xffffff, 1);
    rig.add(key, key.target, fill, fill.target);
    const fireRig = new THREE.Group();                                                   // turned with the camera too, but in real metres
    const fire = new THREE.PointLight(NIGHT.fire.color, NIGHT.fire.intensity, NIGHT.fire.distance, NIGHT.fire.decay);
    fireRig.add(fire);

    const c2 = document.createElement('canvas'); c2.width = c2.height = 256;             // the ground disc fades out at its rim
    const g = c2.getContext('2d'), gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    gr.addColorStop(0, '#fff'); gr.addColorStop(0.6, '#fff'); gr.addColorStop(1, '#000');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 96).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: DAY.disc, roughness: 1, metalness: 0, alphaMap: new THREE.CanvasTexture(c2), transparent: true, depthWrite: false }));
    disc.receiveShadow = true; disc.renderOrder = -1;

    const human = new THREE.Mesh(new THREE.CapsuleGeometry(HUMAN_R, HUMAN_H - 2 * HUMAN_R, 8, 24),
      new THREE.MeshStandardMaterial({ color: 0xa6a6a6, roughness: 0.9, metalness: 0 }));
    human.castShadow = human.receiveShadow = true;

    scene.add(rig, fireRig, disc);
    const h = NIGHT.hemi, k = h.intensity / Math.PI, a = lin(h.sky, k), b = lin(h.ground, k);
    S = {
      scene, camera, ortho, rig, key, fill, fireRig, fire, disc, human, view: camera,
      envDay: gradientEnv(DAY.sky, DAY.horizon, DAY.ground),
      envNight: gradientEnv(a, a.map((v, i) => (v + b[i]) / 2), b),
    };
  }
  renderer.setSize(px, px, false);
}

/* lights, ground and background for one frame. C: what the camera looks at; R: radius of what is lit; Rh: its radius seen from above */
function light(mode, yaw, C, R, Rh, discR) {
  const L = mode === 'night' ? NIGHT : DAY, { scene, rig, key, fill, fireRig, fire, disc } = S;
  rig.position.copy(C); rig.rotation.y = yaw * D2R; rig.scale.setScalar(R);
  key.color.set(L.key.color); key.intensity = L.key.intensity;
  key.position.set(...L.key.dir).normalize().multiplyScalar(4); key.target.position.set(0, 0, 0);
  const sc = key.shadow.camera, e = 2.3 * R;
  Object.assign(sc, { left: -e, right: e, top: e, bottom: -e, near: 1.2 * R, far: 6.8 * R }); sc.updateProjectionMatrix();
  key.shadow.bias = -0.0004; key.shadow.normalBias = R * 0.006;
  fill.visible = mode !== 'night';
  if (fill.visible) { fill.color.set(L.fill.color); fill.intensity = L.fill.intensity; fill.position.set(...L.fill.dir).normalize().multiplyScalar(4); }
  fire.visible = mode === 'night';
  if (fire.visible) {
    const f = NIGHT.fire, d = Rh + f.away;
    fireRig.position.set(C.x, 0, C.z); fireRig.rotation.y = yaw * D2R;
    fire.position.set(Math.sin(f.bearing * D2R) * d, f.height, Math.cos(f.bearing * D2R) * d);
  }
  disc.material.color.set(L.disc); disc.position.set(C.x, -0.002 * R, C.z); disc.scale.setScalar(discR);
  scene.environment = mode === 'night' ? S.envNight : S.envDay;
  scene.background = new THREE.Color(L.bg);
  renderer.toneMapping = mode === 'night' ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1;
}

function snap() {
  renderer.render(S.scene, S.view);
  if (renderer.getContext().isContextLost()) throw new Error('the WebGL context was lost (too much for software GL?)');
  return canvas.toDataURL('image/png');
}

/* the turntable camera: the whole bounding sphere is in the picture, so the framing is the same from every side */
function orbit(yaw, elev, C, R) {
  const cam = S.camera, d = R / Math.sin(FOV / 2 * D2R) * 1.05, y = yaw * D2R, e = elev * D2R;
  cam.position.set(C.x + d * Math.sin(y) * Math.cos(e), C.y + d * Math.sin(e), C.z + d * Math.cos(y) * Math.cos(e));
  cam.near = Math.max(d - 2.6 * R, d * 0.01); cam.far = d + 7 * R; cam.lookAt(C); cam.updateProjectionMatrix(); S.view = cam;
}
/* the scale frame's camera has no perspective: what is twice as tall in the picture is twice as tall. All the points are in the picture. */
function fitOrtho(points, yaw, elev, R) {
  const cam = S.ortho, y = yaw * D2R, e = elev * D2R;
  const dir = new THREE.Vector3(Math.sin(y) * Math.cos(e), Math.sin(e), Math.cos(y) * Math.cos(e));
  const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(right).normalize();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, a1 = -Infinity;
  for (const p of points) { const px = p.dot(right), py = p.dot(up); x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); a1 = Math.max(a1, p.dot(dir)); }
  const half = Math.max(x1 - x0, y1 - y0) / 2 / 0.86, T = new THREE.Vector3().addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2);
  cam.position.copy(T).addScaledVector(dir, a1 + 3 * R); cam.up.set(0, 1, 0); cam.lookAt(T);
  Object.assign(cam, { left: -half, right: half, top: half, bottom: -half, near: R * 0.05, far: 12 * R }); cam.updateProjectionMatrix(); S.view = cam;
}
/* a 1 m grid on the ground (10 m under something very large) */
function makeGrid(span) {
  const step = span > 80 ? 10 : 1, half = Math.max(2, Math.ceil(span / 2 / step)) * step;
  const grid = new THREE.GridHelper(2 * half, 2 * half / step, 0x5e5e5e, 0x6c6c6c);
  grid.material.transparent = true; grid.material.opacity = 0.75; grid.material.depthWrite = false;
  return { grid, step };
}

/* ---------- reading the asset ---------- */
const LOD_RE = /(?:LOD|Lod|(?:^|[^a-zA-Z])lod)[ _-]?(\d+)(?!\d)/;          // LOD0, tree_LOD1, rock-lod-2, Lod_0 …
function lodOfName(n) { const m = typeof n === 'string' ? LOD_RE.exec(n) : null; return m ? Number(m[1]) : null; }
const copies = (o) => (o.isInstancedMesh ? o.count : 1);                                  // EXT_mesh_gpu_instancing
function tris(o) { const g = o.geometry; return Math.floor((g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0) / 3) * copies(o); }

/* Marks every object with the LOD it belongs to (its own node or mesh name, else its parent's); null when the file has no such names. */
function tagLods(root, parser, want) {
  const json = parser.json, levels = new Map();
  (function walk(o, inherited) {
    const as = parser.associations.get(o) || {};
    let lv = lodOfName(o.userData && o.userData.name);
    if (lv === null) lv = lodOfName(o.name);
    if (lv === null && as.nodes !== undefined && json.nodes[as.nodes]) lv = lodOfName(json.nodes[as.nodes].name);
    if (lv === null && as.meshes !== undefined && json.meshes[as.meshes]) lv = lodOfName(json.meshes[as.meshes].name);
    if (lv === null) lv = inherited;
    o.userData.qcLod = lv;
    if (o.isMesh && lv !== null) levels.set(lv, (levels.get(lv) || 0) + tris(o));
    for (const c of o.children) walk(c, lv);
  })(root, null);
  if (!levels.size) return null;
  const available = [...levels.keys()].sort((a, b) => a - b);
  let shown = available.includes(want) ? want : available.filter((l) => l <= want).pop();      // asked for a level the file has not: the nearest finer one
  if (shown === undefined) shown = available[0];
  return { available, shown, wanted: want, triangles: Object.fromEntries(levels) };
}
function showLod(root, level) {
  root.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.userData.qcLod !== null && o.userData.qcLod !== undefined) o.visible = o.userData.qcLod === level; });
}

/* World-space bounds of what is visible, from the vertices themselves (skinning and morph targets applied). */
function measure(root) {
  root.updateMatrixWorld(true);
  const drawn = [];
  (function walk(o) { if (!o.visible) return; if ((o.isMesh || o.isPoints || o.isLine) && o.geometry && o.geometry.attributes.position) drawn.push(o); o.children.forEach(walk); })(root);
  const box = new THREE.Box3(), v = new THREE.Vector3(), im = new THREE.Matrix4(), mw = new THREE.Matrix4(), chunks = [];
  let total = 0; for (const o of drawn) total += o.geometry.attributes.position.count * copies(o);
  const step = Math.max(1, Math.ceil(total / 2e6));                                    // a very dense mesh is sampled
  for (const o of drawn) {
    const pos = o.geometry.attributes.position, n = Math.ceil(pos.count / step);
    const posed = o.isMesh && (o.isSkinnedMesh || (o.geometry.morphAttributes.position && o.morphTargetInfluences));
    for (let k = 0; k < copies(o); k++) {
      const out = new Float32Array(n * 3);
      if (o.isInstancedMesh) { o.getMatrixAt(k, im); mw.multiplyMatrices(o.matrixWorld, im); } else mw.copy(o.matrixWorld);
      for (let i = 0, j = 0; i < pos.count; i += step, j += 3) {
        if (posed) o.getVertexPosition(i, v); else v.fromBufferAttribute(pos, i);
        v.applyMatrix4(mw); box.expandByPoint(v); out[j] = v.x; out[j + 1] = v.y; out[j + 2] = v.z;
      }
      chunks.push(out);
    }
  }
  if (box.isEmpty()) throw new Error('nothing to draw in this file (no mesh with positions)');
  const c = box.getCenter(new THREE.Vector3()); let r2 = 0, h2 = 0;
  for (const a of chunks) for (let j = 0; j < a.length; j += 3) {
    const dx = a[j] - c.x, dy = a[j + 1] - c.y, dz = a[j + 2] - c.z, h = dx * dx + dz * dz;
    if (h > h2) h2 = h; if (h + dy * dy > r2) r2 = h + dy * dy;
  }
  return { box, size: box.getSize(new THREE.Vector3()), center: c, R: Math.sqrt(r2), Rh: Math.sqrt(h2), drawn };
}

const SLOTS = { map: 'baseColor', normalMap: 'normal', roughnessMap: 'roughness', metalnessMap: 'metal', aoMap: 'occlusion', emissiveMap: 'emissive',
  alphaMap: 'alpha', clearcoatMap: 'clearcoat', transmissionMap: 'transmission', sheenColorMap: 'sheen', specularColorMap: 'specular' };
function describe(gltf, m, lods) {
  const json = gltf.parser.json, mats = new Set(), tex = new Map();
  const st = { triangles: 0, vertices: 0, meshes: 0, materials: 0, bbox: m.size.toArray(), radius: m.R, textures: [], lods,
    skinned: false, bones: 0, morphTargets: false, vertexColors: false, animations: (gltf.animations || []).map((a) => ({ name: a.name, duration: a.duration })),
    extensions: json.extensionsUsed || [], generator: (json.asset && json.asset.generator) || '',
    doubleSided: 0, blend: 0, mask: 0, unlit: 0, metallic: false, lightsInFile: 0, instances: 0 };
  for (const o of m.drawn) {
    if (!o.isMesh) continue;
    st.meshes++; st.triangles += tris(o); st.vertices += o.geometry.attributes.position.count * copies(o);
    if (o.isInstancedMesh) st.instances += o.count;
    if (o.isSkinnedMesh) { st.skinned = true; st.bones = Math.max(st.bones, o.skeleton ? o.skeleton.bones.length : 0); }
    if (o.geometry.morphAttributes.position) st.morphTargets = true;
    if (o.geometry.attributes.color) st.vertexColors = true;
    for (const mat of Array.isArray(o.material) ? o.material : [o.material]) if (mat) mats.add(mat);
  }
  for (const mat of mats) {
    if (mat.side === THREE.DoubleSide) st.doubleSided++;
    if (mat.transparent) st.blend++; else if (mat.alphaTest > 0) st.mask++;
    if (mat.isMeshBasicMaterial) st.unlit++;
    if (mat.metalness > 0.02 || (mat.metalnessMap && mat.metalness > 0)) st.metallic = true;
    for (const slot in SLOTS) {
      const t = mat[slot]; if (!t || !t.isTexture) continue;
      const id = t.source ? t.source.uuid : t.uuid; let e = tex.get(id);
      if (!e) {
        const img = t.image || {}, as = gltf.parser.associations.get(t); let mime = '';
        if (as && as.textures !== undefined && json.textures[as.textures]) {
          const d = json.textures[as.textures], x = d.extensions || {};
          const src = (x.KHR_texture_basisu || x.EXT_texture_webp || x.EXT_texture_avif || d).source, im = json.images && json.images[src];
          if (im) mime = (im.mimeType || '').replace('image/', '') || ((im.uri || '').match(/\.(\w+)$/) || [])[1] || '';
        }
        e = { slots: [], width: img.width || 0, height: img.height || 0, mime: mime || (t.isCompressedTexture ? 'ktx2' : ''), gpuCompressed: !!t.isCompressedTexture };
        tex.set(id, e);
      }
      if (!e.slots.includes(SLOTS[slot])) e.slots.push(SLOTS[slot]);
    }
  }
  st.materials = mats.size; st.textures = [...tex.values()];
  return st;
}

async function load(url, lod) {
  let gltf;
  try { gltf = await makeLoader(renderer).loadAsync(url); } catch (e) {                  // loaders reject with errors, events or plain objects
    const why = e && (e.message || (e.target && e.target.src && 'could not load ' + e.target.src) || e.type) || String(e);
    throw new Error('cannot read the file: ' + String(why).split('\n')[0]);
  }
  const root = gltf.scene || (gltf.scenes && gltf.scenes[0]);
  if (!root) throw new Error('the file has no scene');
  let lightsInFile = 0;
  root.traverse((o) => {
    if (o.isLight) { o.visible = false; lightsInFile++; }                                // its own lights would spoil the comparison
    if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; }
  });
  const lods = tagLods(root, gltf.parser, lod);
  if (lods) showLod(root, lods.shown);
  const m = measure(root), holder = new THREE.Group();
  holder.add(root); root.position.sub(new THREE.Vector3(m.center.x, m.box.min.y, m.center.z));   // stands on the ground, over the origin
  const stats = describe(gltf, m, lods); stats.lightsInFile = lightsInFile;
  return { root, holder, size: m.size, R: m.R, Rh: m.Rh, stats };
}
function dispose(holder) {
  holder.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.skeleton) o.skeleton.dispose();
    for (const mat of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      for (const k in mat) { const t = mat[k]; if (t && t.isTexture) { if (t.image && t.image.close) t.image.close(); t.dispose(); } }
      mat.dispose();
    }
  });
}
function corners(cx, size) {
  const out = [];
  for (const sx of [-0.5, 0.5]) for (const y of [0, size.y]) for (const sz of [-0.5, 0.5]) out.push(new THREE.Vector3(cx + sx * size.x, y, sz * size.z));
  return out;
}

/* ---------- the job ---------- */
async function render(opts) {
  const t0 = performance.now(), size = opts.size || 512, ss = opts.ss || 1, elev = opts.elevation === undefined ? 15 : opts.elevation;
  boot(size * ss);
  const { scene, human } = S, frames = [], timings = {};
  let grid = null;
  const A = await load(opts.url, opts.lod || 0);
  timings.load = performance.now() - t0;
  scene.add(A.holder);
  try {
    const C = new THREE.Vector3(0, A.size.y / 2, 0), discR = Math.max(A.Rh * 1.45, A.R * 0.55);
    for (const yaw of opts.yaws || [0, 90, 180, 270]) {
      const t = performance.now();
      light('day', yaw, C, A.R, A.Rh, discR); orbit(yaw, elev, C, A.R);
      frames.push({ name: 'yaw' + yaw, dataUrl: snap() }); timings['yaw' + yaw] = performance.now() - t;
    }
    const lods = A.stats.lods;
    if (opts.lods && lods) {                                                             // the other levels, from the front, in the same framing
      for (const lv of lods.available) {
        if (lv === lods.shown) continue;
        showLod(A.root, lv); light('day', 0, C, A.R, A.Rh, discR); orbit(0, elev, C, A.R);
        frames.push({ name: 'lod' + lv, dataUrl: snap() });
      }
      showLod(A.root, lods.shown);
    }
    if (opts.scale) {                                                                    // asset | 1.75 m human | the model it is compared with
      const t = performance.now();
      let B = null;
      if (opts.besideUrl) {
        if (!besideCache || besideCache.url !== opts.besideUrl) {
          if (besideCache) dispose(besideCache.holder);
          besideCache = null; besideCache = Object.assign(await load(opts.besideUrl, 0), { url: opts.besideUrl });
        }
        B = besideCache;
      }
      const wa = A.size.x, wb = B ? B.size.x : 0, gap = Math.max(0.3, 0.1 * Math.max(wa, wb, HUMAN_H));
      const W = wa + gap + 2 * HUMAN_R + (B ? gap + wb : 0), xa = -W / 2 + wa / 2, xh = -W / 2 + wa + gap + HUMAN_R, xb = xh + HUMAN_R + gap + wb / 2;
      A.holder.position.x = xa; human.position.set(xh, HUMAN_H / 2, 0); scene.add(human);
      const hs = new THREE.Vector3(2 * HUMAN_R, HUMAN_H, 2 * HUMAN_R), pts = [...corners(xa, A.size), ...corners(xh, hs)];
      if (B) { B.holder.position.x = xb; scene.add(B.holder); pts.push(...corners(xb, B.size)); }
      const ub = new THREE.Box3().setFromPoints(pts), uc = ub.getCenter(new THREE.Vector3()), us = ub.getSize(new THREE.Vector3());
      const R = us.length() / 2, Rh = Math.hypot(us.x, us.z) / 2;
      const made = makeGrid(Math.max(us.x, us.z) * 1.5); grid = made.grid; grid.position.set(Math.round(uc.x / made.step) * made.step, 0.0015 * R, 0); scene.add(grid);
      light('day', SCALE_YAW, uc, R, Rh, Rh * 1.35); fitOrtho(pts, SCALE_YAW, SCALE_ELEV, R);
      frames.push({ name: 'scale', dataUrl: snap(), grid: made.step });
      scene.remove(human, grid); if (B) scene.remove(B.holder); A.holder.position.x = 0;
      A.stats.beside = B ? { bbox: B.size.toArray() } : null;
      timings.scale = performance.now() - t;
    }
    if (opts.night) {
      const t = performance.now();
      light('night', 0, C, A.R, A.Rh, discR); orbit(0, elev, C, A.R);
      frames.push({ name: 'night', dataUrl: snap() }); timings.night = performance.now() - t;
    }
  } finally {                                                                            // whatever happened, the stage is empty for the next asset
    scene.remove(A.holder, human); dispose(A.holder);
    if (besideCache) scene.remove(besideCache.holder);
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
    renderer.renderLists.dispose(); renderer.toneMapping = THREE.NoToneMapping;
  }
  timings.total = performance.now() - t0;
  return { frames, stats: A.stats, timings };
}

window.qc = {
  ready: true, render, DAY, NIGHT,                                                       // key, fill and fire can be changed from outside, for experiments (the skies are baked at the first render)
  gl() { boot(64); const g = renderer.getContext(), x = g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); },
};

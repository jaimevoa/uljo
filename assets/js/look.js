/* ULJO, look test (pass 99): the campsite on the little planet, rebuilt clean.
   Simple readable shapes (KayKit CC0 models, assets/look/), soft toon shading with a light rim, a dusk sky, a lake,
   thousands of blades of grass moving in the wind, a campfire that lights everything round it. No grain, no filter. */
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/GLTFLoader.js';

const canvas = document.querySelector('[data-look]');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, .1, 400);
const R = 10;                                                // the planet's radius
const UP = new THREE.Vector3(0, 1, 0);
const clock = new THREE.Clock();
const uTime = { value: 0 };

/* ---------- the palette (clean dusk) ---------- */
const C = {
  skyTop: new THREE.Color('#1d1f5e'), skyMid: new THREE.Color('#6b4fa3'), skyLow: new THREE.Color('#ff9d7a'), skyGlow: new THREE.Color('#ffd29a'),
  grass: new THREE.Color('#4f9a3c'), grassDeep: new THREE.Color('#2f6b35'), grassTip: new THREE.Color('#b9d86a'),
  path: new THREE.Color('#d9a86c'), water: new THREE.Color('#33c6d6'), waterDeep: new THREE.Color('#1b6f9e'),
  fire: new THREE.Color('#ff8a3a'), sun: new THREE.Color('#ffb48a'), ambientSky: new THREE.Color('#8a7fd6'), ambientGround: new THREE.Color('#5a3b52')
};

/* ---------- where things stand: a point on the planet from a spot on its top (x, z) ---------- */
function dirAt(x, z) { return new THREE.Vector3(x, Math.sqrt(Math.max(.01, R * R - x * x - z * z)), z).normalize(); }
function place(obj, x, z, yaw = 0, scale = 1, sink = 0) {
  const d = dirAt(x, z);
  obj.position.copy(d).multiplyScalar(R - sink);
  obj.quaternion.setFromUnitVectors(UP, d).multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));
  obj.scale.setScalar(scale);
  scene.add(obj);
  return obj;
}
const FIRE = dirAt(0, .4), LAKE = dirAt(-.5, 3.3), LAKE_R = 1.75 / R, HOUSE = dirAt(3.4, -2.6), CHAIR = dirAt(2.3, .9);
const PATH = [dirAt(0, .4), dirAt(1.2, -.6), dirAt(2.4, -1.5), dirAt(3.2, -2.1)];

/* ---------- toon shading: three soft steps and a light rim, for every model ---------- */
const ramp = (() => {
  const d = new Uint8Array([118, 118, 118, 255, 178, 178, 178, 255, 228, 228, 228, 255, 255, 255, 255, 255]);
  const t = new THREE.DataTexture(d, 4, 1, THREE.RGBAFormat); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t;
})();
function rim(mat, color = '#ffc9a8', power = 2.6, k = .55) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.rimC = { value: new THREE.Color(color) }; sh.uniforms.rimK = { value: k };
    sh.fragmentShader = 'uniform vec3 rimC; uniform float rimK;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
      `float rimF = pow(1. - clamp(dot(normalize(vViewPosition), -normal) * -1. , 0., 1.), ${power.toFixed(1)});
       outgoingLight += rimC * rimF * rimK;
       #include <opaque_fragment>`);
  };
  return mat;
}
function hoodie(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev && prev(sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      { vec3 cc = diffuseColor.rgb; float gr = cc.g - max(cc.r, cc.b);
        float l = dot(cc, vec3(.3, .59, .11));
        diffuseColor.rgb = mix(cc, vec3(l * .38 + .03), smoothstep(.01, .08, gr)); }`);
  };
  mat.needsUpdate = true;
}
function recolor(mat, hex) {                                 // the greens of a model become this colour (its light and shade kept)
  const prev = mat.onBeforeCompile, to = new THREE.Color(hex);
  mat.onBeforeCompile = (sh, r) => {
    prev && prev(sh, r);
    sh.uniforms.toC = { value: to };
    sh.fragmentShader = 'uniform vec3 toC;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      { vec3 cc = diffuseColor.rgb; float gr = cc.g - max(cc.r, cc.b); float l = max(cc.r, max(cc.g, cc.b));
        diffuseColor.rgb = mix(cc, toC * (l * 1.15 + .05), smoothstep(.01, .07, gr)); }`);
  };
  mat.needsUpdate = true;
}
function toon(src, opts = {}) {
  const m = new THREE.MeshToonMaterial({ color: opts.color || (src && src.color) || 0xffffff, map: src && src.map || null, gradientMap: ramp,
    vertexColors: !!opts.vertexColors, transparent: false });
  if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
  return rim(m, opts.rim, opts.rimPow, opts.rimK);
}
function toonify(root, opts = {}) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.material = Array.isArray(o.material) ? o.material.map((m) => toon(m, opts)) : toon(o.material, opts);
    o.castShadow = opts.cast !== false; o.receiveShadow = true;
  });
  return root;
}

/* ---------- the sky: a dusk gradient, a glow where the sun has gone, a few stars ---------- */
const sky = new THREE.Mesh(new THREE.SphereGeometry(200, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  uniforms: { top: { value: C.skyTop }, mid: { value: C.skyMid }, low: { value: C.skyLow }, glow: { value: C.skyGlow }, sunDir: { value: new THREE.Vector3(-.55, .08, -.83).normalize() }, time: uTime },
  vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: `varying vec3 vD; uniform vec3 top, mid, low, glow, sunDir; uniform float time;
    float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
    void main(){
      float y = vD.y;
      vec3 c = mix(low, mid, smoothstep(-.05, .35, y));
      c = mix(c, top, smoothstep(.3, .85, y));
      float s = max(0., dot(vD, sunDir));
      c += glow * (pow(s, 6.) * .55 + pow(s, 40.) * .6) * smoothstep(-.2, .3, 1. - y);
      vec3 q = floor(vD * 260.); float st = step(.9965, h(q)) * smoothstep(.25, .7, y);
      c += vec3(1., .95, .9) * st * (.55 + .45 * sin(time * 2. + h(q + 1.) * 40.));
      gl_FragColor = vec4(c, 1.);
      #include <colorspace_fragment>
    }`
}));
scene.add(sky);

/* ---------- light: a low warm sun behind, a sky that fills the shadows with violet, the fire ---------- */
scene.add(new THREE.HemisphereLight(C.ambientSky, C.ambientGround, 1.7));
const sun = new THREE.DirectionalLight(C.sun, 2.1);
sun.position.set(-14, 22, -10); sun.target.position.set(0, R, 0); scene.add(sun.target);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0004; sun.shadow.normalBias = .03; sun.shadow.radius = 4;
Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 60 });
scene.add(sun);
const fireLight = new THREE.PointLight(C.fire, 14, 9, 1.6);
fireLight.position.copy(FIRE).multiplyScalar(R + .7); fireLight.castShadow = true; fireLight.shadow.mapSize.set(512, 512); fireLight.shadow.bias = -.002;
scene.add(fireLight);

/* ---------- the planet: grass, a sandy path to the house, the lake's bed ---------- */
const planetGeo = new THREE.SphereGeometry(R, 160, 120);
{
  const pos = planetGeo.attributes.position, col = new Float32Array(pos.count * 3), v = new THREE.Vector3(), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const n = Math.sin(v.x * 9.1 + v.z * 4.3) * Math.sin(v.z * 7.7 - v.y * 5.2);       // gentle patches of lighter and deeper green
    c.copy(C.grass).lerp(C.grassDeep, .35 + .25 * n);
    let pd = 9;                                                                     // distance to the path (in planet units)
    for (let k = 0; k < PATH.length - 1; k++) pd = Math.min(pd, segDist(v, PATH[k], PATH[k + 1]) * R);
    pd = Math.min(pd, v.angleTo(FIRE) * R - .55);
    c.lerp(C.path, 1 - smooth(.42, .62, pd));
    const ld = v.angleTo(LAKE) / LAKE_R;
    if (ld < 1.15) c.lerp(new THREE.Color('#c9b07a'), 1 - smooth(.95, 1.15, ld));      // the sandy shore
    col.set([c.r, c.g, c.b], i * 3);
  }
  planetGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}
function smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function segDist(p, a, b) {                                                         // angular distance from p to the arc a–b (small arcs: flat enough)
  const ab = b.clone().sub(a), t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()));
  return p.angleTo(a.clone().addScaledVector(ab, t).normalize());
}
const planet = new THREE.Mesh(planetGeo, toon(null, { vertexColors: true, rim: '#9a8cff', rimK: .25 }));
planet.receiveShadow = true; scene.add(planet);

/* ---------- the lake: a shell just over the planet, cut to a round, deep in the middle, foam at the edge ---------- */
const lake = new THREE.Mesh(new THREE.SphereGeometry(R + .025, 160, 120), new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: { c: { value: LAKE }, r: { value: LAKE_R }, shallow: { value: C.water }, deep: { value: C.waterDeep }, sky: { value: C.skyLow }, time: uTime },
  vertexShader: 'varying vec3 vN; varying vec3 vW; void main(){ vN = normalize(position); vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: `varying vec3 vN; varying vec3 vW; uniform vec3 c, shallow, deep, sky; uniform float r, time;
    void main(){
      float d = acos(clamp(dot(vN, c), -1., 1.)) / r;
      float wob = .025 * sin(atan(vN.z - c.z, vN.x - c.x) * 7. + time * .8);
      if (d > 1. + wob) discard;
      vec3 col = mix(deep, shallow, smoothstep(.15, .95, d));
      vec3 V = normalize(cameraPosition - vW); float fr = pow(1. - max(0., dot(V, vN)), 3.);
      col = mix(col, sky, fr * .55);
      float ripple = smoothstep(.985, 1., sin(d * 34. - time * 1.6)) * .18 * (1. - d);
      col += ripple;
      float foam = smoothstep(.86 + wob, .97 + wob, d);
      col = mix(col, vec3(.95, .98, 1.), foam * .85);
      gl_FragColor = vec4(col, .93);
      #include <colorspace_fragment>
    }`
}));
lake.renderOrder = 1; scene.add(lake);

/* ---------- the grass: thousands of blades, bending in the wind, darker at the root ---------- */
function makeGrass(count) {
  const blade = new THREE.BufferGeometry();
  const W = .055, Hs = [0, .35, .7, 1];                       // four rows up the blade, narrowing to a point
  const vtx = [], uvs = [];
  Hs.forEach((h, i) => { const w = W * (1 - h) * (i === 3 ? 0 : 1); vtx.push(-w, h, 0, w, h, 0); uvs.push(0, h, 1, h); });
  const idx = []; for (let i = 0; i < 3; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  blade.setAttribute('position', new THREE.Float32BufferAttribute(vtx, 3)); blade.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); blade.setIndex(idx);
  const geo = new THREE.InstancedBufferGeometry().copy(blade); geo.instanceCount = 0;
  const dirs = [], info = [];
  const keep = (v) => v.y > Math.cos(1.05) && v.angleTo(LAKE) > LAKE_R * 1.08 && v.angleTo(FIRE) * R > .75 && v.angleTo(HOUSE) * R > 1.7 && v.angleTo(CHAIR) * R > .55
    && PATH.slice(0, -1).every((a, k) => segDist(v, a, PATH[k + 1]) * R > .5);
  const v = new THREE.Vector3();
  let n = 0, guard = 0;
  while (n < count && guard++ < count * 6) {
    v.set(Math.random() * 2 - 1, Math.random(), Math.random() * 2 - 1).normalize();
    if (!keep(v)) continue;
    dirs.push(v.x, v.y, v.z); info.push(Math.random() * Math.PI * 2, .5 + Math.random() * .6, Math.random()); n++;
  }
  geo.setAttribute('aDir', new THREE.InstancedBufferAttribute(new Float32Array(dirs), 3));
  geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(new Float32Array(info), 3));
  geo.instanceCount = n;
  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { time: uTime, root: { value: C.grassDeep }, mid: { value: C.grass }, tip: { value: C.grassTip }, fire: { value: FIRE }, fireC: { value: C.fire }, sunDir: { value: sun.position.clone().normalize() }, R: { value: R }, skyA: { value: C.ambientSky } },
    vertexShader: `attribute vec3 aDir; attribute vec3 aInfo; uniform float time, R; varying float vH; varying float vV; varying vec3 vDir;
      void main(){
        vec3 up = normalize(aDir); vec3 t = normalize(cross(up, abs(up.y) < .99 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))); vec3 b = cross(up, t);
        float a = aInfo.x; vec3 side = t * cos(a) + b * sin(a), fwd = cross(up, side);
        float h = position.y * aInfo.y * .42;
        float bend = position.y * position.y * (.16 * sin(time * 1.7 + dot(up, vec3(23., 11., 17.))) + .08 * sin(time * 3.1 + aInfo.z * 6.));
        vec3 p = up * (R - .02) + side * position.x + up * h + fwd * bend * aInfo.y;
        vH = position.y; vV = aInfo.z; vDir = up;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
      }`,
    fragmentShader: `varying float vH; varying float vV; varying vec3 vDir; uniform vec3 root, mid, tip, fire, fireC, sunDir, skyA;
      void main(){
        vec3 c = mix(root, mid, smoothstep(0., .45, vH)); c = mix(c, tip, smoothstep(.45, 1., vH) * (.6 + .4 * vV));
        float light = .62 + .38 * max(0., dot(vDir, sunDir));
        c *= light; c += skyA * .06;
        float fd = acos(clamp(dot(vDir, fire), -1., 1.)) * 10.;
        c += fireC * .55 * exp(-fd * fd * .35) * (.4 + .6 * vH);
        gl_FragColor = vec4(c, 1.);
        #include <colorspace_fragment>
      }`
  });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; scene.add(mesh);
  return mesh;
}
makeGrass(window.matchMedia('(pointer: coarse)').matches ? 22000 : 42000);

/* ---------- the campfire: a ring of stones, crossed logs, flames that move, sparks ---------- */
const flames = [];
{
  const g = new THREE.Group();
  const stoneM = toon(null, { color: '#8d8aa6' }), logM = toon(null, { color: '#7a4a2a' });
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * Math.PI * 2, s = new THREE.Mesh(new THREE.DodecahedronGeometry(.13 + Math.random() * .04, 0), stoneM);
    s.position.set(Math.cos(a) * .48, .06, Math.sin(a) * .48); s.rotation.set(Math.random(), Math.random(), Math.random()); s.scale.y = .7; s.castShadow = true; g.add(s);
  }
  for (let i = 0; i < 3; i++) {
    const l = new THREE.Mesh(new THREE.CylinderGeometry(.06, .07, .75, 7), logM);
    l.rotation.set(Math.PI / 2 - .35, i / 3 * Math.PI * 2, 0); l.position.y = .16; l.castShadow = true;
    const holder = new THREE.Group(); holder.rotation.y = i / 3 * Math.PI * 2; holder.add(l); g.add(holder);
  }
  const flameMat = (inner, outer, seed) => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { time: uTime, a: { value: new THREE.Color(inner) }, b: { value: new THREE.Color(outer) }, seed: { value: seed } },
    vertexShader: `varying vec2 vUv; uniform float time, seed; void main(){ vUv = uv; vec3 p = position;
      p.x += sin(time * 6. + seed + p.y * 5.) * .05 * p.y; p.z += cos(time * 5. + seed * 2. + p.y * 4.) * .04 * p.y;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`,
    fragmentShader: `varying vec2 vUv; uniform vec3 a, b; uniform float time, seed;
      void main(){ float y = vUv.y; float x = abs(vUv.x - .5) * 2.;
        float w = (1. - y) * (.75 + .25 * sin(time * 9. + seed + y * 8.));
        float m = smoothstep(w, w - .25, x) * smoothstep(1., .55, y);
        vec3 c = mix(a, b, smoothstep(.0, .8, y + x * .3));
        gl_FragColor = vec4(c * m, m);
        #include <colorspace_fragment>
      }`
  });
  [['#fff3b0', '#ff7a1a', .55, .0], ['#ffd36b', '#ff4d12', .78, 1.7], ['#ffe08a', '#ff6a1a', .45, 3.1]].forEach(([i, o, h, s], k) => {
    const f = new THREE.Mesh(new THREE.ConeGeometry(.2 - k * .03, h, 10, 4, true), flameMat(i, o, s));
    f.position.y = .12 + h / 2; f.rotation.y = k; f.renderOrder = 3; g.add(f); flames.push(f);
    const f2 = f.clone(); f2.rotation.y = k + Math.PI / 2; g.add(f2); flames.push(f2);
  });
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: radial('#ffb36a'), color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .55 }));
  glow.scale.set(2.6, 2.6, 1); glow.position.y = .45; glow.renderOrder = 2; g.add(glow); flames.push(glow);
  place(g, 0, .4);
}
function radial(color) {
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
  const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, color); gr.addColorStop(.35, color + '88'); gr.addColorStop(1, color + '00');
  x.fillStyle = gr; x.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
/* sparks rising from it */
const SPARKS = 40, sparkGeo = new THREE.BufferGeometry(), sparkP = new Float32Array(SPARKS * 3), sparkT = new Float32Array(SPARKS);
for (let i = 0; i < SPARKS; i++) sparkT[i] = Math.random() * 2;
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkP, 3));
const sparks = new THREE.Points(sparkGeo, new THREE.PointsMaterial({ color: '#ffb35c', size: .06, transparent: true, opacity: .9, blending: THREE.AdditiveBlending, depthWrite: false }));
scene.add(sparks);

/* ---------- the models ---------- */
const loader = new GLTFLoader();
const get = (n) => loader.loadAsync('assets/look/' + n + '.glb').then((g) => g);
const loadEl = document.querySelector('[data-load]');
let mixer = null;

Promise.all([
  'trees_A_large', 'trees_B_large', 'trees_A_medium', 'tree_single_A', 'tree_single_B', 'rock_single_A', 'rock_single_B', 'rock_single_C', 'rock_single_D',
  'building_home_A_red', 'armchair', 'cloud_big', 'cloud_small', 'waterlily_A', 'waterplant_A', 'barrel', 'resource_lumber', 'hooded'
].map((n) => get(n).then((g) => [n, g]).catch(() => [n, null]))).then((list) => {
  const M = Object.fromEntries(list);
  const copy = (n) => M[n] ? toonify(M[n].scene.clone(true)) : new THREE.Group();
  const tinted = (n, c) => { if (!M[n]) return new THREE.Group(); const g = toonify(M[n].scene.clone(true)); g.traverse((o) => { if (o.isMesh) recolor(o.material, c); }); return g; };

  // trees round the clearing, the big ones behind, the small ones near the edges
  const AUT = '#ffb062', GOLD = '#ffd27a';                  // autumn trees among the green ones, as in his world
  [['trees_A_large', -4.6, -2.2, .3, 2.4], ['trees_B_large', -5.7, .2, 1.2, 2.2, AUT], ['trees_A_medium', -4.7, 2.2, 2.1, 1.8], ['tree_single_A', -2.6, -3.6, .8, 2.2, GOLD],
   ['tree_single_B', .6, -4.4, 2.4, 2.3], ['trees_B_large', 6.1, -.5, 4, 2.2, AUT], ['tree_single_A', 5.6, -4.1, 1, 2.1], ['tree_single_B', 5.8, 1.6, .5, 1.6, GOLD],
   ['trees_A_medium', -1.9, -5.7, 1.4, 2.2, AUT], ['tree_single_B', 1.9, -5.9, 0, 2], ['trees_A_medium', 3.1, -5.6, 3, 2.1], ['tree_single_A', -3.3, -5.1, 2, 2, AUT]
  ].forEach(([n, x, z, y, s, tint]) => place(tint ? tinted(n, tint) : copy(n), x, z, y, s, .03));
  // rocks, here and there and by the lake
  [['rock_single_C', -2.4, 2.3, .4, 3.4], ['rock_single_B', 1.6, 3.1, 1.2, 3], ['rock_single_C', -3.6, 4.4, 2, 3.8], ['rock_single_D', 3.8, -.6, .2, 3],
   ['rock_single_B', -2.1, -1.9, 2.6, 2.6], ['rock_single_A', 2.6, 4.6, 1, 3.2], ['rock_single_D', -4.2, .2, 1.1, 3.4]].forEach(([n, x, z, y, s]) => place(copy(n), x, z, y, s, .04));
  // the house, its back to the trees, its door to the fire; a barrel and wood by its wall
  place(copy('building_home_A_red'), 3.4, -2.6, -.85, 2.6, .02);
  place(copy('barrel'), 4.75, -1.25, 0, 2.4); place(copy('barrel'), 5.05, -1.6, 1, 2.2); place(copy('resource_lumber'), 1.7, -3.4, .9, 2.1);
  // the armchair, turned to the fire
  { const ch = toonify(M.armchair ? M.armchair.scene.clone(true) : new THREE.Group()); ch.traverse((o) => { if (o.isMesh) o.material.color.set('#ffb27a'); }); place(ch, 2.2, .7, -1.78, .46); }
  // the lake's plants
  [['waterlily_A', -.9, 3.0, 0, 3.2], ['waterlily_A', .2, 3.9, 1.4, 2.6], ['waterlily_A', -1.3, 3.8, 2.1, 2.4], ['waterplant_A', -2.3, 3.6, 0, 3.2], ['waterplant_A', 1.2, 2.5, 2, 2.8]].forEach(([n, x, z, y, s]) => place(copy(n), x, z, y, s, -.01));

  // clouds drifting round, softly lit pink on the sun's side
  const cloudM = new THREE.MeshToonMaterial({ color: '#fff4f0', gradientMap: ramp, emissive: new THREE.Color('#ff9fb4'), emissiveIntensity: .32 });
  rim(cloudM, '#ffd2a6', 1.6, .9);
  const clouds = new THREE.Group(); scene.add(clouds);
  [[-2.55, 46, 6.5, 3.2], [-2.1, 52, 9.5, 2.4], [-1.05, 50, 8, 2.8], [-.75, 44, 4.8, 2.2], [.35, 48, 7.5, 3], [-2.95, 40, 3.6, 2], [-.35, 56, 11, 2.2]].forEach(([a, rr, y, sc], i) => {
    const c = (M[i % 2 ? 'cloud_small' : 'cloud_big'] || { scene: new THREE.Group() }).scene.clone(true);
    c.traverse((o) => { if (o.isMesh) { o.material = cloudM; o.castShadow = false; o.receiveShadow = false; } });
    c.position.set(Math.cos(a) * rr, y, Math.sin(a) * rr); c.scale.set(sc * 1.25, sc * .72, sc); c.rotation.y = -a;      // flatter: long soft banks, not balls
    clouds.add(c);
  });
  clouds.userData.spin = true; scene.userData.clouds = clouds;

  // him, hood up, sitting on the ground by the fire (no weapons)
  if (M.hooded) {
    const me = toonify(M.hooded.scene, { rim: '#ffd0a8', rimK: .7 });
    me.traverse((o) => { if (o.isMesh) hoodie(o.material); });      // his black hoodie, not the rogue's green
    me.traverse((o) => { if (o.isMesh && /^handslot/i.test(o.parent && o.parent.name || '')) o.visible = false; });      // the knives and crossbows it comes with
    place(me, .95, 1.1, -2.24, .5, -.02);
    mixer = new THREE.AnimationMixer(me);
    const clip = THREE.AnimationClip.findByName(M.hooded.animations, 'Sit_Floor_Idle') || M.hooded.animations[0];
    if (clip) mixer.clipAction(clip).play();
    // his guitar, leaning on him: a simple clean ten-string
    const gtr = guitar(); gtr.position.set(.18, .32, .12); gtr.rotation.set(.2, -.9, -1.05); me.add(gtr);
  }
  loadEl.classList.add('is-gone');
});

function guitar() {
  const g = new THREE.Group(), wood = toon(null, { color: '#c98a4b' }), dark = toon(null, { color: '#4a2b18' }), hole = new THREE.MeshBasicMaterial({ color: '#1a0f0a' });
  const body = new THREE.Mesh(new THREE.SphereGeometry(.22, 20, 14), wood); body.scale.set(1, 1.15, .42); g.add(body);
  const upper = new THREE.Mesh(new THREE.SphereGeometry(.15, 20, 14), wood); upper.scale.set(1, 1, .42); upper.position.y = .25; g.add(upper);
  const sh = new THREE.Mesh(new THREE.CircleGeometry(.055, 16), hole); sh.position.set(0, .12, .095); g.add(sh);
  const neck = new THREE.Mesh(new THREE.BoxGeometry(.06, .55, .035), dark); neck.position.y = .62; g.add(neck);
  const head = new THREE.Mesh(new THREE.BoxGeometry(.09, .14, .03), dark); head.position.y = .95; g.add(head);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return g;
}

/* ---------- the camera: the title screen's view, drag to look round ---------- */
const view = { yaw: .12, pitch: .2, dist: 12.5, tYaw: .12, tPitch: .2 };
const target = new THREE.Vector3(.8, R + .9, .1);
let drag = null;
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw: view.tYaw, pitch: view.tPitch }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { if (!drag) return; view.tYaw = drag.yaw - (e.clientX - drag.x) * .005; view.tPitch = Math.min(.95, Math.max(.06, drag.pitch + (e.clientY - drag.y) * .004)); });
canvas.addEventListener('pointerup', () => { drag = null; });
canvas.addEventListener('wheel', (e) => { view.dist = Math.min(26, Math.max(9, view.dist + e.deltaY * .01)); e.preventDefault(); }, { passive: false });

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h;
  camera.fov = w / h < 1 ? 52 : 38; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();

const sp = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  const dt = Math.min(.05, clock.getDelta()); uTime.value += dt; const t = uTime.value;
  view.yaw += (view.tYaw - view.yaw) * .08; view.pitch += (view.tPitch - view.pitch) * .08;
  const drift = Math.sin(t * .07) * .04;
  camera.position.set(Math.sin(view.yaw + drift) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw + drift) * Math.cos(view.pitch)).multiplyScalar(view.dist).add(target);
  camera.lookAt(target);
  fireLight.intensity = 13 + Math.sin(t * 11) * 1.4 + Math.sin(t * 23.7) * 1 + Math.sin(t * 5.3) * .9;
  // sparks: up from the fire, drifting, fading
  for (let i = 0; i < SPARKS; i++) {
    sparkT[i] += dt * (.6 + (i % 5) * .08); if (sparkT[i] > 2) sparkT[i] -= 2;
    const k = sparkT[i] / 2;
    sp.copy(FIRE).multiplyScalar(R + .25 + k * 2.2);
    sp.x += Math.sin(i * 12.9 + t * 1.3) * .25 * k; sp.z += Math.cos(i * 7.1 + t) * .25 * k;
    sparkP.set([sp.x, sp.y, sp.z], i * 3);
  }
  sparkGeo.attributes.position.needsUpdate = true;
  if (scene.userData.clouds) scene.userData.clouds.rotation.y = Math.sin(t * .02) * .06;
  if (mixer) mixer.update(dt);
  renderer.render(scene, camera);
});

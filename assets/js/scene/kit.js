/* The planet, rebuilt from separate pieces (scene-rebuild):
     terrain   public/models/terrain/terrain.glb   the ground, built in code from the land data (scripts/build_terrain.mjs)
     cabin     public/models/hero/cabin.glb        split out of the old fused model, placed by cabin.json
     props     public/models/<category>/<id>.glb   every tree, rock, bush, fern, flower, mushroom, stump, log: its own model,
                                                   instanced where scripts/build_scene.mjs says (public/models/scene.json)
   Nothing here knows about the game: world.js gives it the land (ground, lakeAt) and takes back meshes and a few knobs.

   SETTINGS at the top are the ones worth tweaking.                                                                      */
import * as THREE from 'three';
import { makeLoader, MODELS, loadTexture } from './loaders.js';

export const KIT = {
  lodNear: 6, lodMid: 13,            // metres from the focus (the camp, or the walker): LOD0 inside, LOD1, then LOD2
  lodEye: 7.5,                        // …and LOD0 also this near the point of the ground under the title camera (the foreground trees)
  smallLod: .34,                      // instances smaller than this (metres) always use the lightest level
  plantFar: 21,                       // plants further than this from the focus are not drawn (they are behind the planet)
  sway: { tree: .014, plant: .02 },   // wind: how far a tip moves, as a share of the asset's height
  lift: .11,                          // everything keeps this much of its own colour in any light (the old model did the same)
  contact: .5,                        // darkness of the soft shadow under big things
  tint: {                             // per-asset colour correction, so that 22 separately generated models sit in one palette
    tree_pine_dark_A: [.9, .97, .76], tree_pine_dark_B: [.84, .95, .74], tree_pine_dark_C: [.86, .96, .76],      // deep blue-green, not cyan, under the blue night light
    rock_boulder_A: [.7, .68, .7], rock_boulder_B: [1.02, .99, 1.16], rock_boulder_C: [1.02, .99, 1.16], rock_medium_A: [.98, .97, 1.12], rock_medium_B: [.98, .97, 1.12],
    stone_pond_A: [1.3, 1.24, 1.16], pebbles_A: [1.05, 1.0, 1.0], tree_conifer_warm_A: [.6, .47, .4], tree_conifer_warm_B: [.98, .9, .82], tree_conifer_warm_C: [.6, .42, .25],      // amber-brown in the firelight (they came back bright orange and yellow) log_fallen_A: [1.15, 1.0, .82],
  },
};

const V = (x, y, z) => new THREE.Vector3(x, y, z);
let rs = 1234567; const rnd = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; };

/* a small tiling noise picture (four different noises in its four channels): the ground's painted look comes from it */
function noiseTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  for (let ch = 0; ch < 4; ch++) {
    const oct = [[8, .6], [16, .28], [32, .12]].map(([p, w]) => { const g = new Float32Array(p * p); for (let i = 0; i < g.length; i++) g[i] = rnd(); return { p, w, g }; });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let v = 0;
      for (const { p, w, g } of oct) {
        const fx = x / size * p, fy = y / size * p, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const a = g[(y0 % p) * p + (x0 % p)], b = g[(y0 % p) * p + ((x0 + 1) % p)], c = g[((y0 + 1) % p) * p + (x0 % p)], d = g[((y0 + 1) % p) * p + ((x0 + 1) % p)];
        v += w * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
      data[(y * size + x) * 4 + ch] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

/* ---------- the ground ---------- */
function terrainMaterial(U) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .96, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uNoise: U.noise, uTime: U.time, uLift: U.lift, uFire: U.fire, uWater: U.water, uGround: U.ground, uHasGround: U.hasGround });
    sh.vertexShader = 'attribute vec4 aSplat; attribute vec2 aShore; varying vec4 vSplat; varying vec2 vShore; varying vec3 vWp;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSplat = aSplat; vShore = aShore; vWp = (modelMatrix * vec4(transformed, 1.)).xyz;');
    sh.fragmentShader = `varying vec4 vSplat; varying vec2 vShore; varying vec3 vWp; uniform sampler2D uNoise, uGround; uniform float uTime, uLift, uWater, uHasGround; uniform vec4 uFire;
      /* scene-rebuild pass 2: the old ground's own paint, baked into one map (scripts/bake_ground.mjs): u round the planet, v from +X to -X — the land grid's mapping, so the camp sits on its equator. Sampled with continuous derivatives across the u seam. */
      vec4 groundPaint(vec3 d) { float u = (atan(d.z, d.y) + 3.14159265) / 6.2831853, v = acos(clamp(d.x, -1., 1.)) / 3.14159265; float u2 = fract(u + .5) - .5;
        vec2 dx = vec2(dFdx(u), dFdx(v)), dy = vec2(dFdy(u), dFdy(v)), dx2 = vec2(dFdx(u2), dFdx(v)), dy2 = vec2(dFdy(u2), dFdy(v));
        if (dot(dx2, dx2) + dot(dy2, dy2) < dot(dx, dx) + dot(dy, dy)) { dx = dx2; dy = dy2; }
        return textureGrad(uGround, vec2(u, v), dx, dy); }
      vec4 triN(vec3 p) { vec3 n = abs(normalize(vWp)); n *= n; n /= (n.x + n.y + n.z); return texture2D(uNoise, p.yz) * n.x + texture2D(uNoise, p.zx) * n.y + texture2D(uNoise, p.xy) * n.z; }
      float caust(vec2 p, float t) { vec2 q = p; float c = 0.; for (int i = 0; i < 3; i++) { float f = float(i) + 1.; q = p * (1.3 + .5 * f) + vec2(cos(t * .6 + q.y * 1.7 + f), sin(t * .5 + q.x * 1.9 - f)) * .55; c += 1. / (.35 + 14. * abs(sin(q.x * 3.1) * sin(q.y * 3.1))); } return c / 3.; }
      vec4 tA, tB; float tWet, tBed;\n` + sh.fragmentShader
      .replace('#include <map_fragment>', `
        tA = triN(vWp * .11); tB = triN(vWp * .47 + 3.7);
        float fine = triN(vWp * 1.9).g;
        float wd = vSplat.r, wg = vSplat.g, wr = vSplat.b;
        wg = smoothstep(.3, .7, wg + (tB.r - .5) * .55);                       // the lawn's edge is a painted edge, not a blur
        wr = smoothstep(.3, .7, wr + (tB.g - .5) * .6);
        wd = max(wd, (1. - wg) * (1. - wr));
        vec3 grassC = mix(vec3(.026, .052, .030), vec3(.060, .100, .034), tA.r) * (.8 + .5 * tB.b);
        vec3 dirtC = mix(vec3(.070, .046, .030), vec3(.150, .100, .058), tA.g) * (.75 + .5 * fine);
        vec3 rockC = mix(vec3(.105, .098, .140), vec3(.215, .200, .265), tA.b) * (.72 + .56 * tB.a);
        rockC *= 1. - .45 * smoothstep(.04, .0, abs(tB.r - .5)) * smoothstep(.2, .6, tA.a);     // cracks
        rockC = mix(rockC, vec3(.070, .095, .040), smoothstep(.62, .8, tA.r) * smoothstep(.35, .6, vSplat.g + tB.b * .3) * .7);      // moss creeps over stone where the lawn is near
        vec3 c = (dirtC * wd + grassC * wg + rockC * wr) / max(.001, wd + wg + wr);
        tBed = smoothstep(-.02, .1, vShore.x); tWet = vSplat.a;
        c *= 1. - .5 * tWet * (1. - tBed);                                      // the bank is damp toward the water
        vec3 bedC = mix(vec3(.050, .085, .090), vec3(.150, .190, .160), tB.g) * (.7 + .6 * fine);      // sand and small stones under the water
        float depth = vShore.y;
        bedC *= mix(1., .32, smoothstep(.0, .7, depth));
        float ca = caust(vWp.xz * 1.6, uTime) * smoothstep(.02, .18, depth) * (1. - smoothstep(.25, .75, depth));
        bedC += vec3(.25, .62, .7) * ca * .26 * uWater;
        c = mix(c, bedC, tBed);
        if (uHasGround > .5) {                                                  // the painted ground; the lake bed and its light patterns stay as above
          vec3 gp = groundPaint(normalize(vWp)).rgb;
          gp *= .9 + .22 * fine * (1. - tBed);                                  // a faint fine grain over the paint: crisp up close
          c = mix(gp, c, tBed * .55);
          c += vec3(.25, .62, .7) * ca * .2 * uWater * tBed;
        }
        diffuseColor.rgb *= c;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 bump = (vec3(tB.r, tB.g, tB.b) - .5) * (.55 * vSplat.b + .3 * vSplat.r) * (1. - tBed) * (1. - .7 * uHasGround); normal = normalize(normal + bump); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * uLift;`);
  };
  return m;
}

/* ---------- every other model: wind, its own light, its glow ---------- */
/* pass 3: the forest's light on a walk — warm light thrown up each trunk from its foot (as if lamps in the moss were aimed
   at the trees), stronger near him, and a cool moon rim along every edge. U.walk fades it in only on a walk, so the title
   view is untouched. */
const WALK_GLSL = `
  { float wnear = 1. - smoothstep(2.2, 11., distance(vWq, uMe));
    float wup = 1. - vUp; float wpool = wup * wup * wup;
    float wvar = .62 + .38 * sin(vPh * 3.7);
    vec3 wwarm = mix(vec3(1., .52, .22), vec3(1., .78, .5), fract(vPh * .37));
    float wfr = pow(1. - clamp(abs(dot(normal, normalize(vViewPosition))), 0., 1.), 3.);
    totalEmissiveRadiance += uWalk * (diffuseColor.rgb * wwarm * wpool * wvar * (.3 + 1.05 * wnear) * uUpK + vec3(.5, .66, 1.) * wfr * (.05 + .13 * wnear) * (.35 + .65 * vUp)); }`;
const UPK = { tree: 1.25, plant: .7, rock: .45, glowcap: .6, glowpetal: .6 };

function patchProp(mat, U, { kind, glow = 0, height = 1, sway = 0 }) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTime: U.time, uLift: U.lift, uPulse: U.pulse, uSway: { value: sway * height }, uH: { value: height }, uGlowK: { value: glow }, uWalk: U.walk, uMe: U.me, uUpK: { value: UPK[kind] ?? .45 } });
    sh.vertexShader = 'uniform float uTime, uSway, uH;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = dot(instanceMatrix[3].xyz, vec3(1.7, 2.3, 3.1));
      #else
        float ph = 0.;
      #endif
      { float hk = clamp(position.y / uH, 0., 1.); hk *= hk;
        transformed.x += (sin(uTime * 1.15 + ph) + .45 * sin(uTime * 2.7 + ph * 1.9)) * uSway * hk;
        transformed.z += (cos(uTime * .9 + ph * 1.3) + .4 * sin(uTime * 2.3 + ph * .7)) * uSway * hk * .7; }
      vUp = clamp(position.y / uH, 0., 1.); vPh = ph;
      #ifdef USE_INSTANCING
        vWq = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;
      #else
        vWq = (modelMatrix * vec4(transformed, 1.)).xyz;
      #endif`);
    sh.fragmentShader = 'uniform float uTime, uLift, uGlowK, uPulse, uWalk, uUpK;\nuniform vec3 uMe;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${WALK_GLSL}
      { vec3 bc = diffuseColor.rgb; float mk = ${kind === 'glowcap' ? 'smoothstep(.02, .22, max(bc.g, bc.b) - bc.r) + smoothstep(.55, .9, min(bc.r, min(bc.g, bc.b)))' : kind === 'glowpetal' ? 'smoothstep(.03, .2, bc.b - bc.r) * smoothstep(.25, .6, bc.b)' : '0.'};
        totalEmissiveRadiance += bc * (uLift + uGlowK * mk * uPulse); }`);
  };
  mat.customProgramCacheKey = () => 'prop:' + kind + ':' + (sway > 0);
}

export async function buildKit({ renderer, scene, ground, lakeAt, R, lite = false, time, glow, focus, onProgress }) {
  const loader = makeLoader(renderer);
  const U = { time, lift: { value: KIT.lift }, pulse: { value: 1 }, fire: { value: new THREE.Vector4(0, R, 0, 0) }, water: { value: 1 }, walk: { value: 0 }, me: { value: new THREE.Vector3(0, R, 0) }, noise: { value: noiseTexture() }, ground: { value: null }, hasGround: { value: 0 } };
  const kit = { U, parts: [], obstacles: [], sets: [], lib: {}, cabin: null, terrain: null, anchors: {}, info: {} };
  let got = 0, all = 3; const tick = (x) => { got++; if (onProgress) onProgress(got / all); return x; };
  const model = (rel) => loader.loadAsync(MODELS + rel).then(tick);
  const json = (rel) => fetch(MODELS + rel).then((r) => { if (!r.ok) throw new Error(rel + ' ' + r.status); return r.json(); });

  /* the ground */
  const [terrainFile, plan, cabinInfo, groundTex] = await Promise.all([model('terrain/terrain.glb'), json('scene.json'), json('hero/cabin.json').catch(() => null),
    loadTexture(renderer, lite ? 'terrain/ground_albedo_2k.ktx2' : 'terrain/ground_albedo.ktx2').catch(() => null)]);
  if (groundTex) {
    groundTex.colorSpace = THREE.SRGBColorSpace; groundTex.wrapS = THREE.RepeatWrapping; groundTex.wrapT = THREE.ClampToEdgeWrapping;
    groundTex.anisotropy = lite ? 4 : 8; groundTex.needsUpdate = true; U.ground.value = groundTex; U.hasGround.value = 1;
  } else U.ground.value = U.noise.value;
  {
    let pick = null; terrainFile.scene.traverse((o) => { if (o.isMesh && (!pick || o.name === (lite ? 'LOD1' : 'LOD0'))) pick = o; });
    const g = pick.geometry;
    g.setAttribute('aSplat', g.getAttribute('color')); g.deleteAttribute('color');
    g.setAttribute('aShore', g.getAttribute('_shore')); g.deleteAttribute('_shore');
    g.computeBoundingSphere(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, terrainMaterial(U)); m.name = 'terrain'; m.receiveShadow = true; m.castShadow = true; m.matrixAutoUpdate = false;
    scene.add(m); kit.terrain = m; kit.parts.push(m);
  }

  /* the cabin */
  if (cabinInfo) {
    try {
      const file = await model('hero/cabin.glb'), cab = file.scene;
      cab.position.fromArray(cabinInfo.position); cab.quaternion.fromArray(cabinInfo.quaternion); cab.updateMatrixWorld(true);
      cab.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true; o.geometry.computeBoundingSphere();
        const mt = o.material; mt.envMapIntensity = .5;
        if (/window/i.test(mt.name)) { kit.windows = mt; mt.emissiveIntensity = 3.3; mt.toneMapped = true; }
        else { mt.onBeforeCompile = (sh) => { sh.uniforms.uLift = U.lift; sh.fragmentShader = 'uniform float uLift;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * uLift;'); }; }
        /* a world-space copy for clicks (the game's ray tests are not recursive) */
        const hit = new THREE.Mesh(o.geometry, mt); hit.matrixAutoUpdate = false; o.updateWorldMatrix(true, false); hit.matrix.copy(o.matrixWorld); hit.matrixWorld.copy(o.matrixWorld); hit.visible = false; hit.userData.cabin = true;
        kit.parts.push(hit);
      });
      scene.add(cab); kit.cabin = cab; kit.cabinInfo = cabinInfo;
    } catch (e) { console.warn('cabin', e); }
  }

  /* scene-rebuild pass 2: the camp's OLD firs, lifted out of the old model with their painted texture, standing exactly
     where they stood (world coordinates; scripts/extract_old_firs.py). Lit the way the old model was. */
  const [oldFile, oldInfo] = await Promise.all([model('trees/old_firs_camp.glb').catch(() => null), json('trees/old_firs.json').catch(() => null)]);
  if (oldFile) {
    oldFile.scene.updateMatrixWorld(true);
    oldFile.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true; o.geometry.computeBoundingSphere();
      const mt = o.material; mt.metalness = 0; mt.roughness = .9; mt.envMapIntensity = .5; if (mt.normalScale) mt.normalScale.set(.45, .45); if (mt.map) mt.map.anisotropy = lite ? 4 : 8;
      if (!mt.userData.lit) { mt.userData.lit = true; mt.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, { uLift: U.lift, uWalk: U.walk, uMe: U.me, uUpK: { value: UPK.tree }, uR: { value: R } });
        sh.vertexShader = 'uniform float uR;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
          vWq = (modelMatrix * vec4(transformed, 1.)).xyz; vUp = clamp((length(vWq) - uR - .15) / 4.2, 0., 1.); vPh = dot(floor(normalize(vWq) * 9.), vec3(1.7, 2.3, 3.1));`);
        sh.fragmentShader = 'uniform float uLift, uWalk, uUpK;\nuniform vec3 uMe;\nvarying float vUp, vPh;\nvarying vec3 vWq;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * uLift;' + WALK_GLSL); };
        mt.customProgramCacheKey = () => 'oldfir'; }
      kit.parts.push(o);
    });
    scene.add(oldFile.scene); kit.oldFirs = oldFile.scene;
    const list = oldInfo && (oldInfo.camp || oldInfo.trees) || [];
    list.forEach((t) => { if (t.dir) kit.obstacles.push({ dir: V(t.dir[0], t.dir[1], t.dir[2]).normalize(), rad: Math.max(.18, (t.trunk_radius_m || .2) * 1.3) }); });
  }

  /* the props */
  const ids = Object.keys(plan.instances); all += ids.length;
  const files = await Promise.all(ids.map((id) => model(plan.assets[id].file).catch((e) => { console.warn('prop', id, e); return null; })));
  const o3 = new THREE.Object3D(), up = V(0, 1, 0), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), col = new THREE.Color();
  const contact = [];
  ids.forEach((id, n) => {
    const file = files[n]; if (!file) return;
    const A = plan.assets[id], list = plan.instances[id], lods = [];
    file.scene.traverse((o) => { if (o.isMesh) { const k = /LOD(\d)/.exec(o.name) || /LOD(\d)/.exec(o.parent ? o.parent.name : ''); lods[k ? +k[1] : 0] = o; } });
    const src = lods.find(Boolean); if (!src) return;
    const mat = src.material, kind = A.kind, glowKind = id.startsWith('mushrooms') ? 'glowcap' : id.startsWith('flowers') ? 'glowpetal' : kind;
    /* scene-rebuild pass 2: they looked like plastic — the generated roughness maps are glossy in places, and the sky's
       reflection sat on every leaf. Matte everywhere, little reflection, more of the surface's relief. */
    mat.roughnessMap = null; mat.roughness = .94; mat.envMapIntensity = .16; if (mat.normalScale) mat.normalScale.set(1.25, 1.25);
    if (mat.map) mat.map.anisotropy = lite ? 2 : 8;
    const tint = KIT.tint[id]; if (tint) mat.color.setRGB(tint[0], tint[1], tint[2]);
    patchProp(mat, U, { kind: glowKind, glow: A.glow || 0, height: A.size[1], sway: kind === 'tree' ? KIT.sway.tree : kind === 'plant' ? KIT.sway.plant : 0 });
    const geos = [0, 1, 2].map((k) => (lods[k] || lods[k - 1] || lods[k - 2] || src).geometry);
    const cast = kind !== 'plant' && !id.startsWith('stone_') && !id.startsWith('pebbles');
    const meshes = geos.map((g, k) => {
      if (k > 0 && g === geos[k - 1]) return null;
      const im = new THREE.InstancedMesh(g, mat, list.length); im.count = 0; im.frustumCulled = false; im.name = id + ':LOD' + k;
      im.castShadow = cast && k < 1; im.userData.cast = im.castShadow; im.receiveShadow = true; im.matrixAutoUpdate = false; scene.add(im); return im;
    });
    const items = list.map(([dx, dy, dz, yaw, s, sink]) => {
      const dir = V(dx, dy, dz).normalize(), r = ground(dir) - sink;
      q0.setFromUnitVectors(up, dir); q1.setFromAxisAngle(up, yaw); o3.quaternion.copy(q0).multiply(q1); o3.position.copy(dir).multiplyScalar(r); o3.scale.setScalar(s); o3.updateMatrix();
      const b = .9 + rnd() * .2, w = (rnd() - .5) * .08;
      const it = { dir, m: o3.matrix.clone(), c: new THREE.Color(b * (1 + w), b, b * (1 - w)), size: Math.max(A.size[0], A.size[1], A.size[2]) * s };
      const foot = Math.max(A.size[0], A.size[2]) * s * .5;
      if (A.collide > 0) kit.obstacles.push({ dir, rad: Math.max(.16, foot * A.collide * (kind === 'tree' ? .28 : 1)) });
      if (lakeAt(dir) < -.05 && (kind === 'tree' || kind === 'rock' && foot > .2 || kind === 'prop' || id.startsWith('bush'))) contact.push({ dir, r: (kind === 'tree' ? foot * .55 : foot * 1.25) });
      return it;
    });
    kit.lib[id] = { geos, mat, size: A.size };
    kit.sets.push({ id, kind, meshes, items, lodCount: geos.filter((g, k) => k === 0 || g !== geos[k - 1]).length });
  });
  kit.anchors = plan.anchors || {};

  /* soft dark discs under big things, so nothing floats */
  if (contact.length) {
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 2, 32, 32, 32);
    gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(.45, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c), geo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: 0x02030a, transparent: true, opacity: KIT.contact, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false });
    const im = new THREE.InstancedMesh(geo, mat, contact.length); im.frustumCulled = false; im.renderOrder = 1; im.matrixAutoUpdate = false;
    contact.forEach((o, i) => { q0.setFromUnitVectors(up, o.dir); o3.quaternion.copy(q0); o3.position.copy(o.dir).multiplyScalar(ground(o.dir) + .03); o3.scale.set(o.r, 1, o.r); o3.updateMatrix(); im.setMatrixAt(i, o3.matrix); });
    scene.add(im); kit.contact = im;
  }

  /* which level of detail each instance is drawn at: by how far it is from where the eye is looking (the camp, or the walker) */
  let last = null, lastBias = -1, lastEye = false;
  kit.focus = (dir, bias = 0, force = false, eye = null) => {
    if (!force && last && bias === lastBias && !!eye === lastEye && last.angleTo(dir) * R < 2.5) return false;
    last = (last || V(0, 1, 0)).copy(dir); lastBias = bias; lastEye = !!eye; let tris = 0, shown = 0;
    for (const set of kit.sets) {
      const n = [0, 0, 0];
      for (const it of set.items) {
        const d = it.dir.angleTo(dir) * R, de = eye ? it.dir.angleTo(eye) * R : 1e9;
        if (set.kind === 'plant' && d > KIT.plantFar && de > KIT.plantFar) continue;
        if (eye) { const c = it.dir.dot(eye); if (c < (set.kind === 'tree' ? -.42 : 0)) continue; }      // behind the planet, seen from the title camera
        let k = d < KIT.lodNear || de < KIT.lodEye ? 0 : d < KIT.lodMid || de < KIT.lodMid ? 1 : 2; if (it.size < KIT.smallLod) k = 2; else if (it.size < .7 && k === 0 && set.kind !== 'tree') k = d < 6 ? 0 : 1;
        k = Math.min(2, k + bias); while (k > 0 && !set.meshes[k]) k--;
        const im = set.meshes[k]; im.setMatrixAt(n[k], it.m); im.setColorAt(n[k], it.c); n[k]++;
      }
      set.meshes.forEach((im, k) => { if (!im) return; im.count = n[k]; im.visible = n[k] > 0; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; tris += n[k] * (im.geometry.index ? im.geometry.index.count : im.geometry.attributes.position.count) / 3; shown += n[k]; });
    }
    kit.info = { instances: shown, triangles: Math.round(tris), terrain: kit.terrain.geometry.index.count / 3 };
    return true;
  };
  /* scene-rebuild pass 2: the campfire made of real wood and stones — split logs leaning in a cone over a star of
     logs, charred toward the middle, inside a ring of stones. Built from the generated log and rock models, in the
     frame of `group` (world.js's fire: +Y up, origin on the ground under the flames). Returns false if they are missing. */
  kit.campfire = (group) => {
    const W = kit.lib.log_seat_A, S = [kit.lib.rock_medium_A, kit.lib.rock_medium_B, kit.lib.stone_pond_A].filter(Boolean);
    if (!W || !S.length) return false;
    let fs = 77; const fr = () => { fs = (fs * 16807) % 2147483647; return fs / 2147483647; };
    const Y = V(0, 1, 0), o = new THREE.Object3D(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), col = new THREE.Color();
    const logs = [];                                   // [from, to, diameter, char]
    for (let i = 0; i < 5; i++) {                      // the cone
      const a = i / 5 * 6.2832 + .35 + (fr() - .5) * .3, r0 = .25 + fr() * .04;
      logs.push([V(Math.cos(a) * r0, .01, Math.sin(a) * r0), V(Math.cos(a + .5) * .035, .29 + fr() * .04, Math.sin(a + .5) * .035), .095 + fr() * .02, .5]);
    }
    for (let i = 0; i < 4; i++) {                      // the star under it
      const a = i / 4 * 6.2832 + .1 + (fr() - .5) * .2, r0 = .38;
      logs.push([V(Math.cos(a) * r0, .04, Math.sin(a) * r0), V(Math.cos(a) * .05, .065, Math.sin(a) * .05), .11 + fr() * .02, .38]);
    }
    const lw = Math.max(W.size[0], W.size[2]), lh = W.size[1];
    const li = new THREE.InstancedMesh(W.geos[0], W.mat, logs.length);
    logs.forEach(([a, b, dia, ch], i) => {
      const dir = b.clone().sub(a), len = dir.length(); dir.normalize();
      qa.setFromUnitVectors(Y, dir); qb.setFromAxisAngle(Y, fr() * 6.2832);
      o.position.copy(a); o.quaternion.copy(qa).multiply(qb); o.scale.set(dia / lw, len / lh, dia / lw); o.updateMatrix();
      li.setMatrixAt(i, o.matrix); col.setRGB(ch * 1.05, ch * .95, ch * .9); li.setColorAt(i, col);
    });
    li.castShadow = true; li.receiveShadow = true; group.add(li);
    const N = 11, si = S.map((m) => new THREE.InstancedMesh(m.geos[0], m.mat, N)), cnt = S.map(() => 0);
    for (let i = 0; i < N; i++) {
      const k = i % S.length, m = S[k], a = i / N * 6.2832 + (fr() - .5) * .18, r0 = .5 + (fr() - .5) * .05, w = .17 + fr() * .07;
      const sw = w / Math.max(m.size[0], m.size[2]), sh = Math.min(sw, .13 / m.size[1]);
      o.position.set(Math.cos(a) * r0, -.03, Math.sin(a) * r0); o.quaternion.setFromAxisAngle(Y, fr() * 6.2832); o.scale.set(sw, sh, sw); o.updateMatrix();
      si[k].setMatrixAt(cnt[k], o.matrix); const v = .62 + fr() * .2; col.setRGB(v, v * .97, v * .95); si[k].setColorAt(cnt[k], col); cnt[k]++;
    }
    si.forEach((im, k) => { im.count = cnt[k]; im.castShadow = true; im.receiveShadow = true; group.add(im); });
    return true;
  };
  /* the instanced models cast shadows only when asked (world.js keeps them out of the fire's six-sided shadow pass) */
  kit.cast = (on) => { if (kit.casting === on) return; kit.casting = on; for (const set of kit.sets) for (const im of set.meshes) if (im && im.userData.cast) im.castShadow = on; };
  kit.focus(focus || V(0, 1, 0), lite ? 1 : 0, true);
  return kit;
}

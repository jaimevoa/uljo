/* What makes the rebuilt scene alive (scene-rebuild): the water, the moon, pollen in the firelight, chimney smoke, the light
   spilling from the cabin's windows, the portal's surface — and the scene answering the pointer and the menu.
   world.js owns the frame loop and calls update(); nothing here reads the DOM except react() callers in main.js.

   LIFE is the list of knobs.                                                                                            */
import * as THREE from 'three';

export const LIFE = {
  water: { deep: [.012, .05, .062], shallow: [.07, .2, .19], shoreGlow: .12, foam: .28, clear: .14, swell: .011, mirror: .5 },      // pass 6: a real pond's colour — dark teal-green, clear at the edge so the bed and stones show (it was glowing cyan)      // mirror: how much of the sky it shows when seen from low (1 = a real mirror, which hides its own colour)
  ripple: { speed: 1.25, life: 3.4, gap: .42 },             // rings from the pointer: metres/second, seconds, metres moved between two rings
  cursor: { radius: 1.15, hold: 1.4 },                      // grass leans away within this many metres; seconds the push lasts after the pointer stops
  pollen: 44, chimney: 14, dippers: 2,                      // counts: glowing motes, smoke puffs, fireflies that touch the pond
  moon: { dir: [.061, .026, -.998], size: 4.0, glow: .5 },     // where it stands in the title picture (a thin crescent by the last of the sunset)
  intro: { seconds: 3.6, back: 0, up: 0 },                  // pass 6: no glide in at the opening (it read as a zoom bug)                // the camera glides in from this far behind and above while the picture comes out of the dark
  breathe: { pos: .03, rot: .0014, period: 11 },             // the idle drift of the camera
  tilt: { yaw: .016, pitch: .010 },
  orbit: { yaw: .045, pitch: .02, drift: .022, period: 19 },   // pass 3: the eye swings round the camp (radians): with the pointer, and slowly by itself                          // how much the camera turns toward the pointer (radians at the edge of the screen)
  react: { seconds: 1.5, fire: .9, windows: .8, swirl: 4 },  // menu hover: how strongly the fire flares, the windows pulse, the fireflies speed up
};

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/* ---------- the water ---------- */
export function makeWater({ time, noise, reflTexture, texMat, FIRE }) {
  const W = LIFE.water;
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
    uniforms: { time, tRefl: { value: reflTexture }, texMat: { value: texMat }, refl: { value: 0 }, look: { value: 0 }, uFire: { value: FIRE }, uSun: { value: V(0, .3, -1) }, uFlick: { value: 1 },
      uNoise: noise, uMoon: { value: V(...LIFE.moon.dir).normalize() }, uCabin: { value: new THREE.Vector4(0, 0, 0, 0) }, uStone: { value: new THREE.Vector4(0, 0, 0, 0) },
      uRip: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, -99)) },
      uDeep: { value: V(...W.deep) }, uShallow: { value: V(...W.shallow) }, uK: { value: new THREE.Vector4(W.shoreGlow, W.foam, W.clear, W.swell) }, uMirror: { value: W.mirror } },
    vertexShader: `attribute float aIn; varying vec2 vUv; varying vec3 vW; varying vec4 vP; varying float vIn; uniform mat4 texMat; uniform float time; uniform vec4 uK;
      void main(){ vUv = uv; vIn = aIn; vec3 n = normalize(position);
        float sw = (sin(position.x * 2.1 + position.z * 1.3 + time * .9) + .6 * sin(position.z * 3.3 - position.x * .7 - time * 1.3)) * uK.w * smoothstep(.05, .7, aIn);      // a slow swell, still at the shore
        vec3 p = position + n * sw; vW = p; vP = texMat * vec4(p, 1.); gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`,
    fragmentShader: `varying vec2 vUv; varying vec3 vW; varying vec4 vP; varying float vIn;
      uniform sampler2D tRefl, uNoise; uniform float time, refl, look, uFlick; uniform vec3 uFire, uSun, uMoon, uDeep, uShallow; uniform vec4 uCabin, uStone, uK; uniform vec4 uRip[8]; uniform float uMirror;
      float hash(vec3 p) { p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main(){
        vec3 n = normalize(vW), v = normalize(cameraPosition - vW);
        vec3 t1 = normalize(cross(n, vec3(.3, .1, .9))), t2 = cross(n, t1);
        vec2 p = vec2(dot(vW, t1), dot(vW, t2));
        float calm = 1. - .8 * look;                         // it stills where he looks into it
        /* two layers of ripples sliding over each other, and a fine shimmer */
        vec4 n1 = texture2D(uNoise, p * .19 + vec2(.017, .011) * time), n2 = texture2D(uNoise, p * .43 - vec2(.013, -.023) * time);
        vec2 gr = ((n1.rg - n1.ba) + (n2.gb - n2.ar) * .7) * .2 * calm;
        float a3 = p.x * 11. + p.y * 9. + time * 2.1; gr += vec2(11., 9.) * cos(a3) * .14 * .012 * calm;
        /* rings: from the pointer, from a firefly touching down */
        float ring = 0.;
        for (int i = 0; i < 8; i++) {
          vec4 r = uRip[i]; float age = time - r.w; if (age < 0. || age > 3.4) continue;
          vec3 dv = vW - r.xyz; float d = length(dv), x = d - age * 1.25;
          float env = exp(-x * x * 10.) * (1. - age / 3.4) / (1. + d * .7);
          gr += vec2(dot(dv, t1), dot(dv, t2)) / max(d, 1e-3) * cos(x * 15.) * env * .6; ring += env;
        }
        /* the water lapping round the stepping stone */
        float lap = 0.;
        if (uStone.w > 0.) { vec3 dv = vW - uStone.xyz; float d = length(dv), x = d - uStone.w; lap = exp(-max(x, 0.) * 5.) * step(-.02, x);
          gr += vec2(dot(dv, t1), dot(dv, t2)) / max(d, 1e-3) * sin(x * 26. - time * 3.) * lap * .2; }
        vec3 nw = normalize(n - t1 * gr.x - t2 * gr.y);
        float fr = pow(1. - clamp(dot(nw, v), 0., 1.), 3.);
        vec3 rd = reflect(-v, nw), sun = normalize(uSun);
        /* what it mirrors: the dusk, a few stars, the moon; the fire's long glint; the cabin's windows */
        vec3 sky = mix(vec3(.012, .016, .03), vec3(.16, .08, .14), pow(clamp(.5 + .5 * dot(rd, sun), 0., 1.), 3.));      // pass 6: a night sky's reflection, not blue
        float st = step(.9965, hash(floor(rd * 70.))) * (.6 + .4 * sin(time * 2.3 + rd.x * 40.)); sky += vec3(.7, .8, 1.) * st * .55 * calm;
        float mo = max(dot(rd, uMoon), 0.); sky += vec3(.75, .85, 1.) * (pow(mo, 900.) * 3.5 + pow(mo, 60.) * .22);
        vec3 col = mix(sky, texture2DProj(tRefl, vP + vec4(gr * .9, 0., 0.) * vP.w).rgb, refl);
        vec3 toF = uFire - vW; float dF = length(toF); toF /= dF;
        float sF = pow(max(dot(nw, normalize(toF + v)), 0.), 150.) * 26. / (1. + dF * dF * .05) * uFlick * (1. - look);
        float sS = pow(max(dot(nw, normalize(sun + v)), 0.), 260.) * 7. * (1. - look);
        vec3 toC = uCabin.xyz - vW; float dC = length(toC); toC /= max(dC, 1e-3);
        float sC = pow(max(dot(nw, normalize(toC + v)), 0.), 70.) * 5. / (1. + dC * dC * .04) * uCabin.w * (1. - look);
        col += vec3(1., .5, .16) * sF + vec3(1., .55, .32) * sS + vec3(1., .66, .3) * sC;
        col = mix(col, col * vec3(.72, .86, 1.), look);          // seen in water, not in glass
        /* its body: glowing cyan where it is shallow, deep blue in the middle; clear enough at the shore to show the bed */
        float sh = 1. - smoothstep(0., 1.5, vIn);
        vec3 body = mix(uDeep, uShallow, pow(sh, 1.6)) + uShallow * pow(sh, 5.) * uK.x;
        float bodyA = mix(.7, uK.z, pow(sh, 1.4)) * (1. - .6 * look);      // pass 6: see-through, more so toward the edge
        float a = clamp(.06 + .75 * fr * mix(uMirror, 1., look) + .76 * look * refl + (sF + sS + sC) * .4, 0., .97);
        col = mix(body, col, clamp(a / max(a + bodyA * (1. - a), 1e-3), 0., 1.)); a = a + bodyA * (1. - a);
        /* a soft bright line where the water meets the land, the crests of the rings */
        float foam = smoothstep(.2, .015, vIn) * (.6 + .4 * sin(time * 1.3 + p.x * 3. + n1.r * 7.)) * (1. - look);
        col += vec3(.45, .6, .6) * foam * uK.y + vec3(.5, .7, .75) * (ring * .1 + lap * .16) * (1. - look);
        a = clamp(a + foam * .35, 0., .97) * smoothstep(-.07, .02, vIn);
        gl_FragColor = vec4(col, a);
      }`
  });
}

/* soft round points in world units (pollen, smoke, the fireflies that touch the pond) */
function softPoints(n, U, additive) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 4), 4)); g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1));
  const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: { bufH: U.bufH },
    vertexShader: 'attribute vec4 aColor; attribute float aSize; uniform float bufH; varying vec4 vC; void main(){ vC = aColor; vec4 mv = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * mv; gl_PointSize = max(1., aSize * bufH * projectionMatrix[1][1] / max(.1, -mv.z)); }',
    fragmentShader: `varying vec4 vC; void main(){ float d = length(gl_PointCoord - .5) * 2.; float a = smoothstep(1., 0., d); a *= a; gl_FragColor = ${additive ? 'vec4(vC.rgb * a * vC.a, 1.)' : 'vec4(vC.rgb, a * vC.a)'}; }` });
  const p = new THREE.Points(g, m); p.frustumCulled = false;
  p.set = (i, pos, size, r, gg, b, a) => { g.attributes.position.setXYZ(i, pos.x, pos.y, pos.z); g.attributes.aColor.setXYZW(i, r, gg, b, a); g.attributes.aSize.setX(i, size); };
  p.flush = () => { g.attributes.position.needsUpdate = true; g.attributes.aColor.needsUpdate = true; g.attributes.aSize.needsUpdate = true; };
  return p;
}

export function makeLife({ scene, kit, ground, lakeAt, LAKES, R, FIRE, at, lite, reduce, waterMat }) {
  let rs = 987654321; const rnd = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; }, rr = (a, b) => a + (b - a) * rnd();
  const U = { bufH: { value: 600 }, cursor: { value: new THREE.Vector4(0, -99, 0, 0) }, fireP: { value: FIRE } };
  const life = { U, state: { fire: 0, windows: 0, swirl: 0 }, cursor: { pos: V(0, -99, 0), k: 0, at: -9, water: false, last: V(0, -99, 0) }, introK: reduce ? 1 : 0, introT: reduce ? 9 : 0 };
  const v1 = V(0, 0, 0), v2 = V(0, 0, 0), v3 = V(0, 0, 0), UP = V(0, 1, 0);
  const pond = LAKES[1] || LAKES[0];

  /* --- rings on the water --- */
  let ripN = 0;
  life.ripple = (pos, t) => { waterMat.uniforms.uRip.value[ripN++ % 8].set(pos.x, pos.y, pos.z, t); };
  if (kit.anchors.stepping_stone) { const d = V(...kit.anchors.stepping_stone).normalize(); waterMat.uniforms.uStone.value.set(d.x * (ground(d) + .03), d.y * (ground(d) + .03), d.z * (ground(d) + .03), .44); }

  /* --- the moon: a thin crescent and its soft light --- */
  {
    const M = LIFE.moon, dir = V(...M.dir).normalize();
    const mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, uniforms: { k: { value: M.glow } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `varying vec2 vUv; uniform float k; void main(){ vec2 p = vUv * 3.2; float d = length(p), disc = smoothstep(1., .94, d);
        float cut = smoothstep(.98, 1.04, length(p - vec2(.42, .2)));                       // the crescent: what the dark of the moon leaves
        float cres = disc * cut, halo = exp(-d * d * .55) * .16 + exp(-d * 1.5) * .05;
        vec3 c = vec3(1., .93, .8) * cres * 3.0 + vec3(.55, .68, 1.) * halo * k;      // pass 4: only the crescent and its glow — no dark disc beside it
        gl_FragColor = vec4(c * smoothstep(3.2, 2.2, d), 1.); }` });
    const moon = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat); moon.position.copy(dir).multiplyScalar(262); moon.scale.setScalar(M.size * 6.4); moon.lookAt(0, 0, 0); moon.renderOrder = -9; moon.frustumCulled = false;
    scene.add(moon); life.moon = moon;
  }

  /* --- pollen: motes that catch the firelight, and the pond's cool light --- */
  const pollen = softPoints(LIFE.pollen, U, true); pollen.renderOrder = 6; scene.add(pollen);
  const pondC = pond.c.clone();
  const motes = Array.from({ length: LIFE.pollen }, (_, i) => {
    const byPond = i % 3 === 0, c = byPond ? pondC : UP, a = rr(0, 6.283), d = byPond ? rr(.3, 2.6) : rr(.9, 4.6);
    const dir = v1.copy(c).applyAxisAngle(v2.set(Math.cos(a), 0, Math.sin(a)).cross(c).normalize(), d / R).normalize().clone();
    return { dir, h: rr(.25, 2.3), ph: rr(0, 6.283), sp: rr(.12, .34), byPond, ax: V(rr(-1, 1), rr(-1, 1), rr(-1, 1)).normalize() };
  });

  /* --- chimney smoke --- */
  const info = kit.cabinInfo, chim = info && info.chimney_top ? V(...info.chimney_top.world) : null;
  const smoke = softPoints(LIFE.chimney, U, false); smoke.renderOrder = 3; smoke.visible = !!chim; scene.add(smoke);
  const chimUp = chim ? chim.clone().normalize() : UP;

  /* --- the cabin's light on the ground: a soft warm pool before each lit window, a little light of its own --- */
  life.spill = [];
  if (info && info.windows) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 128; const x = c.getContext('2d'), gr = x.createRadialGradient(32, 14, 2, 32, 40, 86);
    gr.addColorStop(0, 'rgba(255,190,110,1)'); gr.addColorStop(.35, 'rgba(255,150,70,.45)'); gr.addColorStop(1, 'rgba(255,120,40,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 128);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const q = new THREE.Quaternion().fromArray(info.quaternion), center = V(...info.position);
    info.windows.forEach((w) => {
      if (!w.normal_local || (w.local && w.local[1] > 1.9)) return;              // the gable's round window is too high to reach the ground
      const nrm = V(...w.normal_local).applyQuaternion(q), wp = V(...w.world), up = wp.clone().normalize();
      const fwd = nrm.clone().addScaledVector(up, -nrm.dot(up)).normalize(); if (fwd.lengthSq() < .5) return;
      const mid = wp.clone().addScaledVector(fwd, 1.25).normalize(), g0 = ground(mid) + .05, side = v1.crossVectors(fwd, up).normalize().clone();
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 2.5), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: .34, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, toneMapped: false }));
      m.matrixAutoUpdate = false; m.matrix.makeBasis(side, fwd.clone().negate(), mid).setPosition(mid.clone().multiplyScalar(g0)); m.renderOrder = 2; scene.add(m); life.spill.push(m);
    });
    const front = info.windows.find((w) => /front/.test(w.name || '')) || info.windows[0];
    if (front) waterMat.uniforms.uCabin.value.set(front.world[0], front.world[1], front.world[2], 1);
  }

  /* --- the portal's surface: a slow violet whirl on the rock (it used to be painted on the old model) --- */
  life.portal = (PORTAL) => {
    const d = PORTAL.clone().normalize(), mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, uniforms: { time: kit.U.time, k: kit.U.pulse },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `varying vec2 vUv; uniform float time; void main(){ float r = length(vUv), a = atan(vUv.y, vUv.x);
        float sp = sin(a * 3. + r * 9. - time * 1.1) * .5 + .5, sp2 = sin(a * 5. - r * 14. + time * .7) * .5 + .5;
        vec3 c = mix(vec3(.16, .03, .42), vec3(.75, .32, 1.25), sp * sp) + vec3(.9, .6, 1.3) * pow(sp2, 6.) * .5 + vec3(1.6, 1.2, 2.) * exp(-r * r * 9.);
        float al = smoothstep(1., .82, r); gl_FragColor = vec4(c * (1.3 + .25 * sin(time * 1.3)), al); }` });
    const m = new THREE.Mesh(new THREE.CircleGeometry(1.75, 48), mat), q = new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), d);
    m.quaternion.copy(q); m.position.copy(d).multiplyScalar(ground(d) + .09); m.renderOrder = 2; scene.add(m); return m;
  };

  /* --- fireflies that come down to the pond, touch it and leave a ring --- */
  const dip = softPoints(LIFE.dippers, U, true); dip.renderOrder = 6; scene.add(dip);
  const dippers = Array.from({ length: LIFE.dippers }, (_, i) => ({ t0: 3 + i * 4.5, dur: rr(6, 8), p: V(0, 0, 0), from: V(0, 0, 0), hit: false, set: false }));
  const pondPoint = (out) => { const a = rr(0, 6.283), i = Math.floor(a / 6.283 * pond.rim.length) % pond.rim.length, d = pond.rim[i] * rr(.15, .75) / R;
    out.copy(pond.c).multiplyScalar(Math.cos(d)).addScaledVector(pond.e1, Math.sin(d) * Math.cos(a)).addScaledVector(pond.e2, Math.sin(d) * Math.sin(a)).normalize(); return out.multiplyScalar(ground(out) + .04); };

  /* --- where the pointer touches the world --- */
  life.pointer = (ox, oy, oz, dx, dy, dz, t) => {
    let r = R, hit = false;
    for (let k = 0; k < 4; k++) {                           // the ray against the ground: a sphere whose radius is corrected three times
      const b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - r * r, disc = b * b - c;
      if (disc < 0 && Math.sqrt(c + r * r - b * b) > r + .75) { hit = false; break; }      // well clear of the ground: the sky
      const s = disc < 0 ? -b : -b - Math.sqrt(disc); if (s < 0) { hit = false; break; }     // (seen from this low, the lawn's brow is a grazing ray: the nearest point of the ray counts)
      v1.set(ox + dx * s, oy + dy * s, oz + dz * s); v2.copy(v1).normalize(); r = ground(v2) + .03; hit = true;
    }
    const c = life.cursor; if (!hit) { c.at = Math.min(c.at, t - LIFE.cursor.hold * .6); return; }
    c.pos.copy(v1); c.at = t; c.water = lakeAt(v2) > .08;
    if (c.water && c.pos.distanceTo(c.last) > LIFE.ripple.gap) { c.last.copy(c.pos); life.ripple(c.pos, t); }
    if (!c.water) c.last.set(0, -99, 0);
  };
  /* a firefly near the pointer is pushed aside (world.js runs its own fireflies and asks here) */
  life.shove = (p) => { const c = life.cursor; if (c.k < .02) return; const d = p.distanceTo(c.pos); if (d < 1.7) { v3.copy(p).sub(c.pos); const l = v3.length() || 1; p.addScaledVector(v3, (1 - d / 1.7) * 1.2 * c.k / l); } };
  /* the menu: hovering an entry makes the scene answer. Add a name here to add a reaction. */
  const REACT = { playground: { fire: 1 }, projects: { windows: 1 }, universe: { swirl: 1, star: true }, blog: { windows: 1, fire: 1 }, contact: { star: true } };      // pass 4: Blog and Contact too
  life.react = (name, t) => { const r = REACT[name]; if (!r) return null; life.reactAt = t; life.reactTo = r; return r; };

  life.update = (t, dt, { rest }) => {
    /* reactions fade */
    const S = life.state, rt = life.reactTo, k = rt ? Math.max(0, 1 - (t - life.reactAt) / LIFE.react.seconds) : 0, e = k * k * (3 - 2 * k);
    S.fire = rt && rt.fire ? e : 0; S.windows = rt && rt.windows ? e : 0; S.swirl = rt && rt.swirl ? e : 0;
    /* the pointer's push on the grass */
    const c = life.cursor, want = rest && t - c.at < LIFE.cursor.hold && !c.water ? 1 : 0; c.k += (want - c.k) * (1 - Math.pow(.02, dt));
    U.cursor.value.set(c.pos.x, c.pos.y, c.pos.z, c.k);
    /* windows: a slow uneven flicker, a pulse when asked */
    const fl = .5 + .5 * Math.sin(t * 5.3) * Math.sin(t * 3.1 + 1.7), wk = 1 + .07 * fl + S.windows * LIFE.react.windows;
    if (kit.windows) kit.windows.emissiveIntensity = 3.3 * wk;
    life.spill.forEach((m) => { m.material.opacity = .34 * wk; });
    waterMat.uniforms.uCabin.value.w = kit.windows ? wk : 0;
    kit.U.pulse.value = 1 + .16 * Math.sin(t * 1.3) + .1 * Math.sin(t * 2.9 + 1.);
    /* pollen */
    const slow = reduce ? .35 : 1;
    motes.forEach((m, i) => {
      const a = t * m.sp * slow + m.ph;
      v1.copy(m.dir).applyAxisAngle(m.ax, Math.sin(a * .7) * .05).multiplyScalar(ground(m.dir) + m.h + .35 * Math.sin(a) + .12 * Math.sin(a * 2.3));
      const tw = .45 + .55 * Math.pow(.5 + .5 * Math.sin(a * 3.7 + i), 2.), dF = v1.distanceTo(FIRE), lit = 1 / (1 + dF * dF * .12);
      if (m.byPond) pollen.set(i, v1, .022, .3 * tw, .7 * tw, .9 * tw, .7); else pollen.set(i, v1, .026, (1.5 * lit + .12) * tw, (.95 * lit + .1) * tw, (.35 * lit + .12) * tw, 1);
    });
    pollen.flush();
    /* chimney smoke: curls up and thins */
    if (chim) {
      for (let i = 0; i < LIFE.chimney; i++) {
        const u = (t * .055 * slow + i / LIFE.chimney) % 1, y = u * 3.4;
        v1.copy(chim).addScaledVector(chimUp, y - .05); v1.x += Math.sin(y * 1.9 + t * .5) * .16 * (.3 + u * 2.2) + u * u * .9; v1.z += Math.cos(y * 1.5 + t * .4) * .12 * (.3 + u * 2);
        smoke.set(i, v1, .2 + u * .75, .30, .27, .35, .115 * Math.sin(Math.PI * Math.min(1, u * 1.15)) * (1 - u * .4));
      }
      smoke.flush();
    }
    /* the fireflies that touch the pond */
    dippers.forEach((d, i) => {
      if (t < d.t0) { dip.set(i, v1.set(0, -99, 0), 0, 0, 0, 0, 0); return; }
      if (!d.set) { pondPoint(d.p); v2.copy(d.p).normalize(); d.from.copy(d.p).addScaledVector(v2, rr(.9, 1.5)).addScaledVector(v3.set(rr(-1, 1), 0, rr(-1, 1)), 1.2); d.set = true; d.hit = false; }
      const u = (t - d.t0) / d.dur;
      if (u >= 1) { d.t0 = t + rr(3, 8) / slow; d.set = false; return; }
      const down = u < .5 ? 1 - u * 2 : (u - .5) * 2, s = down * down;                 // high, down to the water, high again
      v1.copy(d.p).lerp(d.from, s); v1.x += Math.sin(t * 2.1 + i) * .06 * s; v1.z += Math.cos(t * 1.7 + i) * .06 * s;
      if (!d.hit && u >= .5) { d.hit = true; life.ripple(d.p, t); }
      const kk = (.5 + .5 * Math.sin(t * 6. + i)) * 5 + 4; dip.set(i, v1, .07, .3 * kk, .62 * kk, 1 * kk, 1);
    });
    dip.flush();
  };
  return life;
}

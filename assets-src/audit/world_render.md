# world.js — the rendering backbone (audit map)

Scope: `assets/js/world.js` (2950 lines; everything lives inside `async function start()`, line 83). Renderer, offscreen
pipeline (HDR target → bloom → "film"), sky/stars/meteors, lights/fog/environment, quality (lite, governor, resize),
the frame loop, the `window.__world` export. Line numbers are for branch `scene-rebuild` at commit 70df083 (world.js
unmodified). three.js is r160 (`assets/vendor/three.module.min.js`), `ColorManagement` on (hex colours are sRGB → linear),
`useLegacyLights` false (physical light units).
"Measured" = read from the running page (headless Chromium + SwiftShader, viewport 960x600, `__world.step()`), with
`renderer.info.autoReset = false`. Everything else is read from the code.
Not covered here (other maps): planet mesh + land data (`world_planet.md`), grass/water/fire/particles, modes/camera/UI.

## 0. Twelve facts to know first

1. One `WebGLRenderer` on `<canvas class="hero__world" data-world>` (index.html:84), pixel ratio forced to 1, no canvas
   MSAA, `NoToneMapping`. Every frame the scene goes to `rtScene` (half-float, MSAA 4, lite 2), then a hand-written bloom
   chain `rtB[0..4]`, then one "film" full-screen shader writes to the screen (exposure, vignette, ACES-like curve,
   saturation, sRGB, grain). No EffectComposer, no three post classes.
2. `lite` (85) = `matchMedia('(pointer: coarse)') || min(screen.width, screen.height) < 700`. **A Playwright context with
   viewport 960x600 has screen 960x600, so `lite` is TRUE** (planet.glb, MSAA 2, 4 bloom levels, less grass). Pass
   `screen: { width: 1920, height: 1080 }` to `browser.newContext()` to test the desktop path (measured both).
3. On this 4-core machine `navigator.hardwareConcurrency <= 4`, so the page starts at governor level 1 (2936): buffer
   scale .9, key shadow 1024, grass does not receive shadows, bloom .17.
4. **Bloom strength is .085 at creation (1697) but `ease()` sets .17 (1721).** `ease()` only runs at start on modest
   machines (2936) or when the governor changes level. A strong desktop (>4 cores, >4 GB, not lite) therefore shows
   bloom .085 until the governor's first step, then .17 forever (measured: start .085; after `gov.level=0; ease()` .17).
   The reference render made on this machine has .17. Decide one value when rebuilding.
5. The governor (`pace()`, 1728) ignores any frame longer than 100 ms ("a pause"). On SwiftShader every frame is
   2–4 s, so the governor never acts in tests; change levels by hand: `__world.gov.level = n; __world.ease()`.
6. Light intensities are rewritten every frame from `LIT` (333, used at 2840): `__world.lights.key.intensity = x` is
   undone on the next frame (measured). Change `LIT` (not exported) or the constructor values. Same for the fire lights
   (2577–2578) and `film.uniforms.ps2` (forced to 0 in `develop()`, 1704).
7. Pass order per frame: [reflection → `rtRefl`, walk only, near water] → [shadow maps, inside the main render, only
   when flagged] → scene → `rtScene` → `pre` → `down` x(LEVELS-1) → `up` x(LEVELS-1) → `film` → screen →
   `Q.after()` → `eviFace()`.
8. Title screen, desktop path (planet-hq): main pass = 138 draw calls, 1,434,339 triangles, 2,106 points. A key-shadow
   refresh adds 72 calls / 538 k triangles (every 3rd frame at rest); a fire-shadow refresh (point light, 6 cube faces)
   adds 128 calls / 1.88 M triangles (every 4th frame at rest). Lite path: 138 calls, 733,880 triangles.
9. Real cost of one title frame on this machine (SwiftShader, `gl.finish()` after `step(1)`): about 4.1 s desktop path,
   3.5 s lite path, at 864x612. `perf.ms` (JS time only) is useless here. Use `__world.step(n, dt)`, never wait for rAF.
10. 12 lights are live in every lit shader at the title: 1 hemisphere, 4 directional (1 with shadow), 7 point (1 with
    shadow) — two of them at intensity 0 (`mirrorLight`, `CAR.lamp`) but still evaluated. Any change in the number of visible lights or of
    shadow-casting lights (governor levels 2 and 4, going indoors) recompiles every lit program.
11. The sun is fixed in world space: `sunDir` is computed once (1640) from the title camera; the sky shader, the key
    light direction (`keyDir`, 1641) and the water glint (`waterMat.uniforms.uSun`, 1650) all derive from it.
12. Dead weight still drawn/compiled: the `air` shell (934–943, 12,096 triangles, output multiplied by `.0`), the bloom
    chain when `bloom` is 0 (level ≥ 3), `fit()` in the film shader (1679), `h3/n3/fbm` in the sky shader (238–242),
    the `front` group (1649, never added to the scene), the whole Evi block (`evi.visible = false`, 1576).

## 1. Renderer creation (100–115)

| what | value | line |
|---|---|---|
| canvas / hero | `document.querySelector('[data-world]')` / `[data-hero]` (module top level) | 31–32 |
| entry | `start().catch(→ fallback())`; `index.html?flat` forces `fallback()` (painted clip, class `no-world`) | 33–48 |
| constructor | `new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' })` | 100 |
| real context attributes (measured) | alpha true (three r160 always asks for it), antialias false, depth true, stencil false, premultipliedAlpha true, preserveDrawingBuffer false | — |
| requirement | WebGL2 and `EXT_color_buffer_float` or `EXT_color_buffer_half_float`, else `renderer.dispose()` + throw → `fallback()` | 101–104 |
| pixel ratio | `renderer.setPixelRatio(1)`; the device pixel ratio is folded into the buffer size in `resize()` (§5.3) | 105 |
| clear | `setClearColor(0x000000, 1)`; `renderer.autoClear = false` (1698); explicit `renderer.clear()` before each scene render | 106, 1698 |
| shadows | `shadowMap.enabled = true`, `type = THREE.PCFShadowMap` (uses each light's `shadow.radius`) | 107–108 |
| clipping | `localClippingEnabled = true` (comment: the house door). A leftover: no material in world.js or quests.js sets `clippingPlanes`; the door/hatch cuts are `discard`s in the planet shader hook (391) | 109 |
| tone mapping | `THREE.NoToneMapping` — the film pass does it | 115 |
| output colour space | never set → default `SRGBColorSpace` (measured `'srgb'`). Irrelevant in practice: all scene rendering goes to linear half-float targets, the only draw to the screen is a `ShaderMaterial` that encodes sRGB itself (1688) | — |
| scene / camera | `scene = new THREE.Scene()` (no `background`), `camera = new PerspectiveCamera(30, 1.4, 0.1, 500)` | 143–144 |
| shared clock uniform | `uTime = { value: 0 }` — one object shared by stars (266), the planet shader hook (388), wind (747, 817), water (886), flames (977), film (1697); set at 2512 | 145 |

Start-up order that matters: `calm` (84, `prefers-reduced-motion`) and `lite` (85) are fixed for the session. If the
intro element exists and not `calm`, the model files are pre-fetched (89–90) and the build waits 1150 ms (91). The
renderer exists (100) before the big `Promise.all` of loads (119–130), so loaders that need the renderer (KTX2
`detectSupport`) can be created there. `draco.dispose()` at 131.

CSS that changes the picture after the canvas (assets/css/system.css): opacity 0 → 1 in .9 s once `.has-world` is set
(1082–1089; set at the end of the first frame, world.js 2891); a mask fades the bottom of the title picture
(`#000` to 74 %, transparent at 100 %, 1086–1087; removed while walking, 1099); `body.is-landing` blacks the canvas
with `filter: brightness(0)` (1106) — the game's fade-to-black is CSS, not a shader; `body.is-walking` makes the canvas
`position: fixed; 100vw x 100dvh` (1096–1101); `body.is-diving` (1471–1477) fixes it during the scroll dive.

## 2. The offscreen pipeline (1652–1706)

### 2.1 Objects

| identifier | what | line |
|---|---|---|
| `fsScene`, `fsCam`, `fsGeo`, `fsMesh` | one full-screen triangle (`[-1,-1, 3,-1, -1,3]`), ortho camera; `fsMesh.material` is swapped per pass | 1653–1655 |
| `FSV` | shared vertex shader: `vUv = position.xy*.5+.5` | 1656 |
| `pass(frag, uniforms, extra)` | makes a `ShaderMaterial` with `depthTest: false, depthWrite: false, fog: false` | 1657 |
| `LEVELS` | `lite ? 4 : 5` bloom mips | 1658 |
| `rtOpt` | `{ type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false }` | 1659 |
| `rtScene` | `WebGLRenderTarget(w, h, { ...rtOpt, depthBuffer: true, samples: lite ? 2 : 4 })` — the HDR frame, linear, RGBA16F, MSAA renderbuffer resolved by three. No `depthTexture`, no stencil | 1660 |
| `rtB[i]` | `LEVELS` targets, size `max(2, w >> (i+1)) x max(2, h >> (i+1))` (1/2, 1/4, 1/8, 1/16, 1/32) | 1661, 1757 |
| `blit(mat, target)` | `fsMesh.material = mat; setRenderTarget(target); render(fsScene, fsCam)` (no clear) | 1699 |
| `develop()` | runs the chain below | 1700–1706 |

Other render targets on the same renderer (not part of the chain): `rtRefl` (882; 640x400, lite 384x256, half-float,
with depth, no MSAA; the water mirror, §6 step 20), `face.rt` (1586; 192x192, Evi's portrait, never created now),
`BULB.rt` (quests.js 225; 384x384, the phone camera in one quest).

### 2.2 Order of passes in one frame (verified by measurement)

1. Only in walk mode, when `blend > 0` and he is within 2.6 m of a lake rim or leaning over it (2856–2881):
   `scene` with `reflCam` → `rtRefl` (`renderer.clear()` first; `renderer.shadowMap.autoUpdate = false` around it so no
   shadow map is redrawn; `water.visible = false`; sky and stars moved to the mirror camera and back).
2. `renderer.setRenderTarget(rtScene); renderer.clear(); renderer.render(scene, camera)` (2885–2886). Shadow maps are
   drawn inside this call, only for lights whose `shadow.needsUpdate` was set this frame (§4.3).
   Draw order inside (three's sort; `renderer.sortObjects` true): opaque list by `renderOrder` then material then
   front-to-back — sky (-10), `air` (-5), everything at 0 (planet chunks, firs, grass incl. alpha-tested, character,
   props); then transparent list by `renderOrder` then back-to-front — stars (-9), meteors (-8), blob shadow / trail
   ribbon / hatch patch (1), water (2), smoke (3), flames (4), `glow()` billboards (5), sparks and fireflies (6).
3. `pre`: `rtScene` → `rtB[0]` (half size).
4. `down`: `rtB[i-1]` → `rtB[i]`, `i = 1 .. LEVELS-1`.
5. `up`: `rtB[i]` → added onto `rtB[i-1]`, `i = LEVELS-1 .. 1` (additive blending; nothing is cleared, so `rtB[0]` ends
   as its own bright-pass plus every blurred level — an un-normalised sum).
6. `film.uniforms.ps2.value = 0` (1704), then `film`: `rtScene.texture` + `rtB[0].texture` → screen (`null` target).
7. `Q.after()` (2888; quests.js 956: may render `scene` into `BULB.rt` and read it back, every other frame of one quest).
8. `eviFace(t)` (2889; returns at once — no visible `[data-evi-face]` canvas; measured 0 `readRenderTargetPixels`).

Measured blits at 864x612 (desktop path): 432x306, 216x153, 108x76, 54x38, 27x19, 54x38, 108x76, 216x153, 432x306,
screen = 10 full-screen draws (lite: 8). The chain runs even when `bloom` is 0.

### 2.3 The three bloom shaders

| pass | uniforms | what it does | lines |
|---|---|---|---|
| `pre` | `tex`, `texel` (= 1/size of `rtScene`) | 4-tap box (±.5 texel) down to half size; `c = min(c, 24.)`; bright-pass on `br = max(r,g,b)` with `thr = .85`, `knee = .5`: `soft = clamp(br - thr + knee, 0, 2*knee)^2 / (4*knee)`, `c *= max(soft, br - thr) / br`. Threshold is on linear scene values before exposure | 1662–1666 |
| `down` | `tex`, `texel` (source size) | centre x4 + 4 diagonal taps at ±1 texel, / 8 | 1667–1669 |
| `up` | `tex`, `texel` (source size); material `blending: AdditiveBlending, transparent: true` | 4 taps at ±2 texels on the axes + 4 diagonals at ±1 weighted x2, / 12 | 1670–1673 |

### 2.4 The film pass — `film` (1676–1697), full uniform list

| uniform | initial value | who writes it | effect in the shader |
|---|---|---|---|
| `tScene` | `rtScene.texture` | never changed | the HDR frame |
| `tBloom` | `rtB[0].texture` | never changed | the summed bloom |
| `bloom` | `.085` (1697) | `ease()`: `.17` for level < 3, `0` for level ≥ 3 (1721) | `c = scene + bloomTex * bloom` (1684) |
| `exposure` | `1.18` | nobody | multiplies after the vignette (1685) |
| `time` | shared `uTime` | 2512 | only the grain seed: `fract(time) * 61.` (1695) |
| `dim` | `1` | frame 2620 (`+= (dimK - dim) * (dive.state ? 1 : .2)`; `dimK = 1 - sst(.28, .76, scrollFraction)` during the scroll dive, 2618); reset to 1 in `setDive` (2913) | final multiply `gl_FragColor = vec4(c * dim, 1.)` (1696) — the title picture going black as the page scrolls |
| `ps2` | `0` | forced to 0 in `develop()` (1704) | > .5: sample at `psRes` cells (pixelated); > .001: saturation x1.12, 5 bits per channel with a 4x4 Bayer dither (`bayer4`), odd lines x.93. Off since pass 101; code kept |
| `psRes` | `(640, 448)` | `resize()` 1759: `(round(448 * cssW / cssH), 448)` | the PS2 grid |

Shader steps in order (constants are literals in the shader text, not uniforms):
1. `uv = vUv` (or the PS2 cell centre), `cell = floor(vUv * psRes)` (1682–1683).
2. `c = texture2D(tScene, uv).rgb + texture2D(tBloom, uv).rgb * bloom` (1684).
3. Vignette and exposure: `q = vUv - .5; c *= (1. - dot(q, q) * .62) * exposure` — corners x0.69, edge mid-points
   x0.845, centre x1 (1685).
4. Tone curve (Narkowicz ACES fit): `c = clamp((c*(2.51*c + .03)) / (c*(2.43*c + .59) + .14), 0, 1)` (1686).
5. Saturation x1.1 around Rec.709 luma: `mix(vec3(l_), c, 1.1)` (1687).
6. sRGB encode (piecewise, 1688).
7. PS2 block (1689–1694, off).
8. Grain: `c += (hash(gl_FragCoord.xy + fract(time)*61.) - .5) * (1.8/255.)` — ±0.9 of an 8-bit step, new each frame,
   added after the sRGB encode (1695).
9. `gl_FragColor = vec4(c * dim, 1.)` (1696).

There is no FXAA/SMAA, no depth of field, no colour LUT, no separate grade pass: the "grade" is steps 3–5.

## 3. Sky, stars, shooting stars (230–311, 2695–2720)

### 3.1 Sky — `skyMat`, `sky` (232–262)

- Mesh: `new THREE.Mesh(new THREE.SphereGeometry(300, 48, 32), skyMat)`, `frustumCulled = false`, `renderOrder = -10`;
  material `side: BackSide, depthWrite: false, fog: false`; opaque. Follows the camera: `sky.position.copy(camera.position)`
  (2695; and the mirror camera during the reflection pass, 2875/2879). 2,976 triangles.
- Uniform: `sun: { value: sunDir }` only. `sunDir` starts `V(0,0,-1)` (232) and is set once at 1640:
  the NDC point (x 62.5 %, y 43 % from the top of the title picture) un-projected through `restCam` at aspect 1.413.
  Measured `sunDir = (0.055, -0.113, -0.992)` — behind the camp, 6.5° below the horizontal.
- Fragment (243–258), `d = normalize(vDir)`:
  - `g` = angle in degrees from the sun, vertical offset stretched x1.3 (the glow lies wide) (245–246).
  - base: `mix(vec3(.0052, .0095, .03), vec3(.003, .005, .018), smoothstep(-.2, .7, d.y))` — plain dark blue, a shade
    lighter low down (249).
  - `low = smoothstep(.2, -.05, d.y - sun.y)` (252).
  - violet: `mix(col, vec3(.04, .018, .048), (1 - smoothstep(6., 30., g)) * .3)` (253).
  - ember: `mix(col, vec3(.17, .055, .05), (1 - smoothstep(3., 15., g)) * .3 * (.4 + .6 * low))` (254).
  - core: `mix(col, vec3(.46, .19, .08), (1 - smoothstep(1., 7.5, g)) * low * .42)` (255).
  - `h3`, `n3`, `fbm` (238–242) are defined and unused (the clouds were removed in pass 104).
- No time uniform: the sky is static.

### 3.2 Environment map (1643–1647)

`PMREMGenerator(renderer).fromScene(es, 0, .1, 100)` on a throw-away scene holding a 40 m sphere with the same `skyMat`
→ `scene.environment`. Built once, after `sunDir` is set. It is the only image-based light; it is very dark (sky values
≤ .46). Material strengths: `ENV = .55` for `std()` materials (199, 202), `M.ground` .4, `M.guitar` 1.1 (211–214),
props .55 (137), planet material .5 (378). `scene.background` stays null.

### 3.3 Stars — `starMat`, `stars` (264–272, 294–311)

- One `THREE.Points`, 2000 points on a 280 m shell, `frustumCulled = false`, `renderOrder = -9`, follows the camera
  (2695). Material: `transparent, depthWrite: false, AdditiveBlending, fog: false`; depth test on, so the planet hides them.
- Attributes: `position`, `color` (linear colour x brightness k, HDR), `aSize`, `aPhase`.
- First 900 (shared seeded `rnd`, 295–300): palette `[0x6fe6ff, 0xbff4ff, 0xffffff, 0xff9fb8, 0xffe38a, 0xc9a2ff]`;
  12 % "big": `k` 3.2–6, size 9–14; the rest `k` .8–2.4, size 2.2–4.6.
- 1100 more (pass 105, own LCG seed 99, 301–303): palette `[0xffffff, 0xdcefff, 0xbfe0ff, 0xfff1d6]`, `k` .9–2.7,
  size 1.8–4.2.
- Uniforms: `time: uTime`, `px` (starts 1; set every frame to `bufH / 820`, 2851 — sizes are pixels at an 820-px-high
  buffer).
- Vertex: twinkle `vC = color * (.55 + .45 * sin(time * (.7 + aPhase*1.9) + aPhase*40.))`; `gl_PointSize = aSize * px`.
- Fragment: round core `pow(max(0, 1-d), 2.2)` plus two thin cross spikes (`.35 * max(0, 1 - 14*|q.x| - 1.2*d)` and the
  same on y). Bright stars exceed the bloom threshold (.85) and glow.

### 3.4 Shooting stars — `meteorMat`, `meteor` (273–293, 2696–2720)

- Pool of 4 quads (`PlaneGeometry(1,1)`, each its own `meteorMat.clone()`), `frustumCulled = false`,
  `renderOrder = -8`, `matrixAutoUpdate = false`, hidden when idle. Material: additive, `depthWrite: false`,
  `DoubleSide`, `fog: false`, uniform `k`.
- Fragment (282–285): tail `pow(x, 2.4) * pow(max(.0005, 1-y), 2.5)` in `vec3(.55, .8, 1.) * 1.5`; head
  `exp(-(1-x)^2 * 900) * exp(-y*y*9)` in `vec3(1., .97, .9) * 4.`; all x `k`. The clamps are deliberate (a NaN here was
  smeared into a blot by the bloom).
- State: `meteor = { first: INTRO_END + 750, next: 0, fired: false, pool }` (288); `INTRO_END` = 1550 ms if
  `[data-intro]` exists, else 0 (287). Exported as `__world.meteor`.
- Per frame (2696–2720), only if `!calm && !inside.on`: the first fires when `performance.now() >= meteor.first`;
  afterwards one every `rr(2.4, 3.6)` s (this consumes the shared seeded `rnd`). Start point: 250 m from the camera,
  anywhere across the view horizontally (±.9), from just below the middle to the top (-.1 … .92 of the half-height);
  velocity 70–110 m/s, any direction across, always falling a little; `dur` .9–1.6 s; `len` 18–34 m; width 1.5 m;
  brightness `k = pow(sin(PI * t/dur), .7) * .9`. The quad is rebuilt each frame as a camera-facing basis (2714–2717).
  Otherwise all are hidden (2720).

### 3.5 The `air` shell (934–943)

`SphereGeometry(9 * 1.16, 96, 64)` at `(.9, 1.4, -.05)`, `BackSide`, additive, `depthTest: false`, `renderOrder = -5`.
Its fragment ends in `* .0` — it draws 12,096 triangles for nothing. (The former blue atmosphere rim.)

## 4. Lights, fog

### 4.1 The main rig (313–333; positions at 2832–2840)

| name | constructor | role | position each frame |
|---|---|---|---|
| `hemi` | `HemisphereLight(0x9db8ff, 0x5a4a9a, .92)` (314) | blue/violet ambient; x0.4 indoors | — |
| `key` | `DirectionalLight(0xff9a66, 2.2)` (316), shadow | the last of the sun | `focus + keyDir * 34`, target `focus` (2834) |
| `moon` | `DirectionalLight(0x9ab4ff, 1.7)` (321) | blue fill from the camera side | `focus - keyDir * 30 + UP * 14` (2836) |
| `rim` | `DirectionalLight(0xb8a8ff, 1.05)` (322) | violet edge | `focus + rimDir * 30` (2835) |
| `zen` | `DirectionalLight(0xa9c6ff, 0)` (332) | overhead moon for the planet's far side | `focus + player.n * 30 - cam.f * 9`; intensity `2.1 * sst(.5, -.3, dot(player.n, keyDir))`, 0 indoors (2837–2838). Measured at the title: 0.213 |
| `fireLight` | `PointLight(0xff8a35, 4, 11, 1.25)` (324), shadow | the fire | `FIRE + UP * .22` (2576) |
| `fireFill` | `PointLight(0xff9a4a, 2.6, 10, 1.25)` (325) | wide fire fill, no shadow | `FIRE + UP * 1.0` (2578) |

- `keyDir` (1641) = horizontal part of `sunDir`, raised to 0.36 rad (20.6°): measured `(0.052, 0.352, -0.934)`.
  `rimDir` (1642) = `normalize(.75, .5, -.45)`.
- `focus` (2500, 2833): starts at the seat, eases to `player.n * (R + player.dip)` with `1 - pow(.01, dt)`; the four
  directional lights and the key's shadow box travel with the player.
- `LIT = { hemi: .92, key: 2.2, moon: 1.7, rim: 1.05 }` (333) and line 2840:
  `key/moon/rim.intensity = LIT.x * (inside.on ? 0 : 1)`, `hemi.intensity = LIT.hemi * (inside.on ? .4 : 1)` — every frame.
- Exported: `__world.lights = { key, rim, hemi, fireLight, fireFill }` (2946). `moon`, `zen`, `LIT` are not exported.

### 4.2 Flicker (2575–2580)

`fl = .5 + .5 * sin(t*11.3) * sin(t*7.1 + 1.3) + .2 * sin(t*23.)` (range about -0.2 … 1.2); `amp = calm ? 0 : 1` (2511).
- `fireLight.intensity = 9 + amp * 2.2 * fl` (the constructor's 4 is never seen).
- `fireFill.intensity = 7 + amp * 1.5 * fl` (the constructor's 2.6 is never seen).
- `fireGlow.material.uniforms.k = 1 + amp * .14 * fl`; `waterMat.uniforms.uFlick = .8 + amp * .3 * fl`;
  `portalGlow` `k = 1 + amp * .22 * sin(t * 1.1)`.
Nothing else flickers in the outdoor rig. (Indoors `home.fire` flickers with the same formula, 1539.)

### 4.3 Shadows

| | `key` | `fireLight` |
|---|---|---|
| map size | 2048 (lite 1024) at creation (317); `ease()` sets 1024 for level ≥ 1 and disposes the old map (1713–1715) | 512 (lite 256) (327) |
| camera | ortho `left/right/top/bottom = ±13`, `near 2`, `far 80` (318) | perspective cube, `near .06`, `far 6.5` (328) |
| bias / normalBias / radius | `-.0006` / `.035` / `3.2` (319) | `-.004` / `.03` / `5` (329) |
| on/off | `key.castShadow = L < 4` (1722) | `fireLight.castShadow = L < 2` (1720) |
| refresh (2841–2845) | `shadow.autoUpdate = false`; `needsUpdate = frameNo < 4 || frameNo % (walking ? 2 : 3) === 0` | `autoUpdate = false`; `needsUpdate = frameNo < 4 || (nearFire && frameNo % (walking ? 2 : 4) === 0) || (!nearFire && wasNear)`, `nearFire = player.n.y > .55` |

Renderer type `PCFShadowMap`. Casters/receivers are flagged per mesh by the other subsystems (planet chunks and camp
firs cast and receive, 414/437; forest firs, scatter and grass only receive, 968/869/789/852; character and guitar
cast and receive, 1037/1118). Grass stops receiving at level ≥ 1 (1717). Walking, both maps refresh on the same
(even) frames, so frame cost alternates. The reflection pass never refreshes shadows (2876–2878).

### 4.4 Every other light in the scene graph

| light | constructor | parent / visible at the title | line |
|---|---|---|---|
| door lamp `lamp` | `PointLight(0xffb060, 2.4, 2.6, 1.6)` | `doorFrame` group, visible | 490 |
| `HATCH.lamp` | `PointLight(0xffb86a, 0, 3.2, 1.5)`, `7 * k` when the lid opens | hatch frame, `frame.visible = false` (530) → not counted | 525–526 |
| `portalLight` | `PointLight(0xb070ff, 26, 13, 1.6)` at `PORTAL * 1.12` | scene, visible | 739 |
| `houseLight` | `PointLight(0xffb45e, 5, 7, 1.5)` at `at(3.3, -1.5) * (ground + 1.3)` — window light on the lawn | scene, visible | 742 |
| `eviLight` | `PointLight(0x6cc6ff, 8, 8, 1.6)` | `evi`, hidden (1576) → not counted | 1573 |
| `mirrorLight` | `PointLight(0xfff1dc, 0, 3.2, 1.4)`, `3.2 * mk` while he looks into the water | scene, visible, intensity 0 | 1786, 2677, 2884 |
| `CAR.lamp` | `PointLight(0xffd9a8, 0, 7, 1.6)`, 5 once the car has loaded | `station` group, visible, intensity 0 | quests.js 283 |
| house interior | `lamp2` (1390), `home.fire` (1392, flickers 1539), four room lights (1393), `home.jlamp` (1406), `home.led` (1428) | `elev.group`, `visible = false` until `goInside()` (1407, 1502) | 1390–1428 |
| studio room | five `PointLight`s | quests.js room group, hidden until used | quests.js 604 |

Measured visible set at the title: hemisphere 1; directional 4 (`key` shadowed, `moon`, `rim`, `zen`); point 7
(`fireFill`, `fireLight` shadowed, door lamp, `CAR.lamp` at 0, `portalLight`, `houseLight`, `mirrorLight` at 0).

### 4.5 The fake rim in `std()` materials (199–210)

`rimU = { value: new THREE.Color(.42, .68, 1.15) }` (200), shared. `std(o, rimK)` builds a `MeshStandardMaterial`
(`vertexColors, roughness .8, metalness 0, envMapIntensity ENV`) and, when `rimK > 0`, injects before the output chunk:
`outgoingLight += rimC * rimK * .6 * pow(1. - clamp(dot(normalize(vViewPosition), normal), 0., 1.), 3.4)`.
Used by `M.skin/hair/cloth/guitar/wood/leaf/rock` (211–214; `M` exported as `__world.mats`). The planet material does
not use it.

### 4.6 Fog (331)

`scene.fog = new THREE.FogExp2(0x1a2456, .0085)`. Applies to every built-in material; every `ShaderMaterial` in the
file sets `fog: false` (sky, stars, meteors, glows, water, air, flames, points, blob, passes). Strength:
`1 - exp(-(.0085 * d)^2)` = 1.6 % at 15 m (title camera to the fire), 11 % at 40 m. It is a faint blue tint on the far
limb, nothing more.

## 5. Quality

### 5.1 `lite` (85) — fixed at start

`const lite = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700`

| switch | desktop | lite | line |
|---|---|---|---|
| planet file | `planet-hq.glb?v=3` (falls back to `planet.glb`) | `planet.glb?v=8` | 89, 126 |
| planet texture | anisotropy 16 | anisotropy 4, base map redrawn to 2048 | 379–385 |
| character texture anisotropy | 16 | 4 | 1040 |
| key shadow map | 2048 | 1024 | 317, 1713 |
| fire shadow map | 512 | 256 | 327 |
| grass (prop tufts / blades) | 9000 / 16000 | 4200 / 5200 | 763, 830 |
| mirror target `rtRefl` | 640x400 | 384x256 | 882 |
| bloom levels `LEVELS` | 5 | 4 | 1658 |
| MSAA `rtScene.samples` | 4 | 2 | 1660 |
| pixel cap / dpr cap | 3.6e6 / 2 | 1.4e6 / 1.5 | 1753–1754 |
| governor start | level 0 unless ≤ 4 cores or ≤ 4 GB | level 1 | 2936 |
| passed to quests.js | `lite` | | 2480 |

`calm` (84, reduced motion): `amp = 0` (no flicker, no body sway), no shooting stars, less wind; see the other maps.

### 5.2 The governor — `gov`, `ease()`, `pace()` (1710–1745)

`gov = { level: 0, acc: 0, n: 0, last: 0, scale: 1 }` (1711) plus `quiet`, `base`, `upAt` (1727), `avg0`, `cap` (set in
`pace()`). `ease()` (1712–1724) applies a level; every call sets everything, so it works in both directions:

| level | `gov.scale` (1714) | key shadow map (1713) | grass receives shadow (1717) | grass count (1718) | `fireLight.castShadow` (1720) | `film.bloom` (1721) | `key.castShadow` (1722) |
|---|---|---|---|---|---|---|---|
| 0 | 1 | 2048 (lite 1024) | yes | full | yes | .17 | yes |
| 1 | .9 | 1024 | no | full | yes | .17 | yes |
| 2 | .8 | 1024 | no | 55 % (`ceil(ch.full * .55)`) | no | .17 | yes |
| 3 | .7 | 1024 | no | 55 % | no | 0 | yes |
| 4 | .6 | 1024 | no | 55 % | no | 0 | no |

`ease()` ends with `cssW = 0; resize()` (1723). `ease` and `gov` are exported.

`pace()` (1728–1745), called first thing in `frame()` unless `dbg.dt` is set (2509):
- `d` = ms since the last call. If `now < gov.quiet` (first 4.5 s, 1727; 3 s after `enter()`, 2230) or `d < 4` or
  `d > 100`: the window is reset and nothing is judged.
- Windows of 90 frames; `avg` = mean frame time.
- `avg > 21` ms: step down one level (max 4), `gov.upAt = now + 8000`. Exception (pass 77): at
  `level >= min(4, base + 3)` and `avg > gov.avg0 * .9` (no faster than at the base level) → the picture is not the
  bottleneck: `gov.cap = avg`, back to `gov.base`.
- While `gov.cap` is set nothing is judged unless `avg > gov.cap * 1.4` (then `cap = 0`).
- `avg < 12.5` ms and `level > base` and `now > upAt`: step up one level, `upAt = now + 6000`.
- Start (2936): `if (lite || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4) { gov.level = gov.base = 1; ease(); }`.

Costs of a step: `castShadow` changes (levels 2 and 4) change the light/shadow configuration, so every lit program is
rebuilt; `receiveShadow` on grass sets `material.needsUpdate` (1717); the key shadow map is disposed and reallocated.

### 5.3 `resize()` (1746–1763)

```
cssW, cssH   = canvas.getBoundingClientRect()            (returns early if unchanged by < 1 px; force with cssW = 0)
cap          = lite ? 1.4e6 : 3.6e6                       pixels in the buffer
s            = dbg.scale || min(devicePixelRatio || 1, lite ? 1.5 : 2, sqrt(cap / (cssW * cssH))) * gov.scale
w, h         = max(8, round(cssW * s)), max(8, round(cssH * s))
renderer.setSize(w, h, false); rtScene.setSize(w, h); bufH = h
rtB[i].setSize(max(2, w >> (i+1)), max(2, h >> (i+1)))
camera.aspect = cssW / cssH; film.uniforms.psRes = (round(448 * cssW / cssH), 448); aimRest(camera.aspect)
```
- `dbg.scale` replaces the whole factor including `gov.scale`.
- `bufH` feeds the point sizes each frame: `starMat.uniforms.px = bufH / 820` (2851) and, for `softMats` (sparks,
  smoke, fireflies), `px = bufH / (2 * tan(fov/2)) / 600` (2852–2853).
- Callers: `ResizeObserver` on the canvas (1762), `window` resize (1763), `ease()` (1723), `enter()` (2231, twice),
  `leaveWalk()` (2276), `setDive()` (2915), start (2935), `__world.resize()` (2947).
- Examples: 1440x900 CSS at dpr 2 → s 1.667 → 2400x1500; 1920x1080 at dpr 1 → 1920x1080; 3840x2160 at dpr 1 →
  s .659 → 2530x1423. Measured here: canvas rect 960x679 → 960x679 at level 0, 864x612 at level 1, 672x420 (walk,
  960x600) at level 3.

### 5.4 `dbg`, `perf` (1709, 1746)

- `dbg = { scale: 0, spy: null, dt: 0 }`: `scale` = fixed buffer scale (then call `__world.resize()`); `spy` =
  `function (camera)` called after the game has placed the camera and before the matrices are updated (2693) — the way
  to put the camera anywhere; `dt` = fixed time step, set by `step()`; while set, `pace()` is skipped.
  (README mentions `dbg.px`; it no longer exists.)
- `perf = { ms: 16, n: 0 }`: `ms` is a moving average (5 %) of the JS time spent inside `frame()` (2890) — not GPU
  time; `n` counts frames.
- `__world.step(n = 1, dt = 1/60)` (2949): `dbg.dt = dt`, calls `frame()` n times synchronously, `dbg.dt = 0`,
  `clock.getDelta()`. Each `frame()` still calls `loop()` and so leaves one rAF pending.

## 6. The frame loop

State: `mode = 'rest' | 'walk'`, `blend` 0 … 1 (1767); `clock = new THREE.Clock()` (1778);
`ready = false, visible = true, raf = 0` (1779); `blink, frameNo, time, wasNear` (2504).

`frame()` (2506–2893), in order. "walk only" marks what is skipped at rest; everything else runs in both modes.

| # | lines | what |
|---|---|---|
| 1 | 2507–2512 | `raf = 0`; `t0`; `pace()` unless `dbg.dt`; `dt = dbg.dt || min(.05, clock.getDelta())`; `time += dt`; `amp = calm ? 0 : 1`; `uTime.value = t`; `frameNo++` |
| 2 | 2515–2518 | `walking = mode === 'walk'`; `player.stand` (up in 1.95 s, down in .5 s) and `blend` (up in 1.5 s, down in .4 s); `st` = smoothed stand |
| 3 | 2519–2520 | walk only: `insideStep(dt)` (indoors) or `walk(dt, t)` (or stand still while a quest is busy); `player.dip` follows the ground |
| 4 | 2523–2532 | the "look into the water" state (`mirror.k`, `mk`, `mkb`); may open About |
| 5 | 2535–2566 | body: strum/head sway at rest, walk cycle, lean; `pose(st, add)`, `placeMe()`, `holdGuitar(st)`, `Q.pose(dt)` |
| 6 | 2567–2572 | blink; the blob shadow under him |
| 7 | 2575–2598 | fire: flicker `fl`, `fireLight`/`fireFill` position and intensity, glows, flames turned to the camera, sparks (34), smoke (22), fireflies (50) buffers rewritten |
| 8 | 2601–2659 | camera: pointer smoothing; `aimRest(camera.aspect)`; scroll dive of `restCam` + `film.dim` (2604–2620); pointer lean (2621–2624); follow camera with obstacle pull-in when `blend > 0` (2625–2656); else `camera` = `restCam` (2658) |
| 9 | 2660–2692 | camera overrides: mirror view, `zoomSeq` (going through a door), house interior, `Q.camera(camera, dt)` |
| 10 | 2693–2695 | `dbg.spy(camera)`; `camera.updateProjectionMatrix(); updateMatrixWorld(true)`; sky and stars moved to the camera |
| 11 | 2696–2720 | shooting stars |
| 12 | 2721–2748 | `front` (dead); Evi placement (hidden); `billboards` turned to the camera (2748) |
| 13 | 2751–2763 | door and hatch angles; the phone ring |
| 14 | 2765–2787 | walk only: nearest place → the E prompt; `drawMap()` every 4th frame; footsteps |
| 15 | 2788–2829 | place glows forced to 0; speech timeout; gems; tower beacon; ring race; idle remarks |
| 16 | 2830 | `Q.step(dt, t)` (returns at once unless walking) |
| 17 | 2833–2845 | lights follow `focus`; intensities from `LIT`; shadow refresh flags (§4.3) |
| 18 | 2847–2849 | grass chunks behind the horizon hidden (`lim0 = acos(min(1, 7.6 / |camera|)) + .1`) |
| 19 | 2851–2853 | point-size uniforms from `bufH` |
| 20 | 2856–2881 | walk only, near water: mirror camera, oblique near plane, reflection pass → `rtRefl`; `waterMat.uniforms.refl/look` eased in both modes |
| 21 | 2882–2884 | `guitar.visible`, `me.visible`, `mirrorLight` off |
| 22 | 2885–2887 | `setRenderTarget(rtScene); clear(); render(scene, camera); develop()` |
| 23 | 2888–2890 | `Q.after()`; `eviFace(t)`; `perf` |
| 24 | 2891 | first frame only: `ready = true`, `hero.classList.add('has-world')`, a pending "Play" is honoured |
| 25 | 2892 | `loop()` |

Loop control:
- `loop()` (2894): `if (!raf && (visible || mode === 'walk') && !document.hidden) raf = requestAnimationFrame(frame)`.
- `wake()` (2895): `clock.getDelta()` (drops the time spent paused) then `loop()`.
- `IntersectionObserver` on the hero, `rootMargin: '120px'` (2896): sets `visible`, wakes when it comes back. Off
  screen and not walking → no frames at all. Walking keeps the loop alive regardless.
- `visibilitychange` (2897): wake when the tab returns. (A second listener at 2138 only pauses the music.)
- `onScroll()` (2918–2927) wakes while the dive is in view; `enter()` wakes (2232).
- Time step: real time clamped to 50 ms per frame — below 20 fps the world runs in slow motion.
- Start sequence (2935–2939): `resize()`; governor start level; `pose(0, {})`, `placeMe()`, `holdGuitar(0)`; `loop()`.

## 7. `window.__world` (2945–2949)

Keys as measured with `Object.keys` (duplicates in the literal collapse): `dbg, player, me, bones, THREE, grassChunks,
SITQ, GQ, guitar, CHORDS, PLACES, inside, openJournal, toMenu, setSound, muted (getter), home, homeAct, homeLoad,
openHatch, meteor, sitByFire, enterPlace, keys, ROOM, Q, STATIONQ, station, buildStation, DOORQ, HATCHQ, CHAIRQ,
buildDoor, buildHatch, buildChair, gems, say, sayDone, dive, setDive, menuTalk, indoors, outside, reachArm, goInside,
takeLift, elev, acts, mixer, TUNE, travelTo, music, DOOR, HATCH, phone, phoneSeat, ring, sitToPlay, standUp, SONGS,
sitting (getter), jump (getter), land, LAKES, lakeAt, route, go, planetParts, landU, waterMat, FIRE, at, mirror,
toRiver, exitMirror, water, ground, POSE, info, perf, gov, ease, scene, camera, restCam, renderer, film,
lights { key, rim, hemi, fireLight, fireFill }, mats (= M), cam, REST, enter, leave (= leaveWalk), obstacles,
mode (getter), resize (forces `cssW = 0`), step(n, dt)`.

Rendering-relevant ones: `renderer`, `scene`, `camera`, `restCam`, `film` (the ShaderMaterial; `film.uniforms`),
`lights`, `gov`, `ease`, `perf`, `dbg`, `resize`, `step`, `meteor`, `waterMat`, `grassChunks`, `planetParts`, `mats`.
Not exported: `rtScene`, `rtB`, `pre/down/up`, `develop`, `skyMat`, `starMat`, `stars`, `sky`, `moon`, `zen`, `LIT`,
`uTime`, `keyDir`, `sunDir`, `lite`, `calm`, `frameNo`. (The sky material can be reached by traversing `scene` for a
mesh whose material has `uniforms.sun`.)

Other globals: `window.__trees` (420), `window.__forest` (969), `window.__uljoSoundOff` (114, 2145).
Outside users of `__world`: `assets/js/main.js` 882–890 (`FIRE`, `me`, `camera` — campfire sound by distance) and
3227–3228 (`mode`, `toMenu`); about fifty scripts in `tools/check/*.py` (`player`, `Q`, `step`, `dbg`, `renderer`,
`planetParts`, `perf`, `gov`, `camera`, …).

## 8. Draw calls and triangles (measured, title screen, mode 'rest')

Desktop path (`planet-hq.glb`), 4-core test machine → governor level 1, buffer 864x612, MSAA 4. Scene graph: 224
children of `scene`, 481 drawables in total, 133 visible and in the frustum; `renderer.info`: 136 geometries,
21 textures, 37 programs.

| what (main pass) | draws | triangles drawn / total |
|---|---|---|
| planet chunks (28 `planetParts`) + 10 camp firs (`YARD`), material `Material_0`, cast + receive | 24 of 38 | 417,176 / 482,656 |
| grass blades, `InstancedMesh` chunks, 30 triangles each, 16,000 instances | 9 (16 pass the horizon test, 12 hidden) | 352,620 / 480,000 |
| prop grass tufts (`Grass`, alpha-tested), 58 triangles each, 9,000 instances | 9 (16 / 12 hidden) | 264,422 / 522,000 |
| scatter (flowers, mushrooms; 861–870), 2 `InstancedMesh`, 186 instances, `frustumCulled = false` | 2 | 171,096 |
| forest firs (948–970), 1 `InstancedMesh`, 43 x 3,376, `frustumCulled = false`, no cast | 1 | 145,168 |
| character (`SkinnedMesh`, `BakedMaterial`) | 1 | 21,169 |
| other meshes in groups (guitar, chair + phone, door, lanterns, fire logs, stones …) | 69 | 43,612 |
| `air` shell (zero output) | 1 | 12,096 |
| sky | 1 | 2,976 |
| water skin | 1 | 2,016 |
| trail ribbon + hatch patch (transparent) | 2 | 1,970 |
| glows, flames, blob, one meteor quad | 9 | 18 |
| points: stars 2,000; sparks 34 + fireflies 50; smoke 22 | 4 | 2,106 points |
| **main pass total** | **133 objects, 138 draw calls** (multi-material meshes) | **1,434,339** |

| frame type (whole frame incl. 10 blits) | draw calls | triangles |
|---|---|---|
| no shadow refresh | 148 | 1,434,349 |
| + key shadow (every 3rd frame at rest) | 220 (+72) | 1,972,830 (+538,481) |
| + fire shadow (every 4th frame at rest, 6 cube faces) | 276 (+128) | 3,310,459 (+1,876,110) |
| both | 348 | 3,848,940 |

Average at rest ≈ 2.08 M triangles per frame. Lite path (`planet.glb`, MSAA 2, 8 blits): main pass 138 calls /
733,880 triangles (planet + firs 169,979; prop grass 126,208; blades 112,050; scatter 171,096; forest 70,692); key
shadow +72 / +259 k; fire shadow +128 / +875 k.

Walk mode (desktop path, level 0, 960x600, just after standing up beside the pond): reflection pass 91 calls /
826,738 triangles into 640x400 every frame; main pass 133 calls / 1,364,990; on every second frame both shadow maps
are redrawn in the same frame → 435 calls / 4,606,673 triangles (the other frames 234 / 2,191,738).

Real frame time on this machine (4 cores, SwiftShader; best of 2 after a warm-up; `gl.finish()` + 1-pixel read):

| configuration (864x612 unless noted) | desktop path | lite path |
|---|---|---|
| as loaded (level 1) | 4.1 s | 3.5 s |
| grass instance counts set to 0 | 2.8 s | 2.7 s |
| the 28 planet chunks hidden | 2.3 s | 1.7 s |
| forest + scatter hidden | 4.0 s | 3.2 s |
| `dbg.scale = .45` | 2.6 s | 1.8 s |
| level 4 (576x408, no shadows, 55 % grass) | 2.1 s | 1.7 s |

So in tests the planet's fragment shading (standard material + normal map + 12 lights + 2 shadow lookups, large
screen coverage) and the grass are the two big costs; triangle count of the planet matters less than its pixels.
First `has-world` took about 27 s after navigation.

## What breaks if the fused planet mesh is no longer loaded

Only what concerns the rendering backbone:

1. **The whole scene fails to start** if the load is simply removed: the planet promise is one entry of the
   `Promise.all` (126); a rejection, or `src === null` at 375–377 (`src.geometry` throws), rejects `start()` and
   `fallback()` shows the painted clip. The pre-fetch list (89) also names the file. Replace the entry and the block
   374–439 together.
2. **Shadows.** The 28 chunks and the 10 camp firs are the only large casters and receivers. New terrain needs
   `receiveShadow = true`, new props `castShadow = true`, or the picture goes flat. The key shadow box is ±13 m round
   `focus`, 80 m deep, 2048/1024 px (≈ 1.3–2.5 cm per texel); `bias -.0006`, `normalBias .035` were tuned on the fused
   mesh — re-check for acne/peter-panning on clean terrain and thin instanced foliage.
3. **Fire shadow cost.** The point-light pass draws every caster once per cube face it touches: today +128 calls /
   +1.88 M triangles. A planet-wide `InstancedMesh` with `castShadow` and `frustumCulled = false` (or one big bounding
   sphere) is submitted whole for each face and for the key pass. Keep planet-wide instanced sets non-casting (as the
   forest is, 968) or split them by region; let only what stands within 6.5 m of the fire cast into `fireLight`.
4. **Culling.** The 28-way split (421–438) exists only for frustum culling (24 of 38 drawn at the title). One terrain
   mesh = 1 draw call but always fully submitted, in the main, key-shadow, fire-shadow and mirror passes.
5. **What blooms, and the self-light floor.** The planet shader hook (387–398) adds to `totalEmissiveRadiance`:
   `bc * (lamp * 3.0 + gate * (2.6 + .7 * sin(uTime * 1.1 + vWp.y * 2.)) + .11) * uGlow` (396), where `bc` is the base
   colour, `lamp` picks warm-yellow pixels within `uHouse.w` = 3.7 m of the house (394) and `gate` picks blue-violet
   pixels within `uPortal.w` = 3.6 m of the portal (395). So (a) the lit windows and the portal are the only things on
   the planet that exceed the bloom threshold (.85) — a separate cabin needs its own emissive windows (about 3x their
   base colour) or they go dull; (b) every planet pixel carries a constant `.11 x base colour` of its own light — new
   terrain, rocks and trees without that term will read darker in shadow than the reference. (Props do the same by hand:
   `emissiveMap = map` with a small `emissive`, e.g. 138, 694.)
   `houseLight` (742) and `portalLight` (739) stay where they are (positions come from `at()`, `ground()` and
   planet.json), and keep lighting whatever replaces the mesh there.
6. **Exposure/grade were tuned on the fused mesh** (`roughness .9`, `envMapIntensity .5`, `normalScale .3`, 378–380).
   New PBR assets with different albedo levels will sit differently under `exposure 1.18` and the saturation x1.1.
7. **Programs.** Each new material is one more program compiled against 12 lights and 2 shadow maps (37 programs
   today); the first frame that shows it stalls. Keep materials few (one per atlas) and warm them up before the canvas
   fades in (the `has-world` class is set after the first rendered frame, 2891).
8. **MSAA and foliage.** `rtScene` is multisampled, but alpha-tested materials (prop grass today) do not use
   `alphaToCoverage`; new leaf cards will show hard, shimmering edges unless it is set on their material.
9. **Colour.** Scene targets are linear half-float; base-colour textures must be tagged sRGB (GLTFLoader does it;
   check KTX2 output), or they are washed out by the film pass's sRGB encode.
10. **Exports.** `__world.planetParts` and `__world.landU` are read by `tools/check/*.py` and iterated by
    `buildDoor/buildHatch/buildStation` (478, 505, 733). Keep `planetParts` an array (empty is safe).
11. Not affected: renderer creation, the bloom/film chain, `resize()`, the governor (`ease()` only touches
    `grassChunks`, `key`, `fireLight`, `film`), sky, stars, meteors, the environment map (built from the sky alone),
    the loop, `lite`.

## Hooks: where new code can attach

| need | where | notes |
|---|---|---|
| load new assets | add to the `Promise.all` (119–130); pre-fetch list (89); lazy loads through `loadGLB(path)` (133) | the renderer already exists (100), so a KTX2 loader can call `detectSupport(renderer)`; `assets/js/scene/loaders.js` is not imported by world.js yet |
| asset variant per device | `lite` (85) | fixed for the session; remember the 960x600 test viewport is lite |
| time in a shader | pass the shared `uTime` object as a uniform (`{ time: uTime }`) | updated at 2512; nothing to add in `frame()` |
| per-frame update, time only | right after 2512 | `t`, `dt`, `amp`, `walking` (2515) are in scope |
| per-frame update that needs the final camera | after 2694–2695, e.g. beside the grass horizon test and the point-size uniforms (2847–2853) | the camera is final here (after `dbg.spy`); this is also the place for LOD/culling of instanced props |
| last moment before drawing | just before 2885 | after the mirror pass, so anything set here is not in the mirror |
| after the picture is on screen | after `develop()` (2887), where `Q.after()` is | for read-backs |
| quality levels | `ease()` (1712–1724): add the switch for each level there | it must set the state for every level (it runs both ways). It does NOT run at start on strong machines: make the creation-time state equal to level 0, or call `ease()` unconditionally at 2936 (this would also settle the bloom .085/.17 split) |
| a new render target | create near 1660; size it in `resize()` (1756–1757) | `bufH` is the buffer height; `rtScene` has a depth buffer but no `depthTexture` — scene depth for soft water edges or soft particles needs one attached to `rtScene` (check it resolves with `samples > 0` in r160) or a separate depth pass |
| a new post pass | in `develop()` (1700–1706) between the `up` loop and `blit(film, null)`; build it with `pass(frag, uniforms)` (1657) | to reuse `rtScene` as input and output a second target is needed |
| look of the final image | `film` uniforms `bloom`, `exposure`, `dim` (`__world.film.uniforms`); vignette `.62` (1685), curve (1686), saturation `1.1` (1687), grain `1.8/255` (1695) are literals in the shader | `bloom` is overwritten by `ease()`, `ps2` by `develop()` |
| bloom threshold / softness | `thr = .85`, `knee = .5` in `pre` (1664); kernel shapes 1668, 1671–1672; `LEVELS` (1658) | |
| light levels | `LIT` (333) for hemi/key/moon/rim; 2577–2578 for the fire pair; 2838 for `zen`; constructors for the rest | writing `.intensity` from outside is undone at 2840 |
| light directions | `keyDir` (1641, elevation `.36` rad), `rimDir` (1642), offsets at 2834–2837 | the water glint copies `keyDir` at 1650 |
| shadow quality | 317–319, 327–329; per-level in `ease()` 1713–1715, 1720, 1722; refresh cadence 2841–2844 | |
| sky colours / sunset | `skyMat` fragment 249–255; sun position: the NDC constants at 1640 | rebuild the environment map (1643–1647) if the sky changes much |
| stars | counts 295 (`N = 900`) and 302 (`1100`), palettes 297 and 303, twinkle 267, size scale 2851 | |
| shooting stars | `meteor` (288), spawn rules 2698–2707, look 282–285 | `__world.meteor` |
| fog | 331 | custom `ShaderMaterial`s must opt in themselves (all current ones set `fog: false`) |
| environment light | 1643–1647; per-material `envMapIntensity` (`ENV`, 199) | |
| camera-facing sprites | `glow(color, size, power)` (226–229) pushes into `billboards`; all are turned to the camera at 2748 | additive, `renderOrder 5` |
| draw order | `renderOrder` values in use: -10 sky, -9 stars, -8 meteors, -5 air, 1 ground decals, 2 water, 3 smoke, 4 flames, 5 glows, 6 sparks/fireflies | |
| export for tests | the `window.__world` literal (2945–2949) | add `rtScene`, `LIT`, `uTime`, sky/star materials if tests need them |
| driving it in tests | `__world.step(n, dt)`; `__world.dbg.spy = (cam) => {…}`; `__world.dbg.scale = .45; __world.resize()`; `__world.gov.level = n; __world.ease()`; `index.html?mute`, `?flat` | counting draws: `renderer.info.autoReset = false; renderer.info.reset(); __world.step(1)`; the canvas has `preserveDrawingBuffer: false` — screenshot the page, do not read the canvas later |

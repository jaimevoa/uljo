# world.js — the planet mesh and the land data (audit map)

Scope: `assets/js/world.js` (2950 lines, everything inside `async function start()` from line 83) and
`assets/js/planet-trees.js` (103 lines). Line numbers are for the files as of branch `scene-rebuild`, commit 9a34997.
"Measured" = read from the running page (headless Chromium, SwiftShader) or computed from the data files with the same
formulas as the code. Everything else is read from the code.

## 0. Ten facts to know first

1. The planet mesh is ONE mesh, ONE material (`Material_0`), identity transform, already in game coordinates
   (metres, origin = centre of the lawn's dome, +Y = the camp's pole). No scale or rotation is applied in JS.
2. All gameplay (where the feet are, what blocks, where the camera may go, path finding) reads `planet.bin`, never the mesh.
   The mesh is only: what is drawn, what casts/receives shadows, the click-ray target, and the source of the fir geometry.
3. `planet.bin` has the OLD objects baked in: tree trunks, rocks, bushes, the house, the chair lump, banks, water all sit
   in the `free` (blocked) and `hull` (height) grids. Move or delete a prop visually and its invisible wall stays.
4. Positions are `unitDirection * radius`. Radius comes from `ground(dir)` (6.49..10.46 m), NOT from `R` (9.5).
5. `at(x, z)` = metres east (+x, right in the title picture) / south (+z, toward the title camera) of the fire, on the dome.
6. In the test viewport 960x600 `lite` is TRUE (`min(screen.width, screen.height) < 700`), so tests load `planet.glb`
   (250k tris, texture halved to 2048) and not `planet-hq.glb`. Pass `screen: {width:1920,height:1080}` to Playwright's
   `newContext` to get the desktop path. (Measured.)
7. The planet material adds `+0.11 * albedo` emissive to every pixel, lights the windows and the portal by colour key
   (shader hook, line 387). A new terrain/cabin without that hook is darker and has dark windows.
8. The forest firs and the 10 camp firs are cut out of the planet mesh at load time and use the planet's texture atlas.
   No planet mesh = no firs at all.
9. The house interior is a separate model in a separate place (`ROOM = (140, -300, 0)`), independent of the planet.
10. `about-world.js` and `ship.js` also load `planet.glb` / `planet-hq.glb`, and `about-world.js` imports
    `planet-trees.js` and reads `forest.json`. Do not delete or rename those files/exports.

## 1. Loads (world.js)

| line | what | notes |
|---|---|---|
| 50-81 | `loadModels(url)` | reader for `world.bin` (own format: u32 header length, JSON header, typed arrays) -> `{ geo, head }` |
| 84 | `calm` | `prefers-reduced-motion` |
| 85 | `lite` | `(pointer: coarse)` OR `min(screen.width, screen.height) < 700` |
| 88-92 | intro prefetch | only if `[data-intro]` exists and not `calm`: fire-and-forget `fetch` of world.bin, props.glb, character-hq.glb, planet(-hq).glb, planet.bin, chair.glb (not planet.json), then waits 1150 ms |
| 93-95 | `R = 9.5`, `V()`, `UP = (0,1,0)` | |
| 100-109 | renderer | created BEFORE the loads (so `assets/js/scene/loaders.js: makeLoader(renderer)` can be used in the same Promise.all); `localClippingEnabled = true` (109) |
| 117 | `draco` | `DRACOLoader`, decoder path `assets/vendor/draco/`; disposed at 131 |
| 118 | `get(path, as)` | `fetch` + `r[as]()`; throws on !ok |
| 119-130 | `Promise.all([...])` | destructured as `[{ geo, head: info }, props, charFile, planetFile, landBuf, landInfo, chairFile]` |
| 133 | `loadGLB(path)` | lazy loader with its own Draco instance (home.glb, station.glb, ...) |
| 134 | `prop(name)` | meshes under a named node of props.glb |
| 135-141 | props.glb material tweaks | envMapIntensity .55, metalness 0, alphaTest .5 for Leaves/Grass, anisotropy 4 |

The seven loads (120-129), all relative to `assets/js/`:

| # | var | URL | fallback | content |
|---|---|---|---|---|
| 0 | `geo`, `info` | `../models/world.bin?v=10` | none (start() rejects -> `fallback()` video) | meshes pine0-2, bigtree, rock0-2, fire, embers, grass, evi_body, evi_wing_u/l, flower, mushroom. Used today: `geo.fire` 972, `geo.embers` 973, `geo.flower` 871, `geo.mushroom` 872, `geo.evi_*` 1567-1597. pine/bigtree/rock/grass are UNUSED |
| 1 | `props` | `../models/props.glb?v=4` | none | nodes grass0, grass1, grass2, guitar, phone. Used: `prop('grass2')` 762, `prop('phone')` 709 |
| 2 | `charFile` | `../models/character-hq.glb?v=1` | none | Jaime (other reader) |
| 3 | `planetFile` | `lite ? reject : planet-hq.glb?v=3`, `.catch` -> `planet.glb?v=8` (line 126) | planet.glb; if that fails too start() rejects | the fused planet |
| 4 | `landBuf` | `../models/planet.bin?v=8` (ArrayBuffer) | none | land grids, section 2 |
| 5 | `landInfo` | `../models/planet.json?v=7` | none | lakes, trail, portal, section 3 |
| 6 | `chairFile` | `../models/chair.glb?v=1` | `.catch(() => null)` | armchair + phone (hidden since pass 101, but still cuts the planet, 6.6) |

Any rejected load (except chair) makes `start()` throw -> line 34 `fallback()` -> the hero shows the video clip (`.no-world`).

Files (measured with gltf-transform):

| file | size | verts | tris | node / mesh / material | textures |
|---|---|---|---|---|---|
| planet-hq.glb | 8.79 MB | 775,990 | 625,887 | `planet` / `planet` / `Material_0`, T=0 R=identity S=1 | baseColor 4096² WebP, normal 2048² WebP |
| planet.glb | 5.90 MB | 370,525 | 249,998 | same | same |

Both: Draco + `EXT_texture_webp`, attributes POSITION, NORMAL, TEXCOORD_0, u32 indices, material roughness .9, metallic 0,
doubleSided true, no metallicRoughness/emissive/occlusion texture. Bounding box x [-9.23, 10.36], y [-7.21, 14.81],
z [-11.49, 9.57]; vertex radius 6.80 .. 15.22 m. The planet is NOT a sphere: only the top lawn is a dome of radius 9.5.
"The middle of the whole body" is hard-coded twice as `(.9, 1.4, -.05)` (air shell 941, tower view look-at 2650).

What `lite` changes (all places): 89 (prefetch name), 126 (planet.glb instead of planet-hq.glb), 317 (key shadow map 1024 vs
2048), 327 (fire shadow 256 vs 512), 379 (planet texture anisotropy 4 vs 16), 381-385 (planet baseColor redrawn to a 2048²
canvas), 763 (grass tufts 4200 vs 9000), 830 (blades 5200 vs 16000), 882 (water mirror 384x256 vs 640x400), 1040 (character
anisotropy), 1658 (bloom levels 4 vs 5), 1660 (MSAA 2 vs 4), 1713 (shadow size in `ease`), 1753-1754 (pixel cap 1.4 M vs
3.6 M, DPR cap 1.5 vs 2), 2480 (passed to quests.js), 2936 (starts at quality level 1).

## 2. planet.bin (524,316 bytes) — the land grids

Written by `tools/blender/build_planet_v2.py` (not in this repo checkout). Read at world.js 174-192 (`land`) and
planet-trees.js 11-21 (`makeGround`, ground only). Little-endian.

| offset | type | name in code | value | meaning |
|---|---|---|---|---|
| 0 | 4 bytes | (never checked) | `ULJP` | magic |
| 4 | u16 | `W` | 512 | columns |
| 6 | u16 | `H` | 256 | rows |
| 8 | f32 | `tmin` | 6.485838 | ground radius for byte 0 (m) |
| 12 | f32 | `tstep` | 0.0155672 | metres per byte step of the ground grid |
| 16 | f32 | `hstep` | 0.05 | metres per byte step of the hull grid |
| 20 | f32 | `smin` | -0.5 | free distance for byte 0 (m) |
| 24 | f32 | `sstep` | 0.0098039 (= 2.5/255) | metres per byte step of the free grid |
| 28 | u8[W*H] | `T` | 0..255 -> 6.486..10.455 m | ground: radius of the ground along that direction ("where his feet are") |
| 28+n | u8[W*H] | `HU` | 0..110 -> 0..5.5 m | hull: height ABOVE the ground of the top of whatever stands there (roofs, crowns, rocks) |
| 28+2n | u8[W*H] | `SD` | 0..255 -> -0.5..+2.0 m (clamped both ends) | free: signed distance in metres to the nearest thing in the way; negative inside it |
| 28+3n | u8[W*H] | `KD` | 0, 1, 2 | kind of ground: 1 lawn, 2 water, 0 neither (rock, dirt, house floor...). Tested as bit flags `& 1`, `& 2` |

n = 131,072. Row-major, index `c = j * W + i`.

Direction -> cell (179, same in planet-trees.js 16): the grid's poles are on the ±X axis (off the lawn), so the camp
sits on the grid's equator where cells are square.

```
fu = (atan2(d.z, d.y) + PI) / (2 PI) * W - 0.5      // column, longitude round the X axis; wraps
fv = acos(clamp(d.x, -1, 1)) / PI * H - 0.5          // row, 0 at +X, H-1 at -X; clamped
```

- `UP` (0,1,0) -> fu = 255.5, fv = 127.5 (between four cells). +Z -> column 383.5, -Z -> 127.5, -Y (underside) is the seam (column 0/511).
- Cell centre -> direction (`land.dirOf`, 191): `th = (j+.5)/H*PI`, `ph = (i+.5)/W*2PI - PI`, `dir = (cos th, sin th cos ph, sin th sin ph)`.
- Cell size: 2π·9.5/512 = 0.117 m along a row at the grid equator (shrinks by sin th toward ±X), π·9.5/256 = 0.117 m along a column.
- `tap(A)` (180-184): bilinear, wraps in i, clamps in j. `cell(d)` (185): nearest cell.

The `land` object (186-191) and what each member is used for:

| member | definition | consumers (world.js lines) |
|---|---|---|
| `land.ground(d)` = `ground` (193) | `tmin + tap(T) * tstep` | 196 FIRE, 371 uHouse, 413 yard firs, 554 FIELD, 571 trail ribbon, 603 lanterns, 651/654 gems, 662 race gates, 690/698 chair, 722 station, 742 house light, 775/839 grass, 865 flowers, 877-878 place glows, 925 water mesh, 946 fire, 964 forest, 1346/2269 player.dip, 2520 per-frame foot height, 2570 blob shadow, 2665 mirror camera, 2860 mirror plane; quests.js 473-954 (the car) |
| `land.hull(d)` | `ground + tap(HU) * hstep` | 503 hatch top, 877 place glows, 1028 fireflies, 1924 zoom camera end, 2610 title dive ray-march, 2635/2637 follow-camera pull-in; quests.js 533, 921 |
| `land.free(d)` | `smin + tap(SD) * sstep` | 600 lantern side, 773/837 grass (>= .1), 871-872 flowers (> .2/.3), 958 forest (>= .7), 1806 shore search (> .27), 1846 route string-pull (>= .215), 1871, 2462-2472 body collision; quests.js 450-557 |
| `land.kind(d)` | `KD[cell(d)]` (nearest, no blend) | 773/837/871/872 lawn only (`& 1`), 958 no firs on water (`& 2`); quests.js 524 |
| `land.cell(d)`, `land.dirOf(c, out)` | nearest cell / its centre | 1829, 1870-1871 (`route`) |
| `land.W, H, SD, smin, sstep` | raw | 1825-1856 (`route` reads `SD` bytes directly) |

`makeGround(buf)` (planet-trees.js 11-21) returns a function identical to `land.ground`. Only about-world.js uses it.

What "in the way" means (README, pass 67): walls and trunks (a step of more than 0.42 m within a foot), anything knee-high
standing out of the ground, a branch or roof lower than 1.75 m, water. `planet-manual.json` (not in the repo) widened twelve gaps.

Measured statistics:

- Share of the sphere by kind: lawn 73.8 %, neither 23.0 %, water 3.2 %. Walkable (`free >= .24`): 49.3 %.
- `ground(UP)` = 9.4631 (planet.json `pole` says 9.461). Ground under standing things is smooth (mean |T - 9x9 median| = 0.7 cm
  in the open, 2-3 cm under blocked cells): the T grid is the ground WITHOUT trees/house/bushes; low rocks and banks are partly in it.
- Hull heights: 86 % of cells 0-0.5 m; tallest 5.5 m. Cells that are open but under a crown: 92 of the 69,632 sampled
  (rows 60..195) (hull > 0 nearly always also means blocked).
- T is 8-bit: 1.56 cm height steps on a 11.7 cm grid. Normals taken straight from it are terraced; smooth before shading.
- Inside the lakes T is the model's painted water surface, not a lake bed: lake 1 profile along map z = 4.41 reads
  9.18..9.33 (level 9.244). There is no basin in the data.

Chart of the camp from the grids (0.5 m per character; x = east, rows = z, top row is far from the title camera, which
looks in from below the bottom edge at x = 0, z = +15.4). `.` open lawn, `,` open non-lawn, `x` free < 0.24 (too tight to walk),
`#` blocked, `T` blocked and hull > 1.5 m (trees, the house), `~` water. `F` fire, `S` seat, `D` door, `h` hatch,
`L` near lake centre, `l` far lake centre, `G` station.

```
     x   -10       -5        0         5         10
         |         |         |         |         |
 -11.0 xxx.x...x##xx###TTTTTTTxxx#xxxx.,,x#x,.#x#####x,,,,,
 -10.5 .....xxx.x...xx#TTTTTT#..x.##xxx,x####x.xx###xx,,,xx
 -10.0 ....x###x.,x#x##TTTTxx...##xx##xx######xxx####x,,,,x
  -9.5 xx.x####xxT#TT#Txxxx.....xTxx###Tx#x###.xxx#x,,,,,,,
  -9.0 x..####x..xTTTTTxT......xTTTTTTTTT..xxxxxxx#x,,xx,,,
  -8.5 xxxx##x..x#TTTT#TTx.....TTTTTTTTTTx.xx.x##x#x,,,x,,,
  -8.0 ##xxx,x...x#TTT#Tx..#x..#TTxxxTTTTxx.xxx##x#x.x,,,,,
  -7.5 #####..x...TTTTxTx.x##x.##x.#TTTTTTx.xx.###x..,,,,,,
  -7.0 ###,x.#x..xTTTTx.x####x####x#TTTTxxx.xxx~~x,xxxxx,,,
  -6.5 ###,.,x,..#TTTx#.x#x.xxx#####TTTxxx.x~~~~~~x~~~~~x#,
  -6.0 ##xx......xxxTT.....x###########x..x~~~~~~~~~~~~~~~#
  -5.5 xx........xx.xxxxxxx############.x.x~~~~~~~~~~~~~#~~
  -5.0 xx.........x.T.xTTT#x#T####TTT##xxx,,x~~~~~l~~~~###x
  -4.5 #x.xx,.....xTTTTTTTTxxxT#TTTTT##xx#xx~~~~~~~~~~~###~
  -4.0 xxx.,.....x#TTTTTTTT..TTTTTTTT#xx.#xxx~~~~~~~~~~#~##
  -3.5 xxx.....xxTTTTTTx##x..xxTTTTTTT##x...x~~~~~~~~#~~~##
  -3.0 x,.x..x.#TTTTTT#.....#x##TTTTTT##....##~~~~~~#######
  -2.5 x..xx...TTTTxTxxTx...x###TTTTTT#x.xx.####~#~#######x
  -2.0 ..xx#x.xTTT#.xxTTTx...###TTTDx##x.xxx####~~~#######x
  -1.5 ...xxx.xTT#xxxTTTTTxT#x##xxxx,xxx..x##xx###x#x,,xxx,
  -1.0 xx.....xT##x###TTTT#T#.xxxxx.,,,,.xx##xx#x,,xx#xxx.,
  -0.5 x......xx..xTTT#######....xx.,,,,...x,x##x,,x,xx#xx#
   0.0 ##x.....xx.xTTTT####x.F.S....,,,,...xx####x##xxx#xxx
   0.5 ##x....x##xxTTTT####x.x...x..,,,,,.xxxx##xx#####,,xx
   1.0 ##xx,..xTTTxxTTTx#xx......###xxx,,.xxx##########xxxx
   1.5 ##xx..x#TTTxxxT#xTTxxxxxx.###,xh,x.xxx#########x,x,x
   2.0 #xxxx.xx.TTxxTTx#TTT#~~~~x.xx.,,,,..#####x###x,x,,,,
   2.5 ###x........#T##TTTT~~~~~~x#..,,x,.x#####x##x,x,,,,,
   3.0 ##x......xxxxT##TTTT~~~~~~x#.......xx#xx,xx,x,,,,,,,
   3.5 ##xxx....x#TT#xxTT##~~~~~~xxx###x....,,,x,,,,,,,,,,,
   4.0 #x..xx...#TTTTx#####~~~~~~~#x##xx.,..xx,,,,,,,,,,,,,
   4.5 ##x###x..xTTTTx######~~L~~##xxxxx....##,x,,,,,,,,,,,
   5.0 #######x..#T#x#xx###~~~~~~~~#x.x.....x##x,x#x,,,,,,,
   5.5 ##xx####..xx..x.##T#~~~~~~~~#x#x.....x#x,xxx,,,,,,,x
   6.0 xxxxx###.x....x##TTT#~~~~~~~#x##.....x##x#x#xxxxxxxx
   6.5 xx##xx##xx.,..x#TTTT###~~~~~####xxx..x#xx#x##xx##x,x
   7.0 xx########x,x###x#######~~~####x#x..x,##xx####xxxx,#
   7.5 ..xxx#####x##############T#####x#x...x######xxxx,xx#
   8.0 xxxxxxxx...xx.x#TT###x#########xxx...xx#############
   8.5 ##x#x####x.....####xxx###TTT###x##x..,,x############
   9.0 x###xx####x.....x#x.xxx##TT###xxx#.xx..x############
   9.5 .,x##.xxxx......,.x#x###x###xxxx##xxx.x#############
  10.0 #x,xx.............xxx##xxxx#######xx..x#############
  10.5 ####.xx.............x#x...#######x...xx#############
  11.0 ##x#x.xx..........,.xxx...###xxx#....xx#############
  11.5 x#xx#x###x..............x,xx.xx#x....x##############
  12.0 .xxxx#####.............,,.x...x..,..x###TT##########
  12.5 .x########................x........xx##############.
  13.0 .x#########x........................x#######T####xx.
  13.5 .x#########x.......G..........x.....x######T###x#xx.
  14.0 ,xx########x..............,......xxxxx########xx#x..
  14.5 ...xx######xx............x.......x###########xxxxx..
  15.0 ...xx##xxxxx...........xx........xx#x#x######x..x.,.
  15.5 ...x#####xxx..........xx........x#x#xx.x###xx.......
```

## 3. planet.json (3,188 bytes) — every field

| field | value | read at | meaning |
|---|---|---|---|
| `R` | 9.5 | never (world.js hard-codes `R` at 93) | dome radius |
| `pole` | 9.461 | never | ground radius at the pole |
| `trail` | 83 unit vectors `[x,y,z]` | 194 -> `TRAIL` (normalised again) | the lantern path, 40.7 m: starts exactly at `SEAT` (map 1.06/0.14), loops round the fire, runs east then south past the near lake (map 6.6/6.7, 6.9/10.7), over the horizon and ends at the far field (-0.656, -0.755, -0.017) |
| `lakes[k].c` | unit vector | 338 | lake centre direction |
| `lakes[k].level` | 9.41 / 9.244 | 339 (`level || R`) | radius of the water surface; used only for the mirrored head at 2669-2670 |
| `lakes[k].e1` | unit vector ⟂ c | 338; `e2 = c × e1` at 339 | zero-angle axis of the rim table |
| `lakes[k].rim` | 72 numbers | 339 | arc distance (m, along R) from the centre to the shore every 5°, angle = `atan2(n·e2, n·e1)` |
| `lakes[k].area` | 19.1 / 15.9 | never | m² |
| `portal.c`, `portal.r` | (0.95264, 0.13473, 0.27261), 9.913 | 367 | `PORTAL = c * r` = (9.444, 1.336, 2.702) |

Lake 0: c = (0.846, 0.357, -0.397) (map 10.4/-4.9), rim 1.17..3.87 m. Lake 1 (`HOME`, the one by the camp, picked at 353 as the
lake with the larger c.y): c = (0.057, 0.892, 0.448) (map 0.56/4.41), rim 1.32..3.12 m.

`assets/models/forest.json`: `{ note, spots: [[x, y, z, k, sy, yaw] * 43] }`. Not read by world.js. It is a copy of
`window.__forest.spots` (969) pasted by hand for about-world.js. Regenerate it if the forest changes
(`JSON.stringify({spots: __forest.spots})` in the console). Measured: the code reproduces the file exactly (43 spots).

`assets/models/planet-map.webp`: the old minimap picture; dead (the map element is removed at 1935, `mapEl = null` at 1936).

## 4. Coordinate conventions

- World units are metres. Origin = centre of the sphere the camp lawn lies on. `UP = (0,1,0)` is the campfire's pole (95).
- `R = 9.5` (93): radius of that dome. Used for arc-length <-> angle conversions (`angle * R`) and as the nominal radius
  in `plant()`. The actual surface radius is `ground(dir)`.
- A place on the planet is a unit vector `dir`; its world position is `dir * radius`.
- `at(x, z)` (154-159): azimuthal-equidistant map round the pole. `d = hypot(x, z)`, `a = d / R`,
  `dir = (sin a * x/d, cos a, sin a * z/d)`. x = metres to the right (east) of the fire as the title camera sees it,
  z = metres toward the viewer (south). `at(0,0) = UP`. The same function is duplicated in planet-trees.js 34.
- Inverse (955, `mapOf`, local to the forest block): `a = acos(d.y)`, `[a*R*d.x/q, a*R*d.z/q]` with `q = hypot(d.x, d.z)`.
- `plant(obj, dir, spin = 0, sink = 0)` (160-164): `position = dir * (R - sink)`,
  `quaternion = (UP -> dir) * rotY(spin)`. The idiom everywhere is `plant(o, dir, yaw, R - ground(dir) + e)`, which puts
  the object at radius `ground(dir) - e` (e > 0 sinks it into the ground).
- Local frames on the surface are built by hand: `ey = dir`, `ex`/`ez` from finite differences of `at()`, then
  `Matrix4.makeBasis(ex, ey, ez).setPosition(...)` (`framed()` 463, door 471-474, hatch 500-502, chair 698-701, station 722-726).
- The player (1346): `player.n` unit direction, `player.fwd` unit tangent, `player.h` height above the ground,
  `player.dip = ground(n) - R` (eased every frame at 2520). World position = `n * (R + h + dip)` (`placeMe` 1353-1359).
- Seeded dice: `rnd()` (148-149, seed 20260914), `rr(a,b)`, `anyDir()` (uniform direction). Every `rnd()` call shifts all
  later scatter (door planks 455-456, trail canvas 565-566, lanterns 603, gems 630, grass 772-779, 836-842, flowers 864-867,
  flies 1028). The forest uses its own generator (953, seed 20261202) so it does not disturb the rest.

## 5. Named places and constants

Ground / hull / free are measured from planet.bin at that direction.

| name | line | definition | map x/z | notes |
|---|---|---|---|---|
| `CAMP` | 172 | `at(.7, -.2)` | 0.7 / -0.2 | middle of the clearing; only used by `campDist` |
| `WALL` | 172 | 7.3 | | DEAD (pass 104's wall radius; no reader) |
| `campDist(d)` | 173 | `acos(d·CAMP) * R` | | only at 959 (no forest fir within 5.6 m) |
| `FIRE` | 196 | `(0, ground(UP) + .25, 0)` = (0, 9.713, 0) | 0 / 0 | fire lights 2576-2578, sparks/smoke 2584-2590, water glint uniform 886, REST camera 1617-1619 |
| `SEAT` | 1344 | `at(1.06, .14)` | 1.06 / 0.14 | where he sits; ground 9.394; `seatFwd` 1345 = (-.42, 0, 1) made tangent. Reset at 2269. `focus` 2500 |
| `PLACES[0]` lab | 358 | `dir at(2.6,-3.0)` (the house body), `spot at(3.5,-.8)`, `eye [at(3.05,-2.0), 1.05]`, near 2.9, pick 3.0, zoom 3.1, rise .3, href `#work` | 2.6 / -3.0 | ground 9.226, hull 12.489 (the house is ~3.3 m tall). E -> zoom -> `goInside` |
| `PLACES[1]` about | 359 | `dir HOME.c`, near 1.0, href about.html | 0.56 / 4.41 | distance = distance to the shore of EITHER lake (`placeDist` 363). Hard-coded as `PLACES[1]` at 2183-2184 |
| `PLACES[2]` studio | 360 | `dir at(4.7,1.65)`, `spot at(4.65,3.0)`, eye height .1, near 1.9, pick 1.25, href studio.html | 4.7 / 1.65 | the hatch. Prompt suppressed at 2769, but a click within 1.25 m still walks there and calls `openHatch()` (2353 -> 1908) |
| `PLACES[3]` contact | 361 | `dir at(2.6,1.25)`, `spot at(3.5,.95)`, near 1.6, pick .95 | 2.6 / 1.25 | chair/phone; hidden (`NO_PHONE` 715). free = -0.49 there: the old chair lump still blocks |
| `PLACES[4]` portal | 370 | `dir PORTAL normalised`, `spot at(10.75,3.75)`, near 3.5, pick 2.5, href play.html | 13.1 / 3.75 | pushed after the array literal |
| place fields | 356 | `dir` the thing, `spot` where he stands, `eye [dir, height]` -> `p.look` (878), `near` prompt radius, `pick` click radius, `zoom`/`rise` camera end, `tag` map label side, `tint`, `glow` (877, forced to 0 at 2788) | | |
| `placeDist(p, n)` | 363 | lake: `max(0, -lakeAt(n))`; others `angle * R` | | 2346, 2353, 2767 |
| `LAKES` | 337-340 | `{ c, e1, e2, rim, level }` per lake | | water mesh 920-929 |
| `lakeAt(n)` | 342-352 | metres inside the nearest lake's rim (negative on land); skips lakes with `n·c < .3`; sets `lakeAt.lake` | | 363, 958 (firs keep 0.7 m off), 1798, 2669, 2786 (wet footstep > -.35), 2856-2860 (mirror on within 2.6 m) |
| `HOME` | 353 | lake with the highest `c.y` = lake 1 | | 359 |
| `PORTAL` | 367 | (9.444, 1.336, 2.702) | 13.1 / 3.75 | 368 `uPortal` radius 3.6; 739 light; 740 glow |
| `TRAIL` | 194 | 83 directions | | ribbon + lanterns 560-609, gems 654, forest keep-out 959, quests.js |
| `onTrail(d, w)` | 195 | `TRAIL[i].dot(d) > .999 && angle * R < w` for any trail POINT (points are 0.33..0.50 m apart). The `.999` pre-test caps the reach at `acos(.999) * R` = 0.425 m, so every `w` used today behaves as 0.425 (measured: true up to 0.425 m beside a point, 0.405 m beside a segment middle) | | 773/837 grass (.95, only where `d.y < .97`), 871 flowers (.9), 959 firs (1.9). Consequences: grass grows on the outer part of the 1.45 m ribbon; six forest firs stand within 1.9 m of the trail, the closest 0.50 m from its centre line (fir #25, `k` 1.25, obstacle circle .63 m, on the far side at `TRAIL[75]`) |
| `FIELD` | 553-557 | `c = normalize(-.658, -.752, -.032)`, `g0 = ground(c)` = 7.217, `e1`, `e2`, `dirAt(ang, dist)` | far side | tower 634-655 (15 platforms, .95 m steps, ring radius 2.3), race 656-667 (8 gates at 5.4 m), 959 (no firs where `d·c > .93`), 2420, 2771-2773, 2807 |
| `obstacles` | 858 | `[{ dir, rad }]` circles | | fire rad .5 (947); forest firs rad `.34 * k` (965); quests.js adds 4 for the car (286-287). Measured length 48 |
| `STATIONQ` | 719 | `{ x: -1.5, z: 13.7, yaw: PI, hx: 1.4, hz: 1.175, lift: .1, tall: 1.9 }` | -1.5 / 13.7 | car platform south of the near lake; ground 8.951 |
| `station` | 720 | Group, `matrixAutoUpdate = false`; `userData = { ex, ey, ez, mid, top, q, dir }` (730) | | quests.js parents the slab, car, pump, roof to it |
| `inStation(d, pad = .2)` | 736 | inside the platform rectangle + pad | | 773, 837, 871, 959 (pad 1.6) |
| `DOORQ` | 466 | section 6.7 | 3.0 / -2.1 | |
| `HATCHQ` | 495 | `{ x0: 4.09, x1: 5.28, z0: 1.04, z1: 2.39, yaw: .03, dx: 0, dz: 0, lift: 0, grow: .06 }` | centre 4.685 / 1.715 | |
| `CHAIRQ` | 686 | `{ x: 2.56, z: 1.18, spin: -.9, size: 1.1, sink: .03, cut: [.78, .8, .8, .13] }` | 2.56 / 1.18 | |
| `ROOM` | 1350 | `V(140, -300, 0)` | off-planet | house interior origin, 6.13 |
| `REST` | 1617 | `pos (0, FIRE.y + 2.2, 15.4)`, fov 22.5; `REST_AIM` 1619 = FIRE lerped .55 toward SEAT | | title camera (other reader); depends on FIRE and SEAT |
| houseLight spot | 742 | `at(3.3, -1.5) * (ground + 1.3)` | 3.3 / -1.5 | |
| uHouse centre | 371 | `at(2.4, -3.3) * (ground + 1.7)` = (2.725, 10.113, -3.746), radius 3.7 | 2.4 / -3.3 | |
| house zone | planet-trees.js 53 | `d.y > 0 && .95 < mapx < 4.4 && -5.4 < mapz < -1.4` | | the cabin's footprint as the tree cutter sees it |
| fir to copy | planet-trees.js 41 | `FIRD = at(-2.15, 6.1)`, radius 1.7 m | -2.15 / 6.1 | ground 9.677, hull 12.651 |
| title keep-out | 961 | `dir.y > 0 && mapz > 3.6 && |mapx| < 6.5` | | no forest fir between the title camera and the camp |

## 6. The planet block and everything attached to the mesh

### 6.1 Material (374-385)

- 375: `src` = the last mesh found in `planetFile.scene`. 377: `g0 = src.geometry.clone().applyMatrix4(src.matrixWorld)`
  (identity in practice), `mt = src.material` (`MeshStandardMaterial` named `Material_0`).
- 378: `side = FrontSide` (the file says double-sided), `metalness = 0`, `roughness = .9`, `envMapIntensity = .5`.
- 379: `map.anisotropy = lite ? 4 : 16`. 380: `normalScale.set(.3, .3)` (the bump map is mostly noise).
- 381-385 (lite only): base colour image redrawn into a 2048² canvas, `ImageBitmap.close()`, `map.needsUpdate`.
- Measured at runtime: map 4096² (desktop) / 2048² (lite), `flipY false`, sRGB, normal map present.

### 6.2 Shader hook `planetHook(sh, cut)` (387-398) and the `landU` uniforms (366)

`landU` = `{ uHouse: vec4, uPortal: vec4, uGlow: 1, uCutA, uCutB, uCutC, uCutD: mat4 (initially scale 0 = cuts nothing) }`,
plus the shared `uTime` (145). Exposed as `window.__world.landU`.

- Vertex: adds `varying vec3 vWp` = world position (after `<begin_vertex>`).
- Fragment, after `<clipping_planes_fragment>`, only when `cut` is true: `discard` if `vWp` is inside any of the four boxes
  (`uCutX` maps world -> the box's unit cube; test `all(lessThan(abs(p), vec3(1.)))`).
- Fragment, after `<emissivemap_fragment>`, with `bc = diffuseColor.rgb` (albedo, linear):
  - `lamp = smoothstep(.5,.85,bc.r) * smoothstep(.3,.55,bc.g) * (1 - smoothstep(.3,.6,bc.b)) * (1 - smoothstep(uHouse.w*.8, uHouse.w, distance(vWp, uHouse.xyz)))`
    -> warm yellow texels within 3.7 m of the house centre glow (the windows).
  - `gate = smoothstep(.02,.22,bc.b - bc.g) * smoothstep(.12,.5,bc.b) * (1 - smoothstep(uPortal.w*.7, uPortal.w, distance(vWp, uPortal.xyz)))`
    -> blue-violet texels within 3.6 m of the portal glow.
  - `totalEmissiveRadiance += bc * (lamp * 3.0 + gate * (2.6 + .7 * sin(uTime * 1.1 + vWp.y * 2.)) + .11) * uGlow`.
    The `+ .11` is global: every planet pixel emits 11 % of its albedo ("keeps a little of its own colour in any light").
- 399: `mt.onBeforeCompile = (sh) => planetHook(sh, false)`. 400: `cutMat = mt.clone()` with `planetHook(sh, true)`.
  Two shader programs; only parts near a cut pay for the four box tests.
- `uGlow` is never animated anywhere (a free global dimmer). The windows and the portal are part of the fused mesh; there
  is no separate window, lantern or chimney object, and no chimney smoke (the only smoke is the campfire's, 1026).

### 6.3 `swapTrees(THREE, g0, mt, ground, R)` (planet-trees.js 32-92; called at world.js 408)

Mutates `g0` (replaces its index) and returns `{ geo, top, cut, tris }` or `null` (no texture image, no uv, nothing found, or an exception).

1. Draws `mt.map.image` into a 1024² canvas and reads it back (38-40).
2. Per vertex (44-54): weld id (position rounded to 1/1500 m), `hgt = |v| - ground(dir)`, texel colour -> `kind` bits:
   1 orange (`r > 150, 80 < g < 215, b < 110, r > 1.12 g`), 2 green (`g > 1.05 r, g > 1.05 b, g < 140`), 4 blue (`b > 1.08 r`),
   8 house zone, 16 within 1.7 m of `FIRD`.
3. Candidate triangles: any vertex higher than `HI = .22` m (56-57). Adjacency through welded vertices (58-60).
4. `yel` (64-65): seeded by triangles with >= 2 orange vertices, all above .7 m, outside the house/fir zones; spreads through
   triangles whose vertices are all above .22 m and carry none of green/blue/house/fir (`kind & 30`).
5. `fir` (66-67): seeded by >= 2 green vertices, all above 1 m, in the fir zone; spreads while above .15 m in the zone.
6. Anything left hanging (not connected to the ground through non-yellow triangles) is added to `yel` (69-72).
7. `g0.setIndex(keep)` without the yellow triangles (74-76). The fir itself STAYS in the planet too.
8. The fir as its own geometry (78-90): axis = mean direction of its vertices below .7 m; frame `(e1, ax, e2)`; origin = the
   foot on the ground; +Y up the trunk; position, normal, uv (uv still points into the planet atlas); indexed.

Measured: lite 77,085 triangles cut (249,998 -> 172,913), fir 3,040 tris, top 3.86 m. HQ 228,301 cut (625,887 -> 397,586),
fir 8,507 tris, top 3.92 m. `window.__trees = { cut, fir, top }` (420).

`liteFir(THREE, geo, MeshoptSimplifier)` (planet-trees.js 95-103): `simplify(indices, positions, 3, min(len, 1400*3), .25)`,
shares the attributes, new index. Falls back to `geo` if the result has < 300 indices. Measured: 1,644 tris (lite source),
3,376 (HQ source).

### 6.4 The camp's ten firs — `YARD` (planet-trees.js 24-25; world.js 409-415)

`YARD = [[x, z, k, yaw], ...]`: (-.1,-4.3,1,.4) (-1.05,-1.05,.5,2.1) (-6.5,1.25,.92,1.3) (-4.35,2.4,.76,3.9) (-6.5,-2.4,.9,5.2)
(-2.75,-8.25,.9,.9) (4.0,-8.4,1,2.6) (5.3,-7.4,.84,4.4) (4.7,-9.4,.8,.2) (1.38,7.2,.56,3.3).
Only if `firs.tris > 200`. Each: `new Mesh(firs.geo, mt)` (FULL fir, planet material), `plant(m, at(x,z), yaw, R - ground + .2*k)`
(foot sunk 0.2·k m), `scale = k`, cast + receive shadow. No `obstacles` entry: their collision is the old yellow trees'
trunks still baked in planet.bin (`free` is <= 0.03 at all ten spots, measured). The last one (1.38, 7.2) is on a cell of
kind 2 (the south shore of the near lake).

### 6.5 `firKit` (373, 417-418) and the forest (948-970)

`firKit = { lite: <liteFir geometry>, full: firs.geo, mat: mt }`, or `null` when `swapTrees` found nothing.

Forest (`if (firKit)`, 952): own LCG `rw()` seed 20261202 (953); up to 40,000 tries for at most 95 spots (956);
uniform random direction; rejected when:

- `land.kind & 2` (water), `land.free < .7`, `lakeAt > -.7` (958)
- `campDist < 5.6`, `onTrail(dir, 1.9)` (effectively 0.425 m, see `onTrail` in section 5), `inStation(dir, 1.6)`, `dir·FIELD.c > .93` (959)
- within 3 m of any `PLACES[].dir` (960)
- title keep-out (961)
- closer than `GAP * (.5 + .5 * max(k_other, 1))` to an earlier fir, `GAP = 2.6` (962)

Accepted: `k = .85 + rw() * .75`, `yaw`, `sy = .92 + rw() * .25`; `plant(o3, dir, yaw, R - ground + .22*k)`,
`scale (k, k*sy, k)`; `obstacles.push({ dir, rad: .34 * k })` (965).
One `InstancedMesh(firKit.lite, firKit.mat, n)` (967), `castShadow = false`, `receiveShadow = true`, `frustumCulled = false`.
`window.__forest = { firs, tris, spots }` (969).
Measured: 43 firs after all 40,000 tries (the constraints, not the cap of 95, limit it); k 0.85..1.53; only 8 of the 43 are
on the upper hemisphere (map -0.2/-9.1, -6.6/-4.9, -8.0/2.8, -9.0/-0.6, -7.1/10.3, -8.9/-11.7, 10.0/3.8, -8.9/-6.3). The trees seen
in the title picture are almost all the mesh's own baked firs/bushes plus the YARD firs.

### 6.6 `planetParts` (372, 421-438) and the four cuts

The remaining triangles are binned by centroid direction to the nearest of `K = 28` Fibonacci-sphere centres
(`y = 1 - 2(i+.5)/K`, angle `i * 2.39996`; the same 28 centres are used for the grass chunks at 768 and 832).
Each non-empty bin -> a `BufferGeometry` sharing `g0`'s attribute buffers with its own `Uint32` index, hand-computed
`boundingBox` / `boundingSphere`, `new Mesh(g, mt)`, cast + receive shadow, `scene.add`, `planetParts.push`.
Purpose: frustum culling of the far side for the main camera, the key shadow camera (±13 m box, 318) and the fire's cube shadow.
Measured: 28 parts, 31..21,156 tris (lite) / 55..51,962 (HQ), bounding radius 4.4..8.0 m.

Material switch to `cutMat`: every `build*` function below does
`planetParts.forEach((m) => { if (m.geometry.boundingSphere.center.distanceTo(c) < m.geometry.boundingSphere.radius + pad) m.material = cutMat; })`.
Measured: 10 of the 28 parts (indices 0, 1, 2, 3, 5, 6, 8, 11, 14, 19) end up on `cutMat`. Nothing ever switches a part back.

| uniform | set at | by | box (half extents, m) | centre | removes |
|---|---|---|---|---|---|
| `uCutA` | 477 | `buildDoor` (pad 1.2) | 0.345 x 0.55 x 0.31 (S/2, H/2, T/2) | door centre (3.086, 9.076, -2.349), leaning | the painted door |
| `uCutB` | 506 | `buildHatch` (pad 1.5) | 0.895 x 0.32 x 0.975 | `mid * (top - .2)`, mid = at(4.685, 1.715), top = 9.484 | the painted hatch and its stone frame |
| `uCutC` | 703 | `buildChair` (pad 1.4), only if chair.glb loaded | 0.78 x 0.8 x 0.8, starting 0.13 m above the ground | at(2.56, 1.18) on the local slope | the chair lump (still active although the new chair is hidden) |
| `uCutD` | 732 | `buildStation` (pad 2.4) | 1.35 x 1.9 x 1.125 | `top + ey * 1.83`, top = (-0.987, 1.067, 8.932) | whatever of the planet stands in the car's station |

### 6.7 The house door — `DOORQ`, `buildDoor()` (466-494), `DOOR` (445)

`DOORQ = { c: [3.0, -2.1], u: [.933, -.359], g0: 9.12, s0: -.215, s1: .475, h0: .2, h1: 1.3, t0: -.5, t1: .12, td: -.2, roll: .085, yaw: 0, grow: [.05, .04], dx: 0, dy: 0 }`

- `c` map position of the door, `u` the wall's direction on the map, `N = (-u[1], u[0])` its normal; `P(s, t, h) = at(c + u*s + N*t) * (g0 + h)` (470).
  `s` along the wall, `t` through it, `h` up from radius `g0 = 9.12`. Opening: 0.69 wide, 1.10 high (radius 9.32..10.42), 0.62 deep.
- Frame: `ey` up, `ex` along the wall, `ez` out of the house; rolled `roll = .085` rad about `ez` (the house leans 5°) (471-475).
- Leaf: `BoxGeometry(.74, 1.14, .06)`, plank texture `planks(5, '#7a4a28', ...)` (256x512 canvas, 446-461, uses `rnd()`),
  two iron straps, a torus handle; hinge at the left edge; `DOOR.set(k)` -> `pivot.rotation.y = -1.9 * k` (491).
- Behind it: a BackSide box `(W+.8, H+.5, 1.3)` colour 0x8a5a36, emissive 0x4a200a x .7 (488-489), and a
  `PointLight(0xffb060, 2.4, 2.6, 1.6)` (490).
- `DOOR.k` is animated at 2751 but nothing sets it above 0 since pass 102 (`zoomSeq.open = null`, 1927): the door stays shut.
- Rebuildable: `window.__world.DOORQ` + `buildDoor()` (removes the old `doorFrame` first, 482).

### 6.8 The hatch — `HATCHQ`, `buildHatch()` (495-541), `HATCH` (445), `openHatch()` (544-549)

- `mid = at(4.685, 1.715)`; `top` = mean of `land.hull` at the centre and four points ±0.4 m (503) = 9.484 (ground at the
  centre is 9.535: the spot slopes).
- Builds lid (1.25 x .07 x 1.41, planks), straps, ring, shaft (BackSide box 2.2 deep), 6 stone steps (`RISE .23`), a lamp;
  sets `HATCH.inv` (world -> hatch frame), `HATCH.dim = { Wx, Wz, RUN, RISE, NS, top, ey }`, `HATCH.set(k)`.
- Pass 105: `frame.visible = false` (530). Nothing of it is drawn.
- `HATCH.patch` (531-539): a `PlaneGeometry(2.69, 2.85)` at radius `top - .035`, 128² canvas texture (`#3f6a2c` + 900 speckles,
  radial alpha fade from 34 to 66 px), `MeshStandardMaterial` roughness 1, emissive (.01, .02, .008), transparent,
  `depthWrite false`, `renderOrder 1`, receives shadow. It covers the hole `uCutB` leaves.
- Still alive in logic: `walk()` 2424-2441 (steps become walkable when `HATCH.k > .8`), frame 2752-2756 (animation),
  `outside()` 1527-1530, reset 1932 and 2269, quests.js 707 (`W.HATCH.k = 0`). The E prompt is removed (2769), but a click on
  the ground within 1.25 m of the hatch still ends in `openHatch()` (2351-2353 -> 1908): an invisible hatch can open.

### 6.9 The chair and phone — `buildChair()` (689-714)

chair.glb scaled 1.1 on the local slope at at(2.56, 1.18), turned -.9 rad; `phoneSeat.visible = false` (715, `NO_PHONE`).
The cut `uCutC` stays active. Fallback without chair.glb: `prop('phone')` on `plant(phoneSeat, d, .7, R - 9.87)`.

### 6.10 The station — `buildStation()` (721-734)

Frame from ground samples at ±hx / ±hz, flipped by `yaw = PI`; `top` = highest ground under the rectangle + `lift .1`;
`station.matrix = basis(ex, ey, ez) @ top`. quests.js fills it (slab, car, lamp, beacon, station.glb, obstacles).

### 6.11 House, portal: lights that assume the mesh

- `houseLight` (742): `PointLight(0xffb45e, 5, 7, 1.5)` at `at(3.3, -1.5) * (ground + 1.3)`. No shadow.
- `portalLight` (739): `PointLight(0xb070ff, 26, 13, 1.6)` at `PORTAL * 1.12`. `portalGlow` (740): billboard
  `glow(Color(.5, .22, 1.), 7, 2.2)` at `PORTAL * 1.04`, pulsing at 2580.
- Door lamp (490), see 6.7.
- The portal's stones and violet surface, the house walls/roof/windows are mesh + the shader's colour keys (6.2).

### 6.12 The trail ribbon and lanterns (560-609)

- Ribbon: 128x512 canvas texture (uses `rnd()`), 7 points across (`NX = 6`), width `WD = 1.45` m, 2 rows per trail segment,
  each vertex at `max(ground at the point and 4 neighbours ±0.09 m) + .045` (571, 581); alpha 0 for the first 2.2 m then
  fades in over 2.5 m (580). Material: transparent, `depthWrite false`, `polygonOffsetFactor -2`, emissive 0x6a4a2a with the
  texture as emissiveMap, `renderOrder 1`, receives shadow (589-590).
- Lanterns: first at 5.2 m, then every 3.4 m, alternating sides, 1.85 m off the path (1.4 m if `free < .05`); skipped
  within 1.9 m of a place or 1.6 m of the chair (601-602). Post cylinder .85 m, octahedron lamp `MeshBasicMaterial hdr(1,.72,.38,2.2)`
  at .92 m, halo `glow(hdr(1,.62,.3,.22), .7, 3.)`. No point lights, no collision. Measured: 11 lanterns.
- 18 trail gems (654) and 6 + 14 tower gems use `ground()` the same way.

### 6.13 The house interior — `ROOM`, `goInside`, `zoomSeq` (1350-1564)

- `ROOM = V(140, -300, 0)` (1350); `HS = 6.4` (home.glb is one unit wide -> 6.4 m), `HFLOOR = .05` (1351);
  `inside = { on, kind: 'house'|'studio', base: ROOM, state, t, pos, fwd, drop, doors, path }` (1352).
- `homeLoad()` (1409): lazy `home.glb?v=1`, `home-map.json?v=1` (height map for walking: `homeH` 1442, `homeStand` 1443,
  `homeRoam` 1451), `turntable.glb`, later `journal.glb`. Material tweak: emissive (.46, .41, .36) x map, roughness .9.
- Entering: E near the lab -> `enterPlace(p)` (1904-1929) picks a camera end point clear of `land.hull` (1921-1926) and sets
  `zoomSeq = { t, at: p.look, end, open: null, go: goInside }` (1927); frame 2679-2686 moves the camera (`sst(0, 1.2, t)`),
  darkens at t > 1.05 (`body.is-landing`), calls `go()` at t > 1.5. `goInside()` (1498-1511) sets `inside.on`, places him at
  (1.7, 0, 2.5) in the room. Camera indoors: 2687-2691. Lights outdoors are switched off indoors (2840).
- Leaving: `outside()` (1519-1533): `inside.on = false`; he is where he stood before the door (`player.n` unchanged).
- Nothing in here touches the planet mesh. It only needs `PLACES[0]` (`dir`, `spot`, `eye`) to point at a door.

## 7. Walking, collision, camera: who reads the land

| what | lines | reads | constants |
|---|---|---|---|
| feet on the ground | 2520 | `ground(player.n)` -> `player.dip`, eased `1 - .002^dt` | |
| floating stones | 2419-2423 | `TOWER.plats` | one-way platforms |
| hatch steps | 2424-2441 | `HATCH.inv`, `HATCH.dim` | only when `HATCH.k > .8` |
| round obstacles | 2448-2458 | `obstacles[]` | pushed out to `(rad + .2) / R` radians; ignored above `player.h >= 1.0` |
| everything else solid | 2459-2474 | `land.free` and its gradient (central differences, eps .12 m) | `BODY = .2` (2476); up to 4 slide iterations; reverts to `prevN` if stuck; off while `ghost` (mirror, last leg to the shore, in the air, on the steps) |
| path finding `route(from, to)` | 1824-1876 | `land.SD` bytes, `land.cell`, `land.dirOf`, `land.free` | Dijkstra on the 512x256 grid over cells with `free >= .24` (`OPEN` byte 76), 4-neighbours, dearer near walls; string-pulled with `free >= .215` every .12 m |
| click on the ground -> a place | 2351-2353 | `ray.intersectObjects(planetParts, false)[0]` then `PLACES[].pick` | |
| click on water | 1789-1796 `onRiver` | ray vs `water`, then vs `planetParts` (must not be more than .35 m in front) | |
| shore to stand on | 1797-1821 `toRiver` | `LAKES`, `land.free > .27` | |
| follow camera pull-in | 2630-2643 | `land.hull + .3` along the camera arm, `+ .12` to his waist | pull x .74 per step, up to 6 |
| zoom end point | 1921-1926 | `land.hull` | keeps .35 m of air |
| title scroll dive | 2604-2612 | ray-march the rest camera's ray against `land.hull + .05` | |
| grass / flowers / firs placement | 773, 837, 871-872, 958 | `land.kind`, `land.free` | |
| grass horizon culling | 2847-2849 | assumes an opaque body of radius 7.6 | |
| quests.js (the car) | 450-954 | `land.ground/free/kind/hull`, `obstacles`, `station`, `HATCH`, `TRAIL`, `FIELD`, `PLACES`, `at`, `plant`, `ground` (passed at 2479-2486) | `BODYC = .82` |

## 8. Every reference to the planet mesh, its geometry or its material in world.js

| lines | reference |
|---|---|
| 119, 126 | `planetFile` load |
| 375-385 | `src`, `g0`, `mt` set up |
| 387-400 | `planetHook`, `mt.onBeforeCompile`, `cutMat` |
| 408-420 | `swapTrees(THREE, g0, mt, ...)`; YARD meshes use `firs.geo` + `mt`; `firKit.mat = mt`; `window.__trees` |
| 421-438 | 28 part meshes from `g0.index` / `g0.attributes`, material `mt` |
| 478, 505, 704, 733 | `planetParts.forEach(... m.geometry.boundingSphere ... m.material = cutMat)` |
| 967-969 | forest `InstancedMesh(firKit.lite, firKit.mat)`; `firKit.lite.index.count` |
| 1794 | `ray.intersectObjects(planetParts, false)` (water click occlusion) |
| 2351 | `ray.intersectObjects(planetParts, false)` (place picking) |
| 2877, 2886 | drawn as part of `scene` (mirror pass and main pass); shadows via `castShadow` |
| 2946 | `window.__world.planetParts`, `.landU` (tools/check/t_trees*.py, t_atlas.py, t_patch.py read them) |

Nothing else holds the mesh. quests.js has no reference to `planetParts`, `landU`, `cutMat` or `firKit`.

## 9. Contract for a replacement "planet kit" (terrain mesh + cabin + instanced props)

To keep the rest of world.js and quests.js working without edits outside the planet block, the kit must provide:

1. `planetParts`: an array of `THREE.Mesh` (may be `InstancedMesh`) such that
   - every element has `geometry.boundingSphere` already computed (478/505/704/733 dereference `.center` and `.radius` at
     startup; `null` throws and the whole scene falls back to the video),
   - together they cover whatever a click should hit: the ground everywhere, and occluders in front of water. The raycasts
     are non-recursive (`false`): children of a Group in the array are not tested,
   - they are in the scene with shadows set as wanted.
   An empty array does not throw, but then clicking a place does nothing.
2. `cutMat`: a material (or keep the four `m.material = cutMat` lines out of reach by making no part match). If the new
   terrain has no painted door/hatch/chair, `uCutA/B/C` are obsolete; `uCutD` is only needed if terrain or props poke into
   the station volume (better to keep props out with `inStation(dir, pad)`).
3. `firKit`: `null`, or `{ lite, full, mat }` where `lite` is an INDEXED BufferGeometry (969 reads `.index.count`) with its foot
   at the origin and +Y up, about 3.9 m tall at scale 1 (the forest scales it .85..1.6 and sinks it .22·k).
   If the forest block is rewritten instead: keep `obstacles.push({ dir, rad })` per trunk, keep `window.__forest.spots` in the
   same 6-number format, and regenerate `assets/models/forest.json` when positions change.
4. A ground surface that equals `ground(dir)` wherever anything is placed. Tolerances that exist today: grass tufts are
   sunk 2 cm, blades 1.5 cm, flowers 0.4 cm; the trail ribbon rides 4.5 cm above the highest of 5 samples; the water is at
   `ground + .03`; the blob shadow at `ground + .03`; the player's feet exactly at `ground`. A terrain built by sampling
   `land.ground` (bilinear, same formula) at <= 0.117 m spacing near the camp matches exactly; a coarser or smoothed terrain
   needs those offsets revisited. Inside the lakes the terrain must be pushed BELOW `ground + .03` (use `lakeAt(dir) > 0`
   to carve a bed), because T there is the old painted water surface.
5. The body must stay opaque from every side with radius >= 7.6 m where grass culling assumes it (2847), and the
   ground at the pole stays at `ground(UP)` = 9.463 (`FIRE`, `REST` camera, fire lights all derive from it).
6. Either keep the old collision layout or regenerate the grids. `free`, `hull` and `kind` describe the OLD house, trees,
   rocks, bushes, banks and chair lump. Options: (a) place the new cabin/trees/rocks on the blobs the chart shows (`T`/`#`),
   (b) rewrite `planet.bin` in the same format (header `ULJP`, 512x256, four u8 grids, same float header) from the new
   layout, (c) wrap `land.free` / `land.hull` in JS; note `route` reads `land.SD` bytes directly, so (c) must also patch
   that array. Round things can use `obstacles` (circle push-out only, no camera or path-finding effect).
7. The cabin where the places expect it: body at `at(2.6, -3.0)` (footprint about map x .95..4.4, z -5.4..-1.4, ~3.3 m tall,
   leaning .085 rad), door in the wall facing the camp at map (3.0, -2.1) with wall direction (.933, -.359); standing spot
   `at(3.5, -.8)`; look-at `at(3.05, -2.0)` + 1.05 m. If the cabin is placed differently, change `PLACES[0]`, `DOORQ`,
   `houseLight` (742), `uHouse` (371) and the house zone in planet-trees.js together.
8. Emission the hook used to give: lit windows (the hook's `lamp` term x 3.0), the violet portal surface (x 2.6..3.3,
   pulsing with `uTime`), and the global `+ .11 * albedo`. Provide them with emissive maps / `emissiveMap = map` with a small
   emissive colour (the pattern used for the chair at 694 and the grass at 765), or reuse `planetHook` on the new materials.
9. A portal object at `PORTAL` (9.444, 1.336, 2.702) with walkable ground up to `at(10.75, 3.75)`; lake shores that match the
   `rim` tables; the trail corridor clear (`onTrail`).
10. `HATCH`, `DOOR`, `station`, `STATIONQ`, `obstacles`, `land`, `ground`, `at`, `plant` keep their names and shapes
    (passed to `makeQuests` at 2479-2486 and exported at 2945-2946).

## What breaks if the fused planet mesh is no longer loaded

Only what concerns this subsystem.

- If the load is simply removed: line 375 (`planetFile.scene`) or 376 (`src` is null) throws -> `start()` rejects -> the hero
  shows the fallback video. The block 374-439 must be replaced, not just skipped.
- No ground is drawn at all. The mesh is the only terrain; grass, flowers, the trail ribbon, the water skins, lanterns,
  gems, the station and the character would hang in space, and nothing receives shadows.
- The cabin, its windows, the portal and its stones, the lake beds, every rock, bush and baked fir disappear (all are the
  same mesh).
- `swapTrees` has nothing to cut: `firKit = null` -> no YARD firs (409), no forest InstancedMesh (952), `obstacles` holds
  only the fire (+ the car), `window.__forest` is undefined (forest.json can no longer be regenerated from the console),
  `window.__trees` is null.
- `planetParts` is empty: clicks on the ground no longer walk to a place (2351); the water click loses its occlusion test
  (1794, harmless). The four `build*` loops do nothing.
- The emissive hook is gone: no window glow, no portal glow, no `+ .11 * albedo` lift. `landU` stays but drives nothing;
  `uCutA..D` cut nothing.
- Still drawn, now orphaned: the door leaf, its lit room box and door lamp at (3.09, 9.08, -2.35) (6.7); `HATCH.patch`, a
  2.69 x 2.85 m grass-coloured quad at radius 9.449 near at(4.685, 1.715) (it sat in the hole of the old mesh; on a terrain
  built from `ground()` it is partly buried or visible as a square); `houseLight`, `portalLight`, `portalGlow`.
- Collision and camera do NOT change: `planet.bin` still holds the old house, trunks, rocks, bushes, banks, the chair lump.
  Invisible walls stay where old things stood, the follow camera still ducks under roofs and crowns that are gone, and
  new props are walk-through until they are added to `obstacles` or the grids are rebuilt. The ten YARD positions are
  blocked by the grid, not by `obstacles`.
- Load-time work that disappears with it: Draco decode of 250k/626k triangles, the 1024² canvas read-back and flood fill
  in `swapTrees`, the meshopt simplify, the 28-way split, the 4096² (or 2048²) base colour + 2048² normal map.
- Other pages: about-world.js (My Universe) and ship.js (play.html) load the same GLBs themselves; they are unaffected as
  long as the files and `planet-trees.js` exports (`makeGround`, `swapTrees`, `liteFir`, `YARD`) stay.
- Tests in `tools/check/` that read `__world.planetParts`, `__trees`, `__forest` (t_trees*.py, t_atlas.py, t_patch.py).

## Hooks: where new code can attach

- Loading: add entries to the `Promise.all` at 119-130 (and to the warm-up list at 89). The renderer exists from line 100,
  so `makeLoader(renderer)` / `loadModel(renderer, rel)` from `assets/js/scene/loaders.js` (GLTF + Draco + KTX2 + meshopt,
  base `public/models/`) can be called there. `loadGLB(path)` (133) is the pattern for lazy loads.
- The planet block 374-439 is self-contained. Its only outputs are `planetParts`, `cutMat`, `firKit` (declared 372-373) and
  `window.__trees`. `start()` is async and the block already awaits (417), so a kit builder can be awaited in its place.
- Order constraints for a kit builder: `land`/`ground` (174-193), `LAKES`/`lakeAt` (337-352), `PLACES` (357, portal added at
  370) exist before the block. `inStation` exists only after 736, `obstacles` after 858, `FIELD` after 557. Prop scatter
  that needs all of them belongs where the forest is (948-970).
- Random numbers: use a private generator like `rw()` (953) for new scatter. Calling the shared `rnd()` earlier than 772
  reshuffles the grass, flowers, lantern spins and gems.
- Placement helpers: `at(x, z)`, `plant(obj, dir, spin, R - ground(dir) + sink)`, `framed(ex, ey, ez, origin)` (463),
  the 28 Fibonacci chunk centres (422, 768, 832) with the chunk record `{ mesh, c, a, full }` used for horizon culling.
- Collision: `obstacles.push({ dir, rad })` (declared 858; read at 2448-2458 and quests.js 525). Anything not round needs
  the `SD` grid.
- Per-frame: `frame()` 2506. `uTime.value = t` at 2512 (`uTime`, 145, is the shared clock uniform: add it to a material in
  `onBeforeCompile` as `windy()` does at 745-758). Free slots for kit updates: after `Q.step(dt, t)` (2830) and beside the
  grass horizon culling (2846-2849). The mirror pre-pass is 2859-2880 (hide things from the reflection there, as `water`
  and `front` are); main render 2885-2886.
- Quality levels: static `lite` (85) and `calm` (84); dynamic governor `gov.level` 0..4 applied in `ease()` (1712-1724:
  resolution scale [1, .9, .8, .7, .6], key shadow 1024 from level 1, grass shadows off from 1, grass count x .55 and fire
  shadow off from 2, bloom off from 3, key shadow off at 4). Per-level prop counts or LODs go in `ease()` next to the
  `grassChunks` loop. Machines with <= 4 cores or <= 4 GB start at level 1 (2936). `pace()` (1728-1745) moves the level.
- Emissive / cut-outs: `planetHook(sh, cut)` (387-398) can be reused on any `MeshStandardMaterial`; `landU.uGlow` is a
  ready global multiplier; `uCutA..D` take `makeBasis(halfX, halfY, halfZ).setPosition(c).invert()`.
- Tunables that rebuild live from the console: `__world.DOORQ` + `buildDoor()`, `HATCHQ` + `buildHatch()`, `CHAIRQ` +
  `buildChair()`, `STATIONQ` + `buildStation()` (2946).
- Checking: `window.__world` (2945-2949) exposes `planetParts, landU, land, ground, at, LAKES, lakeAt, route, go, obstacles,
  PLACES, FIRE, scene, camera, restCam, renderer, gov, ease, perf, dbg`; `__world.step(n, dt)` runs frames by hand,
  `dbg.spy(camera)` overrides the camera, `dbg.scale` the resolution.
- Places: edit the `PLACES` literals (358-361, 370) when a thing moves; `p.look` and `p.glow` are derived at 875-879.

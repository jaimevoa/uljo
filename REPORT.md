# Scene rebuild — report

Branch: `scene-rebuild` (pushed to GitHub). `main` is untouched. Nothing was deleted; the old island files are still in `assets/models/`.

## 1. What changed, in plain words

The island used to be **one melted model**. It is now put together from **separate pieces**:

- **The ground** is built by code from the same height data the Playground game walks on, so walking, the trail and the shores still line up.
- **The cabin is the same cabin.** It was cut out of the old model with its own textures and placed back where it stood. Its window glass is now its own glowing material that flickers; it has chimney smoke and warm light on the ground under the windows. The plank door is kept.
- **The guitarist** is unchanged (he was already a separate model).
- **22 new models from Meshy**, each generated on its own: 6 trees, 5 boulders and rocks, pond stones, pebbles, 2 bushes, a fern, 2 flower clumps, glowing mushrooms, a stump, a fallen log, a log seat. They stand where the old trees, rocks and bushes stood, so the picture keeps its composition.
- **The pond** is a new shader: two layers of ripples, cyan at the shore and deep blue in the middle, a bright line where water meets land, light patterns on the bottom, the fire, moon and windows glinting on it. The pointer sends rings across it, a firefly comes down and touches it now and then, and water laps round the stepping stone.
- **It answers you.** Grass leans away from the pointer, fireflies move aside, the camera drifts slowly and turns a little toward the pointer. Hovering *Playground* makes the fire flare, *Projects* makes the windows pulse, *My Universe* makes the fireflies swirl and a star fall.
- **Opening.** The picture comes up out of the dark while the camera glides in (3.6 s; a scroll, click or key skips it; none of it with reduced motion). A thin "Lighting the fire" line shows loading progress.
- **Also new:** a crescent moon, pollen in the firelight, a light colour grade, a whirling portal surface (it used to be painted on the old model).

**What I could not check:** this machine has no graphics card, so I only saw still frames from a slow software renderer. I have not seen the wind, the water or the intro move at real speed, and I could not measure real frames per second. Please look at it on your Mac first.

## 2. Before and after

Desktop 1440×900 — before (left), after (right):

![before and after, desktop](reference/compare_desktop.png)

Phone 390×844:

![before and after, phone](reference/compare_mobile.png)

The opening (camera glide and fade from dark; captured frame by frame, so the timing in the GIF is not the real timing):

![intro](reference/after_intro.gif)

Files: `reference/before_desktop.png`, `before_mobile.png`, `after_desktop.png`, `after_mobile.png`. `reference/current_scene.png` did not exist in the repo, so it is a copy of the "before" desktop shot.

## 3. Contact sheet of every generated asset

Each row: four turntable views in neutral light, the asset next to the cabin and a 1.75 m figure for scale, and one frame in night light.

![sheet 1](assets-src/qc/contact_sheet_p01.png)
![sheet 2](assets-src/qc/contact_sheet_p02.png)
![sheet 3](assets-src/qc/contact_sheet_p03.png)
![sheet 4](assets-src/qc/contact_sheet_p04.png)
![sheet 5](assets-src/qc/contact_sheet_p05.png)

The cabin, old model region (left) against the extracted asset put back (right): `assets-src/qc/cabin_check.png`. Where things were found on the old model: `assets-src/audit/layout_top.png`.

## 4. Numbers

| | |
|---|---|
| **Meshy credits** | **410 used of the 412 in the account** (2 left). The brief allowed 3000; the account did not have them. |
| How they were spent | 27 shape previews (180), 22 texturings (220), 1 image-reference texture test (10) |
| **Assets generated** | **22 of the 32 planned.** 5 shapes were rejected by eye and redone or dropped (see section 5). |
| Scene | 321 placed instances of those 22 models, plus terrain, cabin, character |
| **Triangles, desktop title screen** | **about 936,000** on a normal frame (target was 500,000; the old scene drew 1,434,000). Grass 631,000 · new models 312,000 · terrain 26,500 · character 21,000 · rest 78,000. Frames that also redraw shadows peak near 1.39 M. |
| **Draw calls, desktop** | **170** on a normal frame (target 150; the old scene 138). Up to 257 on a shadow frame. |
| Triangles / draw calls, phone | about 447,000 / 151 |
| **Download, new models** | **11.4 MB** in `public/models/` (cabin 1.16 MB; trees 0.7–1.0 MB each). The home page also still loads the character (2.8 MB) and the game's data (1.4 MB): **about 15.6 MB** of models in all (target 15; the old scene was about 13.3 MB). |
| **FPS** | **Not measured.** Software rendering here gives about 0.1 fps on desktop and about 1 fps on the phone profile, which says nothing about a real machine. |

Over budget and why: the triangle count is still above the 500,000 target because of the grass (631,000). I halved the blades' triangles without changing how they look and thinned the old scattered flowers, but did not thin the grass itself — you had said you liked it. If it is slow on your Mac, the scene already steps quality down by itself when it measures slow frames; the knobs are in section 6.

## 5. Decisions I made, and what is flagged or unfinished

### Decisions

1. **412 credits, not 3000.** I listed all 32 assets with a priority and generated from the top until the credits ran out. Not generated: `bush_leafy_C`, `fern_B`, `mushrooms_B`, `rock_medium_C`, `stone_pond_B/C/D`, `pebbles_B`, `log_seat_B`, and `campfire_base_A` (shape made, texture not). After a top-up, `python3 scripts/meshy_generate.py` continues where it stopped.
2. **Two Meshy models instead of one.** The newest model (`meshy-7.1`, 30 credits per asset) was used for three centre-of-picture assets: `tree_pine_dark_A`, `rock_boulder_A`, `tree_conifer_warm_A`. Everything else used Meshy's game-asset model (`meshy-t2.5` "smart topology", 15 credits). In the pilot the same pine prompt gave an equally good tree on both, and at 30 credits each the account would have covered 13 assets with no retries.
3. **Text prompts, not image references, for textures.** The pilot boulder textured from a crop of the screenshot came back pink with a brown top: it copied the firelight in the screenshot.
4. **The terrain is not from Meshy.** Your world is a small planet the game walks all the way round; a generated island with a rocky underside could not match the height and collision data, and walking would break. The ground is built from that data (`scripts/build_terrain.mjs`), 26,500 triangles, with a painted-look shader (grass, dirt, rock, damp banks, lake beds). 0 credits.
5. **Meshy's docs site is blocked from this cloud session.** I took parameter names from Meshy's official GitHub repos and confirmed the main ones with free validation calls against the live API (`assets-src/meshy_api_reference.md`, `meshy_api_probe.md`). `art_style`, `negative_prompt` and `symmetry_mode` are no longer in the API and were not sent.
6. **Blender was not used.** It installs here, but the cabin cut needed a graph "minimum cut" that was simpler in Python, and clean-up, decimation and LODs run in Node (`scripts/process_asset.mjs`, gltf-transform + meshoptimizer), one toolchain end to end. Textures are KTX2 (UASTC for normal maps, ETC1S for the rest; the cabin's colour is UASTC to keep it sharp), geometry is meshopt, as asked.
7. **File locations.** `public/models/...` exactly as the brief names them. The site has no build step, so `npm run dev` is a small static server I added.
8. **Preview shapes rejected by eye** (5 credits each): an "old fir" that came back as a leafy oak, a "larch" that was a lollipop tree on a base disc, a slab that was a rectangle on end, a standing stone that was a pencil spike. All four were redone with sharper prompts and accepted. The campfire base sculpted a flame in the middle (the words "no flames" invited one); I dropped it and kept your existing fire logs.
9. **Colour correction in the engine.** The warm conifers came back bright orange and yellow, close to the yellow trees you had removed earlier. I tinted them amber-brown and the pines slightly greener (`KIT.tint` in `assets/js/scene/kit.js`) so everything sits in one palette. No credits spent.
10. **Things kept from your earlier feedback:** blue fireflies and their number, the dark sky with the small sunset, no halos round objects. The moon is a thin crescent with a faint glow; bloom still only catches what is truly bright.
11. **Normal maps at 512 px** on all props, to hold the download near 15 MB.
12. **The fire's shadows** no longer include the instanced trees and rocks (that pass is drawn six times over); they still take the low sun's shadows.
13. **Raw Meshy files are not in git** (too large). Task ids, prompts and the credit log are (`assets-src/raw/*/state.json`, `assets-src/credits_log.jsonl`). Meshy keeps the originals about 3 days.

### Flagged

- **Not seen in motion, not measured on a GPU** (see section 1). The pointer rings, grass push and menu reactions were confirmed by reading the scene's state in the test browser and in stills, not by watching them.
- **Triangles and draw calls are over the targets** on desktop (section 4).
- **My Universe still shows the old planet.** That page loads the old fused model; I did not switch it to the new pieces.
- **Collision is the old map.** Walking still uses the old "what is in the way" data. New trunks, boulders, the stump and the log seat were added as obstacles, but small new props can be walked through, and a few invisible bumps remain where old bushes stood.
- **Asset notes:** `rock_boulder_A` is nearly a ball with a moss patch on one side (it is sunk 30 % into the ground); `tree_pine_dark_B` is an old thick-trunked pine, not a classic cone; `log_fallen_A` has no moss; `flowers_A` has a small base plate (sunk into the ground).
- **Cabin:** the lowest 0.5 m of the back wall and a patch right of the door were never modelled in the old mesh (rocks and a bush were fused there); they are filled with mirrored wall texture. Seen from the title camera they do not show.
- **Preview panel:** the new models use KTX2 textures decoded by a small worker. I could not test that inside the Claude preview panel.
- **`scripts/meshy_generate.py`:** its status and resume paths were run against the live API. Its own task-creation path was not, because the credits were gone; tonight's tasks were created by a smaller runner sending the same requests, then adopted into the script's state. The planned mock-server test file was not written.

### Not done

- **Depth of field** (asked for, very gentle) and **god rays** (optional). Neither is in.
- **Height fog** — the existing distance haze is kept.
- **A separate rocky frame round the portal** — it is a glowing whirl on the rock face.
- **A third review round** — two were done: (1) moon moved out from behind the roof, stepping stone raised, water colours; (2) plank door restored, tree colours, brighter windows, lighter level-of-detail settings.

## 6. How to run it and what to tweak

```bash
git checkout scene-rebuild
```

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. (`npm install` is only needed for the asset tools; the site itself has no build step.)

| To change | Where |
|---|---|
| Grass density | `assets/js/world.js`: the two grass blocks (search "pass 100: among the tufts" and "grass: tufts of blades"); old scattered flowers: `scatter(geo.flower, 54, ...)` |
| Fog | `assets/js/world.js`: `scene.fog = new THREE.FogExp2(0x1a2456, .0085)` |
| Bloom, vignette, grade | `assets/js/world.js`: the `film` pass — `bloom`, `grade` (0 = off), vignette `.62` |
| Water colours, shore glow, ripples | `LIFE.water` and `LIFE.ripple` at the top of `assets/js/scene/life.js` |
| Moon, pollen, intro length, camera drift, hover reactions | `LIFE` in `assets/js/scene/life.js` (to add a hover reaction, add a name to `REACT` there) |
| Asset colours, wind sway, level-of-detail distances | `KIT` at the top of `assets/js/scene/kit.js` |
| Where things stand, how many flowers / mushrooms / pond stones | `scripts/build_scene.mjs`, then `node scripts/build_scene.mjs` |
| Prompts and the style prefix | `scripts/make_manifest.py`, then `python3 scripts/make_manifest.py` |
| Credit cap | `credit_cap` in `scripts/make_manifest.py`, or `--cap N` on the command |

To generate the remaining assets after a top-up (the key stays in `.env`, which is not in git):

```bash
set -a; . ./.env; set +a; python3 scripts/meshy_generate.py --status
```

```bash
python3 scripts/meshy_generate.py
```

```bash
node scripts/process_asset.mjs --all && node scripts/build_scene.mjs && node scripts/qc_render.mjs --all
```

Other tools: `scripts/build_layout.mjs` (finds objects on the old model), `scripts/build_terrain.mjs` (the ground), `scripts/extract_cabin.py` (the cabin).

---

## Pass 2 (after the owner's review, 2026-12-02 afternoon)

What was asked, and what changed:

| Asked | Done |
|---|---|
| "On the left I liked how the trees looked before"; "the trees look plastic" | The **old firs are back**, lifted out of the old model as their own clean models with their painted texture (`scripts/extract_old_firs.py`): the camp's 10 firs stand exactly where they stood (`public/models/trees/old_firs_camp.glb`), and three old firs (`old_fir_A/B/C`) are planted at the yard and forest spots, as on the live site. The generated trees are no longer planted (files kept). The remaining generated models are matte now (no glossy roughness maps, little sky reflection, more surface relief). |
| No tree before the portal | Removed; no tree within 4.8 m of the portal or in the approach to it (`scripts/build_scene.mjs`, `portalClear`). |
| Remove the Manic GT car and the station | Switched off in `assets/js/quests.js` (`NO_CAR`): nothing of them is built or downloaded. |
| "The floor looks like a mess, not precise" | The **old ground's own paint** is baked onto the new terrain (`scripts/bake_ground.mjs`): a 4096×2048 map (2048×1024 on phones) following the land grid, with the old objects, the hatch, the chair spot and the painted water inpainted; a faint fine grain is added in the shader so it stays crisp up close. Pond stones are fewer, on the bank and grey (they read as blue blobs in the water). |
| "I don't like how the grass looks" | Deeper, cooler greens instead of lime, dark at the roots, slimmer blades, less orange from the fire. |
| A better campfire with new wood, flames still moving | Split logs (the textured log model) leaning in a cone over a star of logs, charred toward the middle, inside a ring of 11 real stones (`kit.campfire` in `assets/js/scene/kit.js`). The flame shader is unchanged. |
| A very slight white glow round "Underground Lab" | A blurred white copy of the name behind it, drawn once, only its opacity moves with the fill (no per-frame repaint). |
| "The music": faster, right as you scroll | It starts as soon as the sentence starts to appear and takes 0.6 s (was 1.7 s, and started halfway). |
| 10 % more fireflies over the title, more visible | 15 (was 14), brighter cores and a wider glow. |
| Scroll needs 15 % more swipe | `SPAN = 1.15` in the lab's scroll code: the whole sequence is 15 % longer in pixels. |
| "I don't see the apps" | The preview was missing the prototypes' files; the preview now carries them (`scripts/dev/stage_preview.py` stages the full site). |
| A realistic phone from Meshy; light while it spins, flat once landed | **Light while spinning: done** — each face darkens as it turns away from a soft light, a highlight slides across the glass and the back, the metal band catches the light edge-on; everything fades to flat before it lands. **Meshy phone: not possible now** — the account has 2 credits (a phone needs 15–30; the monthly credits come back on 12 December), and a generated model cannot show the live prototype on its screen the way the current phone does. |

## Pass 3 (2026-12-02 evening)

- **Title camera:** a little further back (`REST` in world.js: y +2.45, z 16.9) and it now drifts very slightly with the
  mouse and on its own (`LIFE.orbit` in life.js: yaw, pitch, drift, period).
- **Game:** the floating platforms, the tower's gems and beacon, and the glowing race rings are gone (`NO_TOWER` in
  world.js). Evi is back, with her speech box. The in-game buttons (E prompt, back, sound, jump, Evi's reply) are the
  menu's beige pill (#e8dbc3, dark text).
- **Forest light on a walk:** a warm light climbs each tree from its foot, stronger near him, with a cool moon rim on
  every edge. It fades in only in walk mode (`kit.U.walk`), so the title view is unchanged. It's in `WALK_GLSL` in
  kit.js, and the strength per kind of object is `UPK`.
- **Trees:** none on the walking path (2 m clear of the trail), and the orange conifers from Meshy are back in the forest
  only, outside the title view (10 of them; `build_scene.mjs`).
- **House:** the elevator is replaced by a hatch in the floor: an oak lid with iron straps and a ring, hinged at the back.
  Under it is a boarded shaft with a ladder and warm light at the bottom, drawn by a single shader because the floor
  model can't be cut. It opens a crack, with light, when he comes near. E opens it, he climbs in, and the site goes to
  the Underground Lab as before.
  - **TV:** his old TV on its little desk against the back wall, playing the Dolomites on its curved glass. E opens his
    videos: the Cégeps en spectacle set and the Dolomites, the same two channels as My Universe.
  - **Record cabinet:** a walnut record cabinet at the foot of the bed with four cubbies of records, the record player on
    top (still plays Desiderium), and Desiderium face out. The list of records is `HOME_ALBUMS` in world.js. It's waiting
    for the owner's list of favourite albums. The spines in the cubbies are plain colours until then.
- **Intro:** the ULJO mark's outline is drawn, then filled, like the Underground Lab title, with "My personal portfolio"
  and his name in small capitals under it. It's gone in 1.9 s, a click or key skips it, and reduced motion gets a short
  fade. This is in `index.html` and `assets/css/pass3.css`.
- **Contact page:** `contact.html` is back with a fixed layout: his card with a copy button on the left, a note form on
  the right that opens the visitor's mail app, and one column on phones. Every "Contact me" links to it.

## Pass 4 (2026-12-02 night)

- **Sky:** the dark disc beside the moon is gone (only the crescent and its glow). The orange sunset glow is replaced by
  a soft violet. The old purple is back: last pass's colour grade had pushed the dark tones towards blue
  (`film` in world.js; the shadow tint is now slightly violet).
- **The far lake is gone** (the big one on the far side; the pond in the menu view stays). It's moved to `lakes_gone`
  in planet.json, and the terrain and prop layout were rebuilt.
- **Walking:**
  - No more invisible walls. The land's "free" map was measured on the old island, so he bumped into trees and rocks that
    are no longer drawn. It now only counts around the cabin (`freeAt` in world.js), and everything else that stands
    is in `obstacles`.
  - He can walk on the pond. Its surface holds him, rings spread at each step and slowly while he stands, and there's a
    splash when he lands.
- **Sound:**
  - Real recorded effects (CC0, OpenGameArt; credits.txt) in one small file, `assets/audio/sfx.mp3`: steps on grass,
    wood (in the house) and water, the cabin door, the hatches, a jump and its landing. All are quiet under the music.
  - Mute now stops every sound source.
  - The campfire is as loud in the game as on the title screen.
  - The music keeps playing in the house, and the record player goes back to it when the needle is lifted.
- **Title screen:**
  - The fire no longer seems to light up at the opening (the scene doesn't fade up from black any more).
  - The camera is a touch further back.
  - The flames lean away from the cursor like wind, and flicker harder when it moves (`WIND` in world.js).
  - Blog and Contact are in the menu, with their own hover reactions.
  - The first scroll no longer snaps the camera: its breathing, swing and lean fade out over the first part of the
    scroll.
  - The intro is about a second longer, "My personal, personal portfolio" sits under the logo, and the logo lands
    exactly on the menu logo.
- **Game:** the bottom-right arrow-keys panel is removed.
- **House:** a sealed letter lies on the record cabinet. E reads it on a sheet of paper. Its text (`HOME_LETTER` in
  world.js) is a placeholder until the owner sends the story of how he got her.
- **Page:**
  - All the fireflies stay on screen once they appear (12 now).
  - The whole "I tend to look for the music in everything" sentence is blue.
  - The forest photo keeps the page margins through its transition and has rounded corners.
  - "Let's connect" is bigger, and "Nice to meet you" is closer to the posters.
  - The top bar is a few pixels taller, and button hovers are snappy.
  - The wheel is handled from the very top of the page, so the first scroll doesn't stall.

## Pass 5 (2026-12-02, late)

- **Lab:**
  - The real iPhone 17 Pro model is in place (CC BY 4.0, Ibrahim.Bhl; `assets/js/phone3d.js`, `public/models/phone/`; 8.4 MB down to 595 KB).
  - The devices rest tilted (24° yaw), with the "Try prototype" buttons beside them.
  - Recyco and Track On fill the iPhone screen exactly (`?inphone` mode).
- **Page:**
  - Blog is out of the title menu, and the intro ends at 3.9 s.
  - There are 8 lab fireflies, and only "the music in everything." is blue.
  - The posters keep their true shape in a real coverflow perspective, and every gesture moves one poster.
- **World:**
  - Only small white stars are left in the sky.
  - His feet sink 6 cm into the pond, and droplets splash at each step and when he lands.
  - There are 56 glowing mushrooms and 156 glowing flowers through the whole forest.
  - The lawn is a real photo of forest ground (Poly Haven, CC0), and the neon blades are replaced by scanned grass clumps.
  - The rocks have real stone colour.
  - Everything stands on the lowest point of the visible terrain under it, so nothing floats.

## Pass 6 (2026-12-03)

- **World:**
  - **Trees:** realistic firs built from Poly Haven's scanned fir twigs and bark (`scripts/build_firs.mjs`, `firs.glb`).
  - **Ground and rocks:** one consistent floor (lawn, soil, stone photos), rock texturing that follows the true slope, and real planks and slate on the cabin.
  - **Light and air:** soft moonlight all round, natural blue night shade, haze on a walk, and a strong gust in the trees and fire under the pointer.
  - **Evi** is gone.
  - **Sky:** space is black, with a thin sunset rim round the planet.
  - **Water:** see-through, dark teal-green. Click it from anywhere: the eye glides down, the water stills for two seconds, then it stirs into My Universe.
  - **Opening:** no zoom at the start; shaders are compiled and textures uploaded before the first frame.
  - **Sound:** quieter steps, and the menu tick is a real recording (Kenney, CC0).
- **House:**
  - It fades in, with no door zoom.
  - The TV is on the back wall with a Poly Haven sofa facing it, the record cabinet is on the wall to its right, and the hatch is in front of the fireplace.
  - Real oak and mahogany on everything; real fabric, leather, skin and hair detail on the character; real woods on the guitar.
- **Lab:**
  - The iPhones are in their project colours, and Easy-Checkout and Manic GT are on a real iPad Pro (CC BY 4.0).
  - Words are centred, and every device catches the same light.
  - A water cursor, the sentence appears during the photo move, and the white sign.
- **My Universe:** "Let's get personal." on one line with a blue "personal", and twice the stars.

## Pass 7 — space lab, one case-study layout, MusiMath, live apps

- Home: one brand-coloured **See more** per project (opens the case study in place); Case study buttons and every Playground link removed; regular cursor (no Navi light, no water under the pointer); no demo finger on the devices.
- Lab: the shaft, doors, rails and fireflies are gone; a starfield (`labSpace()` in main.js) streams past during the old descent, matched to My Universe's sky.
- MusiMath is the fifth project: `assets/js/musimath3d.js` builds the device in three.js (ported from the "MusiMath 3D" artifact, looked after the Fusion renders), flies in like the phones, the card drops into its slot and an LED playhead runs along the three rows lighting the réglettes.
- Case studies (recyco, track-on, easy-checkout, manic-gt, new musimath): one layout, `assets/css/case.css` + `assets/js/case.js` — hero with the headline, Context (visuals), Problem (the one text), Research (numbers, quotes, photos), The product (app screens shot by `scripts/dev/shoot_cases.mjs`), then the live prototype.
- Apps: Track On updated from its artifact (single file now) with its home demo steps; `scripts/dev/apply_app.py` re-applies the site's patches to any newly downloaded app (`scripts/dev/APPS.md` lists the artifacts).
- Gaps: Recyco research (the team PDF is image-only, not read), Track On and Manic GT research thin; Recyco and Manic GT problem sentences to confirm; Recyco's Dec 8 version is not published anywhere reachable.

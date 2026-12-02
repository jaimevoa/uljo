#!/usr/bin/env python3
"""Style bible + asset list -> assets-src/manifest.json

Every Meshy prompt is  STYLE_PREFIX (shared)  +  the asset's own description.
Edit the prefix, the palette or an asset here, then run:   python3 scripts/make_manifest.py
(the generation script reads only the JSON this writes).

Rules the list follows (see REPORT.md, "Style bible"):
- one object per prompt, never "with grass around it" / "on a rock";
- each variant describes a different silhouette, proportion and surface, so no two read as copies;
- colour lives in the albedo (no baked light); the palette is repeated in every texture prompt;
- the cabin is the style anchor: warm, hand-painted, chunky, slightly weathered.
"""
import json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPT_MAX = 600          # we stay under 600 characters (Meshy accepts 800 today, 600 earlier this year)

STYLE_PREFIX = ("Single isolated {asset}, stylized hand-painted fantasy game asset, premium quality, chunky readable "
                "shapes, crisp sculpted detail, rich but natural colors, clean PBR materials, neutral flat lighting "
                "with no baked shadows or highlights, no ground plane, no base, no background, centered, upright.")

PALETTE = ("Palette: deep blue-green, warm amber, lavender-grey stone, mossy olive, weathered wood brown. "
           "Hand-painted stylized texture, visible brush strokes, matte, no baked shadows, no highlights, "
           "same style as a cozy weathered wooden fantasy cabin.")

# id, category (folder under public/models), priority (1 = first; credits run out from the bottom),
# asset noun for the prefix, description, texture prompt (palette is appended), LOD0 triangles, texture px,
# real height in metres, expected silhouette for the automatic preview check, how many stand in the scene
A = []
def add(id, category, priority, noun, desc, tex, tris, texres, height, aspect, count, **extra):
    A.append(dict(id=id, category=category, priority=priority, noun=noun, desc=desc, tex=tex, tris=tris,
                  texres=texres, height=height, aspect=aspect, count=count, extra=extra))

# ---- dark pines / spruces: deep blue-green needles, layered tiers --------------------------------------------
add("tree_pine_dark_A", "trees", 1, "tall narrow spruce tree",
    "Slender spire silhouette, nine clear tiers of drooping layered boughs tapering to a sharp tip, needle masses "
    "sculpted as chunky overlapping clumps, short straight trunk with furrowed bark visible at the bottom.",
    "Deep blue-green needles, darker teal in the folds, slightly lighter tips; dark umber furrowed bark.",
    9000, 1024, 9.0, "tall", 9)
add("tree_pine_dark_B", "trees", 2, "old broad spruce conifer tree",      # attempt 2 (attempt 1 came back as a gnarled leafy oak)
    "A wide heavy conifer with a classic cone silhouette: five big tiers of drooping needle boughs, the lowest "
    "tier very wide and sweeping down almost to the ground, thick straight trunk with deep bark furrows, blunt "
    "broken top. Needles only, no leaves.",
    "Deep blue-green needles with mossy olive undersides; thick dark brown bark with grey lichen patches.",
    10000, 1024, 8.0, "tall", 5)
add("tree_pine_dark_C", "trees", 4, "young spruce sapling",
    "Small and soft: four short tiers of upturned boughs, thin trunk, rounded tip, a little uneven and charming.",
    "Fresh blue-green needles, lighter than an old tree; thin brown bark.",
    4000, 1024, 2.6, "tall", 8)
# ---- warm conifers: amber / ochre, larch-like — the colour is in the albedo -------------------------------
add("tree_conifer_warm_A", "trees", 2, "autumn larch tree",
    "Classic cone silhouette, seven airy tiers of upswept feathery boughs with gaps between them showing the "
    "trunk, pointed top, straight slim trunk with plated bark.",
    "Golden amber and ochre needles, deeper rust orange in the folds; warm grey-brown plated bark.",
    8000, 1024, 7.0, "tall", 7)
add("tree_conifer_warm_B", "trees", 3, "stout autumn larch conifer tree",   # attempt 2 (attempt 1: a leafy lollipop tree on a base disc)
    "Short and full conifer, cone-shaped like a small Christmas tree, four dense tiers of needle boughs reaching "
    "down close to the ground and hiding most of the trunk, rounded tip, thick short trunk. Needles only.",
    "Rust orange and burnt amber needles with a few golden tips; dark brown bark.",
    6000, 1024, 4.6, "tall", 6)
add("tree_conifer_warm_C", "trees", 6, "tall thin autumn larch tree",
    "Very tall and sparse, a long bare lower trunk, then eight small widely spaced tiers of short drooping "
    "boughs, a thin leaning tip.",
    "Pale gold and straw yellow needles; silvery brown bark.",
    6000, 1024, 8.6, "tall", 4)
# ---- large boulders: lavender-grey stone, moss only on the top surfaces ------------------------------------
add("rock_boulder_A", "rocks", 1, "large rounded granite boulder",
    "Big smooth dome shape, wider than tall, a few broad chiselled facets, one shallow crack, soft worn edges, "
    "thick moss cap only on the top surfaces.",
    "Lavender-grey stone with cooler violet shadows painted in the cracks; mossy olive cap on top only.",
    4000, 1024, 1.6, "round", 6)
add("rock_boulder_B", "rocks", 2, "large cracked flat boulder",            # attempt 2 (attempt 1: a rectangular tablet standing on end)
    "Low and wide natural rock with an irregular rounded outline, much wider than tall, flat top split by two "
    "deep cracks into three uneven blocks, chunky broken edges, layered strata lines on the sides, thin moss in "
    "the cracks.",
    "Lavender-grey layered stone, darker slate in the strata; thin mossy olive on top surfaces only.",
    4000, 1024, 1.1, "round", 5)
add("rock_boulder_C", "rocks", 4, "massive standing stone",                 # attempt 2 (attempt 1: a thin pencil-like spike)
    "A heavy natural monolith leaning slightly, about twice as tall as wide with a broad base, rough irregular "
    "faceted sides, one diagonal crack, a blunt chipped top, small moss tufts on its upper ledges.",
    "Lavender-grey stone with a faint blue tint; small mossy olive tufts on ledges only.",
    4000, 1024, 2.4, "tall", 4)
# ---- medium rocks: three truly different shapes ---------------------------------------------------------------
add("rock_medium_A", "rocks", 3, "medium blocky rock",
    "A squat angular block with flat chiselled faces and bevelled corners, like a rough cube.",
    "Lavender-grey stone, lighter worn edges.",
    1500, 512, 0.7, "round", 10)
add("rock_medium_B", "rocks", 6, "medium wedge-shaped rock",
    "A low pointed wedge, one long sloping face and one steep broken face, a small chip missing.",
    "Lavender-grey stone with a touch of moss on the slope.",
    1500, 512, 0.55, "round", 8)
add("rock_medium_C", "rocks", 7, "medium lumpy round rock",
    "Two rounded lobes fused together like a peanut, smooth, a single hairline crack.",
    "Warm lavender-grey stone, slightly purple.",
    1500, 512, 0.6, "round", 8)
# ---- pond-edge stones: flat, water-worn, darker and damp ------------------------------------------------------
add("stone_pond_A", "rocks", 3, "flat water-worn river stone",
    "A wide flat oval stepping stone, very smooth rounded edges, slightly domed top, like a river pebble.",
    "Dark slate blue-grey, damp looking, darker wet band at the bottom edge.",
    800, 512, 0.22, "flat", 8, scale_axis="width", width=0.95)
add("stone_pond_B", "rocks", 6, "flat water-worn river stone",
    "A flat kidney-shaped stone with one notch, smooth and thin.",
    "Dark blue-grey stone, damp, a thin line of green algae at the bottom edge.",
    800, 512, 0.18, "flat", 6, scale_axis="width", width=0.7)
add("stone_pond_C", "rocks", 7, "flat layered river stone",
    "Two thin smooth slabs stacked and offset, rounded corners.",
    "Dark slate grey, damp, slightly purple.",
    800, 512, 0.26, "flat", 5, scale_axis="width", width=0.8)
add("stone_pond_D", "rocks", 8, "small flat round river stone",
    "A small thick disc, perfectly smooth, like a skipping stone.",
    "Dark grey-blue, damp, glossy on top.",
    600, 512, 0.14, "flat", 6, scale_axis="width", width=0.45)
# ---- pebble clusters: one mesh made of a few stones -----------------------------------------------------------
add("pebbles_A", "rocks", 7, "small cluster of five pebbles",
    "Five smooth rounded pebbles of different sizes touching each other in a tight group.",
    "Lavender-grey and slate pebbles, one warmer tan one.",
    700, 512, 0.16, "flat", 14, scale_axis="width", width=0.6, keep_parts=True)
add("pebbles_B", "rocks", 9, "small cluster of three angular stones",
    "Three small chipped angular stones leaning on each other.",
    "Lavender-grey stones with lighter chipped edges.",
    600, 512, 0.2, "flat", 10, scale_axis="width", width=0.5, keep_parts=True)
# ---- leafy bushes: dark green, broad leaves --------------------------------------------------------------------
add("bush_leafy_A", "plants", 1, "round leafy bush",
    "A dense dome of big broad overlapping leaves, each leaf clearly sculpted with a centre vein, no visible "
    "stems, slightly taller than wide.",
    "Dark green broad leaves, deeper blue-green inside, a few mossy olive leaves on top.",
    2500, 1024, 1.1, "round", 9, keep_parts=True)
add("bush_leafy_B", "plants", 4, "wide low leafy shrub",
    "A low spreading mound, twice as wide as tall, made of three leafy clumps with broad pointed leaves.",
    "Dark green leaves with mossy olive highlights.",
    2500, 1024, 0.7, "round", 8, keep_parts=True)
add("bush_leafy_C", "plants", 6, "sparse leafy bush with visible branches",
    "An open airy shrub: a few thin woody branches fanning upward, each ending in a cluster of large leaves.",
    "Dark green leaves; weathered brown twigs.",
    2500, 1024, 1.0, "round", 6, keep_parts=True)
# ---- ferns -----------------------------------------------------------------------------------------------------
add("fern_A", "plants", 5, "fern clump",
    "A rosette of eight long arching fronds with clearly cut leaflets, radiating from one centre.",
    "Mossy olive and deep green fronds, lighter spine.",
    1500, 512, 0.6, "round", 12, keep_parts=True)
add("fern_B", "plants", 8, "young curled fern clump",
    "Five upright fronds, two of them still curled into spirals at the tip.",
    "Fresh green fronds with warm amber curled tips.",
    1200, 512, 0.5, "round", 10, keep_parts=True)
# ---- wildflowers / ground cover (instanced, some with softly glowing petals) -------------------------------------
add("flowers_A", "plants", 5, "small clump of bell flowers",
    "Six thin stems with drooping bell-shaped flowers above a tuft of small leaves.",
    "Pale luminous blue-white petals that look softly glowing, dark green leaves.",
    800, 512, 0.35, "round", 24, keep_parts=True, emissive_hint="petals")
add("flowers_B", "plants", 8, "small clump of star flowers",
    "A low cushion of tiny round leaves dotted with five-petal star-shaped flowers.",
    "Warm amber and cream petals, mossy olive leaves.",
    800, 512, 0.2, "round", 24, keep_parts=True)
# ---- glowing mushrooms -------------------------------------------------------------------------------------------
add("mushrooms_A", "plants", 5, "cluster of five fantasy mushrooms",
    "Five mushrooms of different heights growing from one point, wide umbrella caps with spots, thick pale stems.",
    "Bioluminescent teal-cyan caps with brighter spots, pale cream stems.",
    1000, 512, 0.32, "round", 10, keep_parts=True, emissive_hint="caps")
add("mushrooms_B", "plants", 8, "cluster of tall thin fantasy mushrooms",
    "Seven slender mushrooms with small pointed bell caps on long curved stems, like a tiny bouquet.",
    "Bioluminescent soft blue caps, pale stems.",
    1000, 512, 0.4, "round", 8, keep_parts=True, emissive_hint="caps")
# ---- wood props ----------------------------------------------------------------------------------------------------
add("stump_A", "props", 5, "old tree stump",
    "A short wide stump with spreading roots, clear growth rings on the flat cut top, chunky bark plates, a "
    "little moss on one side.",
    "Weathered wood brown bark, pale amber cut top with ring lines, mossy olive patch.",
    1500, 512, 0.55, "round", 3)
add("log_fallen_A", "props", 4, "fallen mossy tree log",
    "A long thick log lying on its side, one broken jagged end and one cut end with rings, two short branch "
    "stubs, a blanket of moss along the top.",
    "Weathered wood brown bark, mossy olive blanket on top, pale cut end.",
    1500, 1024, 0.5, "long", 3, scale_axis="width", width=2.6)
add("log_seat_A", "props", 5, "short log seat",
    "A short upright section of tree trunk used as a stool, flat cut top with rings, thick bark, one axe notch.",
    "Weathered wood brown bark, warm amber cut top.",
    800, 512, 0.45, "round", 2)
add("log_seat_B", "props", 9, "split log bench",
    "A half log lying flat side up on two short log feet, a simple rustic bench.",
    "Weathered wood brown, smooth pale amber seat.",
    1000, 512, 0.42, "long", 1, scale_axis="width", width=1.5)
add("campfire_base_A", "props", 5, "ring of stones with stacked charred logs",   # attempt 2 wording (attempt 1 sculpted a flame in the middle: the words "no flames" invited one)
    "Eight rounded stones in a tight circle around a small teepee of four short burnt logs, grey ash at the "
    "centre.",
    "Lavender-grey stones blackened with soot on the inside, charred black and brown logs with grey ash.",
    1500, 512, 0.4, "flat", 1, scale_axis="width", width=1.2, keep_parts=True)

# Pilot result (2026-12-02): the same pine prompt on both models gave two equally good trees — a slender one from
# meshy-7.1 and a fuller, chunkier one from the smart-topology model at half the price. With 412 credits in the
# account, the newest model is kept for the three assets at the centre of the picture; the rest use smart topology.
HERO = {"tree_pine_dark_A", "rock_boulder_A", "tree_conifer_warm_A"}
TIERS = {
    "hero": dict(credits=30, api=dict(ai_model="meshy-7.1", model_type="standard", should_remesh=True, topology="triangle")),
    "prop": dict(credits=15, api=dict(ai_model="meshy-t2.5", model_type="smart-topology")),
}

# ---- not generated (decisions in REPORT.md) ----------------------------------------------------------------------
NOT_FROM_MESHY = [
    dict(id="terrain_planet", category="terrain", source="code",
         why="The site's world is a small walkable planet used by the Playground game and by My Universe; its "
             "ground heights, shores, trail and collision live in assets/models/planet.bin. A generated island "
             "could not match that data, so the terrain mesh is built in code from the same height grid "
             "(scripts/build_terrain.mjs) and textured by a splat shader. 0 credits."),
    dict(id="cabin", category="hero", source="kept", why="Split out of the old fused mesh; geometry and textures kept."),
    dict(id="character", category="hero", source="kept", why="Already a separate rigged model (assets/models/character-hq.glb)."),
    dict(id="water", category="vfx", source="shader", why="Custom shader, never a mesh from Meshy."),
    dict(id="grass", category="vfx", source="code", why="GPU-instanced blades."),
]

def build():
    assets = []
    for a in A:
        prompt = STYLE_PREFIX.format(asset=a["noun"]) + " " + a["desc"]
        tex = a["tex"] + " " + PALETTE
        if len(prompt) > PROMPT_MAX: sys.exit(f"{a['id']}: prompt is {len(prompt)} chars (max {PROMPT_MAX})")
        if len(tex) > PROMPT_MAX: sys.exit(f"{a['id']}: texture prompt is {len(tex)} chars (max {PROMPT_MAX})")
        cat = a["category"]
        lods = True      # every asset carries LOD1 (50 %) and LOD2 (20 %): small things far from the camera are drawn light
        e = dict(a["extra"])
        # two quality tiers (prices checked against Meshy's official clients, Nov 2026):
        #   hero — the assets in HERO: the newest model at full detail (20-credit preview + 10-credit texture);
        #          we ask for ~3x the final triangle count, our own simplifier then keeps the silhouette and the
        #          normal map keeps the detail
        #   prop — everything small: Meshy's "smart topology" game-asset model (5-credit preview + 10-credit texture)
        tier = e.pop("tier", "hero" if a["id"] in HERO else "prop")
        poly = max(6000, a["tris"] * 3) if tier == "hero" else min(30000, max(1500, a["tris"] * 2))
        entry = dict(
            id=a["id"], category=cat, priority=a["priority"],
            prompt=prompt, texture_prompt=tex,
            target_polycount=a["tris"], texture_resolution=a["texres"],
            real_height_m=a["height"], instancing=True, count_in_scene=a["count"],
            material_name=a["id"], lods=lods,
            # trees and boulders keep a 1k normal map; small props get 512 or none (download budget)
            normal_map=cat in ("trees", "rocks", "props"),
            # normal maps are the heavy part of the download (UASTC): 512 px everywhere keeps the scene under budget
            normal_resolution=min(a["texres"], 512),
            keep_parts=bool(e.pop("keep_parts", False)),
            scale_axis=e.pop("scale_axis", "height"),
            expect=dict(aspect=a["aspect"], min_tris=400),
            tier=tier, est_credits=TIERS[tier]["credits"],
            api=dict(TIERS[tier]["api"], target_polycount=poly),
        )
        if "width" in e: entry["real_width_m"] = e.pop("width")
        entry.update(e)
        assets.append(entry)
    assets.sort(key=lambda x: (x["priority"], x["id"]))
    return dict(
        _readme="Generated by scripts/make_manifest.py — edit that file, not this one.",
        ai_model="latest",
        credit_cap=3000,
        style_prefix=STYLE_PREFIX, palette=PALETTE,
        defaults=dict(target_formats=["glb"], origin_at="bottom"),
        refine_defaults=dict(enable_pbr=True, texture_resolution="2k", target_formats=["glb"], origin_at="bottom"),
        tiers=TIERS,
        assets=assets, not_from_meshy=NOT_FROM_MESHY,
    )

if __name__ == "__main__":
    m = build()
    out = os.path.join(ROOT, "assets-src", "manifest.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w") as f: json.dump(m, f, indent=1)
    by = {}
    for a in m["assets"]: by.setdefault(a["priority"], []).append(a["id"])
    print(f"{len(m['assets'])} assets -> {out}")
    for p in sorted(by): print(f"  priority {p}: {', '.join(by[p])}")
    print("longest prompt:", max(len(a["prompt"]) for a in m["assets"]), "chars")

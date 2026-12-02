#!/usr/bin/env python3
"""Lift the OLD dark firs out of the fused planet mesh (assets/models/planet-hq.glb) as separate game assets, texture as painted.

    python3 scripts/extract_old_firs.py [--work DIR] [--no-qc] [--keep-work]

  writes  public/models/trees/old_firs_camp.glb      every dark fir within CAMP_RADIUS of the camp, one node + mesh each (old_fir_01 ...,
                                                     sorted by distance to the camp), world coordinates, identity transforms; one
                                                     material "old_fir", one repacked texture set (meshopt + KTX2)
          public/models/trees/old_fir_A|B|C.glb      three of them as instanceable variants (origin = trunk base, +Y = planet normal there),
                                                     LOD0 / LOD1 / LOD2 (scripts/process_asset.mjs --lods), own small texture set
          assets-src/old_firs.json                   where each tree stood and what each file holds
          assets-src/qc/old_firs.png                 the title camera: the old fused mesh | old_firs_camp.glb alone | both (trees tinted)
          assets-src/qc/old_fir_variants.png         QC rows of A / B / C (scripts/qc_render.mjs)
  needs   python3 with numpy, scipy, Pillow; node with the repo's node_modules (scripts/extract_old_firs_helper.mjs decodes Draco and
          renders the title view, scripts/process_asset.mjs writes meshopt + KTX2 and the LODs, scripts/qc_render.mjs draws the QC rows),
          tools/ktx (KTX2 encoder).

Method (every threshold is a named constant below; the cabin's extraction, scripts/extract_cabin.py, is the model for steps 5-8)
  1 region    triangles within REGION_R (arc on the R = 9.5 m sphere) of the camp, world.js CAMP = at(.7, -.2); height of every vertex
              above the planet.bin ground (the T grid is the ground WITHOUT trees, see assets-src/audit/world_planet.md section 2);
              vertices at the same spot are welded, triangles sharing an edge are neighbours.
  2 tops      every summit of the surface with a topographic PROMINENCE of at least PROM_MIN and a height of at least TOP_MIN_H
              (a sweep from the highest vertex down, union-find over the welded vertices). A fir top is a sharp spike that stands
              metres above the saddle to its neighbour; the curled tip of a branch, a bump on a bush, a fold of a roof do not.
              Each summit owns the part of the surface above the saddle where it first meets another summit (its OWN region: no
              other tree reaches up there). A summit is a dark fir when its top TOP_PROBE m is fir-coloured (dark olive, FIR_HUE /
              FIR_VAL) and not orange (the yellow trees) or blue (roof, rocks), and its trunk base (step 3) is within CAMP_RADIUS.
  3 axis      the firs lean (up to ~15 degrees). In every AXIS_SLAB-thick slice of a tree's own region the axis is the point the
              surface normals point away from (least squares over the normal lines, robust weights); a straight line fitted to the
              slice points from the top down, extended to the ground, gives the trunk base. Where a trunk shows below the crown it
              is refined: near-vertical faces between TRUNK_BAND vote for circle centres (a Hough transform, radii TRUNK_RADII); the
              strongest vote within TRUNK_SEARCH of the extended line is the trunk.
  4 cut       the planet is ONE continuous surface; each fir is cut out with a minimum cut over the triangle graph, like the cabin:
                fir for sure       its own region above the saddle (step 2), and the trunk core (ROI < TRUNK_CORE around the axis)
                not this fir       other firs' sure parts; the ground (vertices below GROUND_H, flat lawn round the foot); orange
                                   (yellow trees) and blue (rocks, roof) triangles away from this fir's tip; the house; anything
                                   outside the region of interest (normalised distance to the axis Q_REGION)
                in between         the cut runs where it is cheapest: along concave creases (where Meshy fused two objects: branch
                                   into bush, branch into branch, trunk into lawn), pushed by the normalised distance q = distance
                                   to the axis / crown radius there (crown radius = CROWN_SLOPE * depth below the top + CROWN_TIP),
                                   by a rival fir that is nearer (in q), and by LOW_K for low stuff away from the trunk (bushes)
              then: a triangle claimed by two firs goes to the one with the smaller q; per fir the largest connected piece; small
              pieces cut off by the cut are put back where they hang only on this fir.
  5 foot      the cut loop round the trunk (the one that touches the ground) is extended SKIRT_DEPTH m straight down toward the
              planet centre, below both the old lawn and the planet.bin ground; the new faces repeat the bark texels of the face
              they hang from (mirrored at the cut); a fan closes the bottom. Other open loops (where a neighbour was fused) stay
              open: the material is double-sided, as the old planet material was.
  6 textures  no resampling: each UV island's texel rectangle (+ ISLAND_PAD) is copied from the 4096 planet atlas into a new atlas
              (normal map: the same layout at half size), foreign texels inside a rectangle are replaced by the island's nearest own
              texel, UVs are translated (scripts/extract_cabin.py repack()). One atlas for the camp file, one per variant.
  7 files     the camp file: one node per fir in world coordinates; base colour KTX2 (BASE_CODEC), then process_asset.mjs
              --compress-only (normal map UASTC, meshopt geometry). Variants: the tree in its own frame (origin = trunk base,
              +Y = planet normal there, +Z = the planet's +Z made tangent), process_asset.mjs --lods (100 / 50 / 20 %), then the
              helper moves the origin back from "lowest vertex" to the trunk base.
"""
import argparse, json, math, os, shutil, struct, subprocess, sys, tempfile
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import maximum_flow, breadth_first_order, connected_components

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLANET_GLB = os.path.join(ROOT, 'assets/models/planet-hq.glb')
PLANET_BIN = os.path.join(ROOT, 'assets/models/planet.bin')
OUT_CAMP = os.path.join(ROOT, 'public/models/trees/old_firs_camp.glb')
OUT_VARIANT = os.path.join(ROOT, 'public/models/trees/old_fir_{}.glb')
OUT_JSON = os.path.join(ROOT, 'assets-src/old_firs.json')
OUT_QC = os.path.join(ROOT, 'assets-src/qc/old_firs.png')
OUT_QC_VAR = os.path.join(ROOT, 'assets-src/qc/old_fir_variants.png')
HELPER = os.path.join(ROOT, 'scripts/extract_old_firs_helper.mjs')
KTX = os.path.join(ROOT, 'tools/ktx/bin/ktx')

# ---------------------------------------------------------------- constants
R_DOME = 9.5                        # world.js R: radius of the camp dome, used by at(x, z) and for arc lengths
CAMP_MAP = (.7, -.2)                # world.js CAMP = at(.7, -.2)
CAMP_RADIUS = 11.0                  # m (arc): a fir belongs to the camp file when its trunk base is this close to CAMP
REGION_R = 13.5                     # m (arc): triangles looked at
SWEEP_FLOOR = .12                   # m above the ground: the summit sweep stops here (everything lower is ground)
TOP_MIN_H, PROM_MIN = 1.5, .9       # a summit: at least this high above the ground, standing at least this far above its saddle
TOP_PROBE = .5                      # m: the colour of a summit is read within this distance of it
FIR_HUE, FIR_VAL, FIR_SHARE = (40, 120), .5, .7       # fir foliage: hue in this range, value below FIR_VAL, this share of the probe
ORANGE = dict(hue=(12, 48), sat=.5, val=.45)          # the yellow trees' leaves (and the painted tips of some firs)
BLUE_RATIO = 1.08                   # b > 1.08 r: roof shingles, rocks (swapTrees kind 4)
HOUSE_MAP = dict(x=(.95, 4.4), z=(-5.4, -1.4))        # planet-trees.js: the cabin's footprint as the old tree cutter saw it
AXIS_SLAB, AXIS_SIG = .3, .12       # m: slice thickness; scale of the robust weight (distance of the axis from a normal line)
SEED_MARGIN, SEED_MIN_H, SEED_Q = .15, 1.3, .8   # the sure part of a fir: its own region from this far above its saddle, never below
                                    # SEED_MIN_H (bushes are lower), within SEED_Q of its crown (normalised distance q, step 4)
TRUNK_BAND = (.15, 1.0)             # m above the ground: near-vertical faces here vote for trunk centres (a Hough transform on the map)
TRUNK_RADII = np.arange(.06, .40, .02)
BARK = dict(hue=(8, 36), sat=(.3, .75), val=(.15, .44))  # the painted bark (about rgb 80 55 40); its faces count BARK_WEIGHT times
BARK_WEIGHT = 3.
TRUNK_SEP, TRUNK_MIN_VOTE, TRUNK_CANDIDATES = .4, .02, 80    # m between trunk candidates; weaker votes are no trunk; the strongest N are tried
TRUNK_SLAB, TRUNK_SLICES = .25, np.arange(.25, 1.6, .25)     # a trunk's line: centres of these slices, tracked from the ground up
TRUNK_HINTS = {                     # summit map (x, z) -> trunk candidate map (x, z), for firs whose trunk the matching gets wrong
    (-3.21, .55): (-4.34, .53),     # the fir left of the big one: its thick trunk leans 1.1 m (seen in a render of its column); the
}                                   # weak vote at (-3.40, .79) under its top is a branch
TRUNK_MATCH = .3                    # a trunk belongs to the summit its line misses by less than this share of the height (best pairs first)
TRUNK_CORE = .22                    # m round the axis: sure trunk between TRUNK_CORE_Z and TRUNK_CORE_TOP (or 40 % of the height)
TRUNK_CORE_Z, TRUNK_CORE_TOP = .35, 1.2
CROWN_SLOPE, CROWN_TIP, CROWN_MIN = .42, .2, .45     # crown radius at depth t below the top: max(CROWN_MIN, CROWN_SLOPE t + CROWN_TIP)
Q_REGION, Q_SOFT, Q_CAP = 1.5, 1.0, 50.               # region of interest of one fir (normalised distance q); q above Q_SOFT costs to keep
LEAN_MAX = 25.                      # deg: a crown axis that leans more than this is not believed (no trunk found: straight down from the top)
EXTRA_TRUNK_SEP = .6                # m: a trunk candidate this close to a used one is the same trunk
EXTRA_TRUNK_VOTE, EXTRA_TOP_R, EXTRA_TOP_SEP, EXTRA_SEED_R = .06, .7, .8, .35   # a strong trunk no summit took; its crown top within
                                    # EXTRA_TOP_R of its line, at least EXTRA_TOP_SEP from other tops; its sure part: EXTRA_SEED_R round that top
K_FAR, K_NEAR, K_RIVAL, K_ORANGE, K_TRUNK = 40., 8., 20., 20., 60.   # data costs per m2 (see header)
LOW_H, LOW_FREE, LOW_K = .7, .35, 10. # below LOW_H, farther than LOW_FREE from the axis: K per m2 to keep (bushes sit there)
GROUND_H = .05                      # m: triangles with every vertex lower than this are ground
LAWN_UPN, LAWN_H, LAWN_FREE = .75, .3, .3            # flat faces this low and this far from the axis are lawn too
ORANGE_TIP = .9                     # m below the top: orange there is the fir's own painted tip
ORANGE_PATCH = .05                  # m2: a connected orange patch this big is leaves of a yellow tree or an orange bush, never a fir
ORANGE_R, ORANGE_SHARE = .3, .5     # ... and so is an orange or brown face with more than this share of orange within ORANGE_R m
CREASE_DEG, CREASE_MIN = 22., .03   # cutting along a concave crease of angle a costs max(CREASE_MIN, exp(-(a / CREASE_DEG)^2)) per metre
PATCH_MAX_TRIS = 40                 # a piece this small, cut off from a fir and touching only it, is put back
FOOT_H, FOOT_SHARE = .35, .5         # a cut loop with this share of its length lower than FOOT_H above the ground is a foot (gets the skirt)
SKIRT_DEPTH = .25                   # m below the lowest of: the cut loop, the planet.bin ground (toward the planet centre)
SKIRT_UV_REACH = .6                 # new faces show the texels of the face they hang from, mirrored, up to this share of its height
MAX_TRIS = 25000                    # a fir with more triangles is simplified (gently) — none is, so far
ROUGHNESS, NORMAL_SCALE = .9, .3    # the old planet material: roughness .9, normalTexture.scale as the cabin (normalScale .3)
SRC_ATLAS = 4096
ISLAND_PAD = 2                      # texels of the old atlas copied round the faces (the bilinear neighbours and a little more)
CAMP_TEX_MAX, CAMP_NORMAL_MAX = 2048, 1024
VAR_TEX_MAX, VAR_NORMAL_MAX = 1024, 512
BASE_CODEC, UASTC_RDO = 'uastc', 1.0                  # base colour: UASTC (sharp painted strokes; ETC1S blurred the bark and the light tips)
TITLE_CAM = dict(eye=[0., 9.713 + 2.2, 15.4], fov=22.5)      # world.js REST: (0, FIRE.y + 2.2, 15.4), aimed at REST_AIM
SEAT_MAP = (1.06, .14)              # world.js SEAT = at(1.06, .14); REST_AIM = FIRE lerped .55 toward SEAT * |FIRE|
VARIANTS = {'A': 'tall and narrow', 'B': 'broad', 'C': 'smaller'}
SWAP_FIR_MAP, SWAP_FIR_R = (-2.15, 6.1), 1.7          # planet-trees.js swapTrees: FIRD = at(-2.15, 6.1), within 1.7 m: the fir it lifted


# ---------------------------------------------------------------- small tools (from scripts/extract_cabin.py)
def log(*a): print(*a, flush=True)

def at(x, z):
    """world.js at(x, z): metres east / south of the fire -> unit direction"""
    d = math.hypot(x, z)
    if d < 1e-9: return np.array([0., 1., 0.])
    a = d / R_DOME
    return np.array([math.sin(a) * x / d, math.cos(a), math.sin(a) * z / d])

def map_of(d):
    """inverse of at(): map coordinates [x, z] of unit direction(s)"""
    d = np.asarray(d, float); a = np.arccos(np.clip(d[..., 1], -1, 1)); s = np.hypot(d[..., 0], d[..., 2]); s = np.where(s < 1e-12, 1, s)
    return np.stack([a * R_DOME * d[..., 0] / s, a * R_DOME * d[..., 2] / s], -1)

def arc(a, b): return float(np.arccos(np.clip(np.dot(a, b), -1, 1)) * R_DOME)

def unit(v): v = np.asarray(v, float); return v / np.linalg.norm(v, axis=-1, keepdims=True)

class Land:
    """planet.bin: T = ground radius, HU = hull height above it (assets-src/audit/world_planet.md, section 2)"""
    def __init__(self, path):
        b = open(path, 'rb').read(); self.W, self.H = struct.unpack_from('<HH', b, 4)
        self.tmin, self.tstep, self.hstep = struct.unpack_from('<3f', b, 8); n = self.W * self.H
        self.T = np.frombuffer(b, np.uint8, n, 28).reshape(self.H, self.W).astype(float)
    def tap(self, A, d):
        W, H = self.W, self.H
        fu = (np.arctan2(d[..., 2], d[..., 1]) + np.pi) / (2 * np.pi) * W - .5
        fv = np.arccos(np.clip(d[..., 0], -1, 1)) / np.pi * H - .5
        i0 = np.floor(fu).astype(int); j0 = np.floor(fv).astype(int); tu = fu - i0; tv = fv - j0
        i1 = (i0 + 1) % W; i0 = i0 % W; j1 = np.clip(j0 + 1, 0, H - 1); j0 = np.clip(j0, 0, H - 1)
        return (A[j0, i0] * (1 - tu) + A[j0, i1] * tu) * (1 - tv) + (A[j1, i0] * (1 - tu) + A[j1, i1] * tu) * tv
    def ground(self, d): return self.tmin + self.tap(self.T, np.asarray(d, float)) * self.tstep

def weld(pos, tri, eps=1e-5):
    used, inv = np.unique(tri.ravel(), return_inverse=True)
    _, wid = np.unique(np.round(pos[used] / eps).astype(np.int64), axis=0, return_inverse=True)
    return wid.ravel()[inv].reshape(-1, 3), int(wid.max()) + 1

def tri_adjacency(wt, nv):
    """pairs of triangles sharing an edge, and that edge's key a * nv + b (a < b)"""
    e = np.stack([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]], 1).reshape(-1, 2); e = np.sort(e, 1)
    ek = e[:, 0].astype(np.int64) * nv + e[:, 1]; tid = np.repeat(np.arange(len(wt)), 3)
    o = np.argsort(ek, kind='stable'); ek = ek[o]; tid = tid[o]; same = ek[1:] == ek[:-1]
    return tid[:-1][same], tid[1:][same], ek[:-1][same]

def components(n, a, b, mask=None):
    """connected components (label = smallest member); nodes outside mask get -1"""
    if mask is not None: ok = mask[a] & mask[b]; a, b = a[ok], b[ok]
    G = coo_matrix((np.ones(len(a), np.int8), (a, b)), shape=(n, n))
    _, lab = connected_components(G, directed=False)
    first = np.full(lab.max() + 1, n); np.minimum.at(first, lab, np.arange(n)); lab = first[lab]
    return lab if mask is None else np.where(mask, lab, -1)

def texel(img, U):
    h, w = img.shape[:2]
    x = np.clip((U[..., 0] % 1.0) * w, 0, w - 1).astype(int); y = np.clip((U[..., 1] % 1.0) * h, 0, h - 1).astype(int)
    return img[y, x]

def hsv_of(col):
    mx = col.max(-1); mn = col.min(-1); dd = mx - mn; sat = np.where(mx > 0, dd / np.maximum(mx, 1e-9), 0)
    r, g, b = col[..., 0], col[..., 1], col[..., 2]; hue = np.zeros(mx.shape); nz = dd > 1e-9
    i = nz & (mx == r); hue[i] = ((g - b)[i] / dd[i]) % 6
    i = nz & (mx == g) & (mx != r); hue[i] = (b - r)[i] / dd[i] + 2
    i = nz & (mx == b) & (mx != r) & (mx != g); hue[i] = (r - g)[i] / dd[i] + 4
    return hue * 60, sat, mx

def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode: sys.stderr.write(r.stdout[-3000:] + r.stderr[-3000:]); raise SystemExit('failed: ' + ' '.join(map(str, cmd)))
    return r.stdout

def tangent_frame(up):
    up = unit(up); e1 = unit(np.cross(up, [0, 0, 1.])); e2 = np.cross(up, e1)      # e1 ~ +x on the map, e2 ~ +z (toward the title camera)
    if e2 @ at(0, 1) - up @ at(0, 1) * 0 < 0: pass
    return up, e1, e2


# ---------------------------------------------------------------- 1: region
def load_source(work):
    src = os.path.join(work, 'src')
    if not os.path.exists(os.path.join(src, 'meta.json')): run(['node', HELPER, 'decode', PLANET_GLB, src], cwd=ROOT)
    meta = json.load(open(os.path.join(src, 'meta.json')))
    pos = np.fromfile(os.path.join(src, 'pos.f32'), '<f4').reshape(-1, 3).astype(float); nrm = np.fromfile(os.path.join(src, 'nrm.f32'), '<f4').reshape(-1, 3).astype(float)
    uv = np.fromfile(os.path.join(src, 'uv.f32'), '<f4').reshape(-1, 2).astype(float); idx = np.fromfile(os.path.join(src, 'idx.u32'), '<u4').reshape(-1, 3).astype(np.int64)
    base = np.asarray(Image.open(os.path.join(src, meta['textures']['base']['file'])).convert('RGB')); normal = np.asarray(Image.open(os.path.join(src, meta['textures']['normal']['file'])).convert('RGB'))
    assert base.shape[0] == SRC_ATLAS and normal.shape[0] * 2 == SRC_ATLAS
    return pos, nrm, uv, idx, base, normal, meta

def build_region(pos, uv, idx, base, land):
    camp = at(*CAMP_MAP)
    cen_all = pos[idx].mean(1); d_all = unit(cen_all)
    ids = np.nonzero(np.arccos(np.clip(d_all @ camp, -1, 1)) * R_DOME < REGION_R)[0]; tri = idx[ids]; T = len(tri)
    A, B, C = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    fn = np.cross(B - A, C - A); area = .5 * np.linalg.norm(fn, axis=1); fn /= (2 * area[:, None] + 1e-20); cen = (A + B + C) / 3
    rad = unit(cen); upn = (fn * rad).sum(1)
    uvt = uv[tri]; uc = uvt.mean(1)
    col = np.stack([texel(base, uc)] + [texel(base, (uc + uvt[:, k]) / 2) for k in range(3)], 1).astype(float).mean(1) / 255
    hue, sat, val = hsv_of(col)
    wt, nv = weld(pos, tri); ea, eb, ek = tri_adjacency(wt, nv)
    wpos = np.zeros((nv, 3)); wpos[wt.ravel()] = pos[tri].reshape(-1, 3)
    wr = np.linalg.norm(wpos, axis=1); wd = wpos / wr[:, None]; wh = wr - land.ground(wd)
    th = wh[wt]
    hc = np.linalg.norm(cen, axis=1) - land.ground(rad)
    orange = (hue > ORANGE['hue'][0]) & (hue < ORANGE['hue'][1]) & (sat > ORANGE['sat']) & (val > ORANGE['val'])
    blue = col[:, 2] > col[:, 0] * BLUE_RATIO
    firc = (hue > FIR_HUE[0]) & (hue < FIR_HUE[1]) & (val < FIR_VAL)
    mp = map_of(rad); house = (rad[:, 1] > 0) & (mp[:, 0] > HOUSE_MAP['x'][0]) & (mp[:, 0] < HOUSE_MAP['x'][1]) & (mp[:, 1] > HOUSE_MAP['z'][0]) & (mp[:, 1] < HOUSE_MAP['z'][1])
    # crease weights of the shared edges (concave creases are cheap to cut along)
    elen = np.linalg.norm(wpos[ek // nv] - wpos[ek % nv], axis=1)
    ang = np.degrees(np.arccos(np.clip((fn[ea] * fn[eb]).sum(1), -1, 1))); concave = ((cen[eb] - cen[ea]) * fn[ea]).sum(1) > 1e-6
    wgt = elen * np.where(concave, np.maximum(CREASE_MIN, np.exp(-(ang / CREASE_DEG) ** 2)), 1.)
    log(f'1 region    {T} triangles within {REGION_R} m of the camp at{CAMP_MAP}, {nv} welded vertices, {len(ea)} shared edges')
    return dict(ids=ids, tri=tri, T=T, fn=fn, area=area, cen=cen, rad=rad, upn=upn, col=col, hue=hue, sat=sat, val=val, wt=wt, nv=nv, ea=ea, eb=eb, ek=ek,
                wpos=wpos, wd=wd, wh=wh, th=th, hc=hc, orange=orange, blue=blue, firc=firc, house=house, wgt=wgt, camp=camp)


# ---------------------------------------------------------------- 2: summits, their prominence and their own regions
def vertex_graph(G):
    wt, nv = G['wt'], G['nv']
    E = np.concatenate([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]]); E = np.unique(np.sort(E, 1), axis=0)
    A = coo_matrix((np.ones(2 * len(E), np.int8), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(nv, nv)).tocsr()
    return A

def sweep(G, A, marked=None):
    """union-find over the welded vertices from the highest down (h > SWEEP_FLOOR).
       marked=None: -> prominence of every summit (0 for a vertex that is no summit, inf for the highest of a piece)
       marked=array of summit vertices: -> for each, the height at which its piece first meets the piece of another marked summit"""
    wh, nv = G['wh'], G['nv']
    order = np.argsort(-wh); order = order[wh[order] > SWEEP_FLOOR]
    parent = np.arange(nv); peak = np.arange(nv); done = np.zeros(nv, bool)
    prom = np.zeros(nv); is_peak = np.zeros(nv, bool)
    owner = {}                       # component root -> set of marked summits in it
    meet = {}
    mk = set(map(int, marked)) if marked is not None else None
    def find(i):
        r = i
        while parent[r] != r: r = parent[r]
        while parent[i] != r: parent[i], i = r, parent[i]
        return r
    ind, ptr = A.indices, A.indptr
    for v in order:
        done[v] = True
        nbs = ind[ptr[v]:ptr[v + 1]]; nbs = nbs[done[nbs]]
        if not len(nbs): is_peak[v] = True; prom[v] = np.inf
        if mk is not None and v in mk: owner[v] = {v}
        for u in nbs:
            a, b = find(v), find(u)
            if a == b: continue
            if mk is None:
                lo, hi = (a, b) if wh[peak[a]] < wh[peak[b]] else (b, a)
                if is_peak[peak[lo]] and peak[lo] != v: prom[peak[lo]] = wh[peak[lo]] - wh[v]
                parent[lo] = hi
            else:
                sa, sb = owner.pop(a, set()), owner.pop(b, set())
                if sa and sb:
                    for k in sa | sb: meet.setdefault(k, wh[v])
                parent[a] = b
                if sa | sb: owner[b] = sa | sb
    if mk is None: return np.where(is_peak, prom, 0.)
    return {k: meet.get(k, SWEEP_FLOOR) for k in mk}

def own_region(G, A, top, level):
    """welded vertices joined to `top` through vertices higher than `level`"""
    wh = G['wh']; ok = wh > level; seen = np.zeros(G['nv'], bool); seen[top] = True; st = [top]
    ind, ptr = A.indices, A.indptr
    while st:
        v = st.pop(); nb = ind[ptr[v]:ptr[v + 1]]; nb = nb[ok[nb] & ~seen[nb]]; seen[nb] = True; st.extend(nb.tolist())
    return seen

def find_summits(G, A):
    prom = sweep(G, A)
    wh = G['wh']; cand = np.nonzero((prom >= PROM_MIN) & (wh >= TOP_MIN_H))[0]; cand = cand[np.argsort(-wh[cand])]
    meet = sweep(G, A, cand)
    # colour round each summit
    from scipy.spatial import cKDTree
    kd = cKDTree(G['cen'])
    out = []
    for v in cand:
        n = kd.query_ball_point(G['wpos'][v], TOP_PROBE)
        w = G['area'][n]; s = lambda m: float((w * m[n]).sum() / max(w.sum(), 1e-12))
        out.append(dict(v=int(v), top=G['wpos'][v].copy(), H=float(wh[v]), prom=float(prom[v]), saddle=float(meet[int(v)]),
                        fir=s(G['firc']), orange=s(G['orange']), blue=s(G['blue']), map=map_of(G['wd'][v]).tolist()))
    log(f'2 summits   {len(out)} with prominence >= {PROM_MIN} m and height >= {TOP_MIN_H} m: ' +
        ', '.join(f"({s['map'][0]:.1f},{s['map'][1]:.1f}) {s['H']:.1f} m{' fir' if s['fir'] >= FIR_SHARE and s['orange'] < .2 and s['blue'] < .2 else ''}" for s in out))
    return out


# ---------------------------------------------------------------- 3: axis and trunk
def slice_centre(X, Y, ux, uy, w, pred, sig=AXIS_SIG, win=.45, it=10):
    """the point the normal lines (p, -u) of one slice point away from: robust least squares, starting at pred"""
    c = np.array(pred, float); pred = np.asarray(pred, float); tot = 0.
    for _ in range(it):
        vx, vy = c[0] - X, c[1] - Y; t = vx * ux + vy * uy; perp = np.abs(vx * uy - vy * ux)
        ww = w / (1 + (perp / sig) ** 2) * (t < 0); tot = float(ww.sum())
        if tot < 1e-6: return c, 0.
        Pxx, Pxy, Pyy = 1 - ux * ux, -ux * uy, 1 - uy * uy
        M = np.array([[(ww * Pxx).sum(), (ww * Pxy).sum()], [(ww * Pxy).sum(), (ww * Pyy).sum()]]) + .05 * tot * np.eye(2)
        b = np.array([(ww * (Pxx * X + Pxy * Y)).sum(), (ww * (Pxy * X + Pyy * Y)).sum()]) + .05 * tot * pred
        new = np.linalg.solve(M, b); dd = new - pred; L = np.linalg.norm(dd)
        c = pred + dd / L * win if L > win else new
    return c, tot

def is_bark(G): h, s, v = G['hue'], G['sat'], G['val']; return (h > BARK['hue'][0]) & (h < BARK['hue'][1]) & (s > BARK['sat'][0]) & (s < BARK['sat'][1]) & (v > BARK['val'][0]) & (v < BARK['val'][1])

def trunk_candidates(G):
    """circle centres voted by near-vertical faces between TRUNK_BAND (bark-coloured ones count BARK_WEIGHT times), on the map"""
    hc, upn = G['hc'], G['upn']
    m = (hc > TRUNK_BAND[0]) & (hc < TRUNK_BAND[1]) & (np.abs(upn) < .5) & ~G['orange'] & ~G['blue']
    c = G['cen'][m]; n = G['fn'][m]; a = G['area'][m] * np.where(is_bark(G)[m], BARK_WEIGHT, 1.); dd = G['rad'][m]
    nh = n - dd * (n * dd).sum(1)[:, None]; nh /= np.linalg.norm(nh, axis=1)[:, None] + 1e-20
    mp0 = map_of(G['rad']); x0, z0 = mp0.min(0) - 1; x1, z1 = mp0.max(0) + 1; px = 50
    W, H = int((x1 - x0) * px) + 1, int((z1 - z0) * px) + 1; acc = np.zeros((H, W))
    for rr in TRUNK_RADII:
        mp = map_of(unit(c - nh * rr)); x = ((mp[:, 0] - x0) * px).astype(int); y = ((mp[:, 1] - z0) * px).astype(int)
        ok = (x >= 0) & (x < W) & (y >= 0) & (y < H)
        np.add.at(acc, (y[ok], x[ok]), a[ok] / (2 * math.pi * rr))
    acc = ndi.gaussian_filter(acc, 2); mx = ndi.maximum_filter(acc, size=int(TRUNK_SEP * px))
    pk = np.argwhere((acc == mx) & (acc > TRUNK_MIN_VOTE)); v = acc[pk[:, 0], pk[:, 1]]; o = np.argsort(-v)
    return [(float(pk[i, 1] / px + x0), float(pk[i, 0] / px + z0), float(v[i])) for i in o]

def trunk_line(G, land, xz):
    """the trunk standing at map xz: centres of TRUNK_SLAB slices from the ground up (tracked), and the straight line through them"""
    bd = at(*xz); up, e1, e2 = tangent_frame(bd); origin = bd * float(land.ground(bd))
    near = np.nonzero((np.linalg.norm(G['cen'] - origin, axis=1) < 2.2) & ~G['orange'] & ~G['blue'])[0]
    q = G['cen'][near] - origin; X, Y, Z = q @ e1, q @ e2, q @ up
    n = G['fn'][near]; nx, ny = n @ e1, n @ e2; nh = np.hypot(nx, ny) + 1e-9; ux, uy = nx / nh, ny / nh
    w0 = G['area'][near] * nh * np.where(is_bark(G)[near], BARK_WEIGHT, 1.)
    c = np.zeros(2); pts = []
    for zc in TRUNK_SLICES:
        m = (Z > zc - TRUNK_SLAB / 2) & (Z < zc + TRUNK_SLAB / 2) & (np.hypot(X - c[0], Y - c[1]) < .45)
        if m.sum() < 5: break
        cc, tot = slice_centre(X[m], Y[m], ux[m], uy[m], w0[m], c, sig=.08, win=.15)
        if tot < 1e-3: break
        pts.append((zc, cc[0], cc[1], tot)); c = cc
    if len(pts) < 3: return None
    P = np.array(pts); w = np.sqrt(P[:, 3])
    cx = np.polyfit(P[:, 0], P[:, 1], 1, w=w); cy = np.polyfit(P[:, 0], P[:, 2], 1, w=w)
    return dict(origin=origin, frame=(up, e1, e2), c0=np.array([cx[1], cy[1]]), slope=np.array([cx[0], cy[0]]), n=len(pts))

def crown_line(G, A, s, land):
    """the axis in the fir's own region (above its saddle): slice centres from the top down, a straight line through them"""
    top = s['top']; H = s['H']
    up, e1, e2 = tangent_frame(top); origin = up * float(land.ground(up))
    level = max(s['saddle'] + SEED_MARGIN, SWEEP_FLOOR)
    own_t = own_region(G, A, s['v'], level)[G['wt']].all(1)
    sel = np.nonzero(own_t & ~G['orange'] & ~G['blue'])[0]
    q = G['cen'][sel] - origin; X, Y, Z = q @ e1, q @ e2, q @ up
    n = G['fn'][sel]; nx, ny = n @ e1, n @ e2; nh = np.hypot(nx, ny) + 1e-9; ux, uy = nx / nh, ny / nh
    w0 = G['area'][sel] * nh
    zs, cs, ws = [H], [np.zeros(2)], [1.]
    def fit():
        zz, cc, ww = np.array(zs), np.array(cs), np.array(ws); ww = ww.copy(); ww[0] = max(ww[1:].sum(), 1e-3) * .5
        M = np.stack([np.ones_like(zz), zz - H], 1) * np.sqrt(ww)[:, None]
        return np.linalg.lstsq(M, cc * np.sqrt(ww)[:, None], rcond=None)[0]
    zc = H - AXIS_SLAB / 2
    while zc > max(level, .05):
        co = fit() if len(zs) >= 3 else None; pred = co[0] + co[1] * (zc - H) if co is not None else cs[-1]
        m = (Z >= zc - AXIS_SLAB / 2) & (Z < zc + AXIS_SLAB / 2) & (np.hypot(X - pred[0], Y - pred[1]) < 1.2 * max(CROWN_MIN, CROWN_SLOPE * (H - zc) + CROWN_TIP))
        if m.sum() >= 8:
            c, tot = slice_centre(X[m], Y[m], ux[m], uy[m], w0[m], pred)
            if tot > 1e-4: zs.append(zc); cs.append(c); ws.append(tot)
        zc -= AXIS_SLAB
    co = fit() if len(zs) >= 3 else np.zeros((2, 2))
    return dict(origin=origin, frame=(up, e1, e2), ext=co[0] + co[1] * (0 - H), slope=co[1], n=len(zs) - 1, level=level)

def find_trees(G, A, summits, land):
    """pairs every summit with the trunk whose line passes nearest to it (normalised by the height), then fixes each fir's axis"""
    camp = G['camp']
    cands = trunk_candidates(G)[:TRUNK_CANDIDATES]
    lines = [trunk_line(G, land, (x, z)) for x, z, v in cands]
    match = {}; used = set()
    for i, s in enumerate(summits):                                                 # trunks read off the renders (TRUNK_HINTS) first
        for (tx, tz), (bx, bz) in TRUNK_HINTS.items():
            if math.hypot(s['map'][0] - tx, s['map'][1] - tz) > .3: continue
            j = int(np.argmin([math.hypot(x - bx, z - bz) for x, z, v in cands]))
            if math.hypot(cands[j][0] - bx, cands[j][1] - bz) < .3 and lines[j] is not None: match[i] = (j, 0., 0.); used.add(j)
    for i in sorted(range(len(summits)), key=lambda i: -summits[i]['H']):          # tallest first; each trunk serves one summit
        s = summits[i]; best = None
        if i in match: continue
        for j, L in enumerate(lines):
            if L is None or j in used: continue
            up, e1, e2 = L['frame']; t = s['top'] - L['origin']; zt = t @ up
            if zt < .5: continue
            pred = L['c0'] + L['slope'] * zt; miss = math.hypot(t @ e1 - pred[0], t @ e2 - pred[1])
            if miss / zt >= TRUNK_MATCH: continue
            score = cands[j][2] * (1 - miss / zt / TRUNK_MATCH)                     # a strong trunk whose line runs close to the top
            if best is None or score > best[0]: best = (score, j, miss / zt, miss)
        if best: match[i] = best[1:]; used.add(best[1])
    trees = []
    for i, s in enumerate(summits):
        fir = s['fir'] >= FIR_SHARE and s['orange'] < .2 and s['blue'] < .2
        if not fir: continue
        if i in match:
            j, nm, miss = match[i]; L = lines[j]; up, e1, e2 = L['frame']
            foot = L['origin'] + e1 * L['c0'][0] + e2 * L['c0'][1]; how = f'trunk at ({cands[j][0]:.2f}, {cands[j][1]:.2f}), its line passes {miss:.2f} m from the top'
        else:
            cl = crown_line(G, A, s, land); up, e1, e2 = cl['frame']; foot = cl['origin'] + e1 * cl['ext'][0] + e2 * cl['ext'][1]
            how = f'no trunk line reaches the top: crown axis extended ({cl["n"]} slices)'
            if math.degrees(math.atan2(np.linalg.norm(cl['ext']), s['H'])) > LEAN_MAX: foot = cl['origin']; how = 'no trunk line reaches the top: straight down from it'
        trees.append(dict(summit=i, top=s['top'], H=s['H'], base=unit(foot) * float(land.ground(unit(foot))), trunk=i in match, how=how))
    # firs whose top hides in a neighbour's crown: a strong trunk no summit took, with a fir crown on its line
    wpos, wh = G['wpos'], G['wh']; firv = np.zeros(G['nv'], bool); firv[G['wt'][G['firc']].ravel()] = True
    from scipy.spatial import cKDTree
    kd = cKDTree(G['cen'])
    for j, (x, z, v) in enumerate(cands):
        L = lines[j]
        if j in used or L is None or v < EXTRA_TRUNK_VOTE: continue
        if any(math.hypot(x - cands[u][0], z - cands[u][1]) < EXTRA_TRUNK_SEP for u in used if isinstance(u, int)): continue   # the other side of a thick trunk
        up, e1, e2 = L['frame']; q = wpos - L['origin']; zz = q @ up
        pred = L['c0'][None, :] + np.outer(zz, L['slope']); rho = np.hypot(q @ e1 - pred[:, 0], q @ e2 - pred[:, 1])
        cand = np.nonzero(firv & (rho < EXTRA_TOP_R) & (wh > TOP_MIN_H))[0]
        if not len(cand): continue
        tv = cand[np.argmax(zz[cand])]; top = wpos[tv]
        n = kd.query_ball_point(top, TOP_PROBE); w = G['area'][n]
        fs = float((w * G['firc'][n]).sum() / w.sum()); os_ = float((w * G['orange'][n]).sum() / w.sum())
        if fs < FIR_SHARE or os_ >= .2: continue
        if any(np.linalg.norm(t_['top'] - top) < EXTRA_TOP_SEP for t_ in trees): continue
        foot = L['origin'] + e1 * L['c0'][0] + e2 * L['c0'][1]
        trees.append(dict(summit=None, v=int(tv), top=top, H=float(wh[tv]), base=unit(foot) * float(land.ground(unit(foot))), trunk=True,
                          how=f'trunk at ({x:.2f}, {z:.2f}) (vote {v:.2f}) with a fir crown on its line, top hidden in a neighbour'))
        used.add(j); match[('extra', j)] = None
    for t_ in trees:
        bd = unit(t_['base']); t_['dir'] = bd; t_['map'] = map_of(bd).tolist(); t_['camp'] = arc(bd, camp)
        t_['lean'] = math.degrees(math.acos(min(1, unit(t_['top'] - t_['base']) @ bd)))
    log(f'3 trees     {len(cands)} trunk candidates; {len(trees)} firs: ' + '; '.join(
        f"top ({map_of(unit(t_['top']))[0]:.1f},{map_of(unit(t_['top']))[1]:.1f}) {t_['H']:.1f} m -> base ({t_['map'][0]:.2f},{t_['map'][1]:.2f}), {t_['camp']:.1f} m from the camp, lean {t_['lean']:.0f} deg, {t_['how']}" for t_ in trees))
    return trees


# ---------------------------------------------------------------- 4: the cut
def axis_coords(G, tree):
    b = tree['base']; ax = unit(tree['top'] - b); L = float(np.linalg.norm(tree['top'] - b))
    q = G['cen'] - b; z = q @ ax; rho = np.linalg.norm(q - np.outer(z, ax), axis=1)
    r = np.maximum(CROWN_MIN, CROWN_SLOPE * (L - z) + CROWN_TIP)
    qn = np.where((z > -.4) & (z < L + .3), rho / r, Q_CAP)
    return z, rho, qn, L

def min_cut(G, roi, src, snk, keep_cost, drop_cost, SC=1e5):
    """binary minimum cut over the triangles in roi (edges weighted by G['wgt']); -> bool array: on the source side"""
    T = G['T']; ea, eb = G['ea'], G['eb']
    ids = np.nonzero(roi)[0]; n = len(ids); loc = np.full(T, -1); loc[ids] = np.arange(n)
    inn = roi[ea] & roi[eb]; edge_out = np.zeros(T, bool); m = roi[ea] ^ roi[eb]; edge_out[ea[m]] = True; edge_out[eb[m]] = True
    BIG = int(1e9); s_, t_ = n, n + 1
    cap = np.maximum(1, G['wgt'][inn] * SC).astype(np.int64)
    cs = np.where(src[ids], BIG, np.minimum(drop_cost[ids] * SC, BIG).astype(np.int64))
    ct = np.where((snk[ids] | edge_out[ids]) & ~src[ids], BIG, np.minimum(keep_cost[ids] * SC, BIG).astype(np.int64))
    rows = np.concatenate([loc[ea[inn]], loc[eb[inn]], np.full(n, s_), np.arange(n)]); cols = np.concatenate([loc[eb[inn]], loc[ea[inn]], np.arange(n), np.full(n, t_)])
    Gm = coo_matrix((np.concatenate([cap, cap, cs, ct]), (rows, cols)), shape=(n + 2, n + 2)).tocsr()
    Gm.data = np.minimum(Gm.data, BIG).astype(np.int32)
    res = maximum_flow(Gm, s_, t_); resid = (Gm - res.flow).tocsr(); resid.data = np.maximum(resid.data, 0); resid.eliminate_zeros()
    got = np.zeros(n + 2, bool); got[breadth_first_order(resid, s_, return_predecessors=False)] = True
    out = np.zeros(T, bool); out[ids] = got[:n]
    return out, res.flow_value / SC

def cut_trees(G, A, summits, trees, land):
    T = G['T']; ea, eb = G['ea'], G['eb']; area, hc = G['area'], G['hc']
    bark = is_bark(G); colour_ok = bark | G['firc']
    sseed = [own_region(G, A, s['v'], max(s['saddle'] + SEED_MARGIN, SWEEP_FLOOR, SEED_MIN_H))[G['wt']].all(1) for s in summits]
    geo = [axis_coords(G, t) for t in trees]
    Q = np.stack([g[2] for g in geo]); RHO = np.stack([g[1] for g in geo]); Z = np.stack([g[0] for g in geo])
    taken = np.zeros(T, bool)
    for t in trees:
        if t['summit'] is not None: taken |= sseed[t['summit']]
    seeds = []
    for k, (t, (z, rho, qn, L)) in enumerate(zip(trees, geo)):
        sd = sseed[t['summit']] & (qn < SEED_Q) & ~G['orange'] if t['summit'] is not None else (np.linalg.norm(G['cen'] - t['top'], axis=1) < EXTRA_SEED_R) & ~taken & G['firc']
        if t['trunk']: sd |= (rho < TRUNK_CORE) & (z > TRUNK_CORE_Z) & (z < min(TRUNK_CORE_TOP, .4 * L)) & colour_ok & ~G['orange'] & ~G['blue']
        seeds.append(sd)
    for k in range(len(seeds)):                                  # a triangle in two firs' sure parts belongs to neither for sure
        others = np.zeros(T, bool)
        for j in range(len(seeds)):
            if j != k: others |= seeds[j]
        seeds[k] = seeds[k] & ~others if k == 0 else seeds[k]
    fir_ids = {t['summit'] for t in trees}
    not_fir = np.zeros(T, bool)
    for i, sd in enumerate(sseed):
        if i not in fir_ids: not_fir |= sd                         # yellow trees, the roof ...
    qmin = Q.min(0); kmin = Q.argmin(0); rmin = RHO[kmin, np.arange(T)]; depth = np.array([g[3] for g in geo])[kmin] - Z[kmin, np.arange(T)]
    allseed = np.zeros(T, bool)
    for sd in seeds: allseed |= sd
    ground = (G['th'] < GROUND_H).all(1)
    lawn = (G['upn'] > LAWN_UPN) & (hc < LAWN_H) & (rmin > TRUNK_CORE + LAWN_FREE)
    # stage 1: fir or not
    roi = qmin < Q_REGION
    olab = components(T, ea, eb, G['orange']); ou, oinv = np.unique(olab[G['orange']], return_inverse=True); oa = np.zeros(len(ou)); np.add.at(oa, oinv, area[G['orange']])
    leaves = np.zeros(T, bool); leaves[np.nonzero(G['orange'])[0]] = oa[oinv] > ORANGE_PATCH      # the yellow trees' leaves, orange bushes
    from scipy.spatial import cKDTree
    kd = cKDTree(G['cen']); nb = kd.query_ball_point(G['cen'][G['orange']], ORANGE_R)       # ... also where orange is broken into specks
    near_or = np.zeros(T); oi = np.nonzero(G['orange'])[0]
    for i, n in zip(oi, nb): near_or[n] += area[i]
    tot = np.zeros(T); cand = np.nonzero(near_or > 0)[0]
    for i, n in zip(cand, kd.query_ball_point(G['cen'][cand], ORANGE_R)): tot[i] = area[n].sum()
    leaves |= (near_or > ORANGE_SHARE * np.maximum(tot, 1e-12)) & (G['orange'] | bark) & (depth > ORANGE_TIP)
    snk = (ground | lawn | G['blue'] | G['house'] | not_fir | leaves) & ~allseed
    low = (hc < LOW_H) & (rmin > LOW_FREE)
    keep_cost = area * (K_FAR * np.maximum(0, qmin - Q_SOFT) + LOW_K * low + K_ORANGE * (G['orange'] & (depth > ORANGE_TIP)))
    zmin = Z[kmin, np.arange(T)]
    stem = (rmin < TRUNK_CORE + .1) & (zmin > -.1) & (zmin < TRUNK_CORE_TOP) & (hc > GROUND_H) & (np.abs(G['upn']) < .5) & colour_ok   # on the axis, upright: the trunk
    drop_cost = area * (K_NEAR * np.maximum(0, Q_SOFT - qmin) * (hc > LOW_H) + K_TRUNK * stem)
    F, c1 = min_cut(G, roi, allseed, snk, keep_cost, drop_cost)
    # stage 2: which fir (each against the others, inside F)
    kept = np.zeros((len(trees), T), bool); c2 = 0.
    for k in range(len(trees)):
        other = np.zeros(T, bool)
        for j in range(len(trees)):
            if j != k: other |= seeds[j]
        qo = np.min(np.delete(Q, k, 0), 0) if len(trees) > 1 else np.full(T, Q_CAP)
        kc = area * K_RIVAL * np.maximum(0, Q[k] - qo); dc = area * K_RIVAL * np.maximum(0, qo - Q[k])
        kept[k], c = min_cut(G, F & (Q[k] < Q_REGION), seeds[k] & F, other & ~seeds[k], kc, dc); c2 += c
    owner = np.full(T, -1)
    claim = kept.sum(0)
    owner[claim == 1] = np.argmax(kept, 0)[claim == 1]
    amb = F & (claim != 1); owner[amb] = np.argmin(np.where(kept[:, amb] | (claim[amb] == 0)[None, :], Q[:, amb], np.inf), 0)
    # each fir: its main piece; other pieces go to the fir they touch most (twice), else are dropped
    for it in range(3):
        moved = 0
        for k in range(len(trees)):
            m = owner == k; lab = components(T, ea, eb, m); u, c = np.unique(lab[lab >= 0], return_counts=True)
            if len(u) < 2: continue
            sc = np.array([(seeds[k] & (lab == x)).sum() * 1e6 + cc for x, cc in zip(u, c)]); main = u[np.argmax(sc)]
            for x in u:
                if x == main: continue
                pm = lab == x; nb = np.concatenate([owner[eb[pm[ea]]], owner[ea[pm[eb]]]]); nb = nb[(nb >= 0) & (nb != k)]
                owner[pm] = np.bincount(nb).argmax() if len(nb) and it < 2 else -1; moved += 1
        if not moved: break
    masks = [owner == k for k in range(len(trees))]
    log(f'4 cut       fir or not: {int(F.sum())} fir triangles (cut {c1:.1f}); which fir: cut {c2:.1f}; ' + ', '.join(f'{int(m.sum())}' for m in masks))
    return masks, seeds


# ---------------------------------------------------------------- 5: the foot
def boundary_loops(wt, keep, nv):
    """directed boundary edges of the kept triangles (a -> b as the kept triangle runs), chained into loops: [(a, b, tri, k)]"""
    E = np.stack([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]], 1)
    key = np.minimum(E[..., 0], E[..., 1]).astype(np.int64) * nv + np.maximum(E[..., 0], E[..., 1])
    uq, cnt = np.unique(key[keep].ravel(), return_counts=True)
    isb = np.isin(key, uq[cnt == 1]) & keep[:, None]; bt, bk = np.nonzero(isb)
    out = {}
    for t, k in zip(bt, bk): out.setdefault(int(E[t, k, 0]), []).append((int(E[t, k, 1]), int(t), int(k)))
    used, loops = set(), []
    for t, k in zip(bt, bk):
        a0 = int(E[t, k, 0])
        if (a0, int(E[t, k, 1])) in used: continue
        loop, cur = [], a0
        while True:
            cand = [x for x in out.get(cur, []) if (cur, x[0]) not in used]
            if not cand: break
            b, tt, kk = cand[0]; used.add((cur, b)); loop.append((cur, b, tt, kk)); cur = b
            if cur == a0: break
        loops.append(loop)
    return loops

def finish_tree(G, mask, pos, nrm, uv, land):
    """kept faces + a skirt under every loop that touches the ground; -> soup P3, N3, U3, src (row in `tri` each face takes its texels from), tri, info"""
    ids = np.nonzero(mask)[0]; tri = G['tri'][ids]; wt = G['wt'][ids]; nv = G['nv']; wpos, wh = G['wpos'], G['wh']
    fn, area = G['fn'][ids], G['area'][ids]
    keep = np.ones(len(ids), bool)
    loops = boundary_loops(wt, keep, nv)
    # normals of the vertices on a cut: from the kept faces only
    vn = np.zeros((nv, 3)); np.add.at(vn, wt.ravel(), np.repeat(fn * area[:, None], 3, 0)); vn /= np.linalg.norm(vn, axis=1)[:, None] + 1e-20
    bverts = np.zeros(nv, bool)
    for lp in loops:
        for a, b, t, k in lp: bverts[a] = True
    P3 = pos[tri].copy(); N3 = nrm[tri].copy(); U3 = uv[tri].copy(); onb = bverts[wt]; N3[onb] = vn[wt][onb]
    newP, newN, newU, newS = [], [], [], []
    feet = []
    def edge_uv(t, k):
        ua, ub, uc = uv[tri[t, k]], uv[tri[t, (k + 1) % 3]], uv[tri[t, (k + 2) % 3]]
        return ua, ub, ua + SKIRT_UV_REACH * (uc - ua), ub + SKIRT_UV_REACH * (uc - ub), (ua + ub) / 2 + SKIRT_UV_REACH * (uc - (ua + ub) / 2)
    for lp in loops:
        va = [a for a, b, t, k in lp]; L = np.linalg.norm(wpos[[b for a, b, t, k in lp]] - wpos[va], axis=1)
        low = wh[va] < FOOT_H
        if L[low].sum() < FOOT_SHARE * L.sum() or len(lp) < 3: continue
        feet.append(lp)
        bot = {}
        for v in set(va) | {b for a, b, t, k in lp}:
            d = unit(wpos[v]); bot[v] = d * (min(np.linalg.norm(wpos[v]), float(land.ground(d))) - SKIRT_DEPTH)
        quads = []
        for a, b, t, k in lp:
            ua, ub, ua2, ub2, um = edge_uv(t, k); pa, pb, qa, qb = wpos[a], wpos[b], bot[a], bot[b]
            for tp, tu, keys in (((pb, pa, qa), (ub, ua, ua2), (b, a, a)), ((pb, qa, qb), (ub, ua2, ub2), (b, a, b))):
                nf = np.cross(tp[1] - tp[0], tp[2] - tp[0]); ar = np.linalg.norm(nf) / 2
                if ar < 1e-8: continue
                quads.append((tp, tu, nf / (2 * ar), ar, keys, t))
        acc = {}
        for tp, tu, nf, ar, keys, t in quads:
            for kk in keys: acc[kk] = acc.get(kk, 0) + nf * ar          # a column (top and bottom) shares one smooth normal
        for tp, tu, nf, ar, keys, t in quads:
            newP.append(np.array(tp)); newU.append(np.array(tu)); newN.append(np.array([unit(acc[kk]) for kk in keys])); newS.append(t)
        c = np.mean([bot[a] for a, b, t, k in lp], 0); cn = -unit(c)                 # a fan under the lower rim
        for a, b, t, k in lp:
            ua, ub, ua2, ub2, um = edge_uv(t, k); tp = (bot[b], bot[a], c); nf = np.cross(tp[1] - tp[0], tp[2] - tp[0])
            if np.linalg.norm(nf) < 2e-8 or nf @ cn < 0: continue
            newP.append(np.array(tp)); newU.append(np.array([ub2, ua2, um])); newN.append(np.array([cn, cn, cn])); newS.append(t)
    src = np.arange(len(tri))
    if newP:
        P3 = np.concatenate([P3, np.array(newP)]); N3 = np.concatenate([N3, np.array(newN)]); U3 = np.concatenate([U3, np.array(newU)]); src = np.concatenate([src, np.array(newS)])
    # the trunk base: middle of the longest foot loop (the trunk's cut), on the planet.bin ground
    if feet:
        lp = max(feet, key=lambda l: np.linalg.norm(wpos[[b for a, b, t, k in l]] - wpos[[a for a, b, t, k in l]], axis=1).sum())
        F = wpos[[a for a, b, t, k in lp]]; seg = np.linalg.norm(np.roll(F, -1, 0) - F, axis=1); c = (F * seg[:, None]).sum(0) / seg.sum()
        d = unit(c); rr = F - np.outer(F @ d, d) - (c - d * (c @ d)); trunk_r = float(np.mean(np.linalg.norm(rr, axis=1)))
        loop_r = float(np.mean(np.linalg.norm(F, axis=1)))
    else:
        low = wpos[np.unique(wt.ravel())]; low = low[np.argsort(np.linalg.norm(low, axis=1) - land.ground(unit(low)))[:50]]; d = unit(low.mean(0)); trunk_r = 0.; loop_r = float(np.linalg.norm(low, axis=1).mean())
    info = dict(loops=len(loops), feet=len(feet), skirt=len(newP), dir=d, ground=float(land.ground(d)), trunk_r=trunk_r, loop_r=loop_r)
    return P3, N3, U3, src, tri, info


# ---------------------------------------------------------------- 6: textures (lossless, like scripts/extract_cabin.py repack(); packed tighter)
def skyline_pack(sizes, S):
    """bottom-left skyline packing of (w, h) rectangles into an S x S square; -> positions or None"""
    sky = [[0, 0, S]]                                                      # segments [x, y, width]
    pos = np.zeros((len(sizes), 2), int)
    for k in np.argsort(-sizes[:, 1] * 4096 - sizes[:, 0], kind='stable'):
        w, h = sizes[k]; best = None
        for i in range(len(sky)):
            x = sky[i][0]
            if x + w > S: break
            y = 0; j = i; rem = w
            while rem > 0:
                y = max(y, sky[j][1]); rem -= sky[j][2]; j += 1
            if y + h > S: continue
            if best is None or (y + h, x) < (best[0], best[2]): best = (y + h, i, x, y)
        if best is None: return None
        _, i, x, y = best; pos[k] = (x, y)
        new = [x, y + h, w]; end = x + w; out = sky[:i]
        rest = [seg[:] for seg in sky[i:]]
        while rest and rest[0][0] + rest[0][2] <= end: rest.pop(0)
        if rest and rest[0][0] < end: rest[0][2] -= end - rest[0][0]; rest[0][0] = end
        sky = out + [new] + rest
        merged = [sky[0]]
        for seg in sky[1:]:
            if seg[1] == merged[-1][1]: merged[-1][2] += seg[2]
            else: merged.append(seg)
        sky = merged
    return pos

def repack(U3, base, normal, max_size):
    """U3: (n, 3, 2) UVs of every face into the 4096 planet atlas -> new UVs, base colour atlas, normal atlas (half size), info.
       The texels the faces cover (grown by ISLAND_PAD) fall into connected regions; each region's rectangle is copied texel for texel
       (foreign texels inside it are replaced by the nearest needed one), the rectangles are packed with a skyline packer."""
    px = U3 * SRC_ATLAS
    im = Image.new('L', (SRC_ATLAS, SRC_ATLAS), 0); dr = ImageDraw.Draw(im)
    for q in px: dr.polygon([(float(a), float(b)) for a, b in q], fill=255, outline=255)
    need = ndi.binary_dilation(np.asarray(im) > 0, np.ones((3, 3), bool), iterations=ISLAND_PAD)
    lab, n = ndi.label(need); sl = ndi.find_objects(lab)
    rects = np.array([[s[1].start // 2 * 2, s[0].start // 2 * 2, 0, 0] for s in sl])
    rects[:, 2] = [-(-(s[1].stop - r[0]) // 2) * 2 for s, r in zip(sl, rects)]; rects[:, 3] = [-(-(s[0].stop - r[1]) // 2) * 2 for s, r in zip(sl, rects)]
    rects[:, 2] = np.minimum(rects[:, 2], SRC_ATLAS - rects[:, 0]); rects[:, 3] = np.minimum(rects[:, 3], SRC_ATLAS - rects[:, 1])
    c = np.clip(px.mean(1).astype(int), 0, SRC_ATLAS - 1); reg = lab[c[:, 1], c[:, 0]] - 1
    bad = reg < 0
    for k in range(3):
        if not bad.any(): break
        v = np.clip(px[bad, k].astype(int), 0, SRC_ATLAS - 1); reg[bad] = lab[v[:, 1], v[:, 0]] - 1; bad = reg < 0
    A = None
    for S in (256, 512, 1024, 2048, 4096):
        if S > max_size or rects[:, 2:].prod(1).sum() > S * S: continue
        dst = skyline_pack(rects[:, 2:], S)
        if dst is not None: A = S; break
    if A is None: raise SystemExit(f'the texels of these faces do not fit a {max_size}^2 atlas texel for texel')
    ind = ndi.distance_transform_edt(~need, return_distances=False, return_indices=True)
    src_b = base[tuple(ind)]; nmask = need.reshape(SRC_ATLAS // 2, 2, SRC_ATLAS // 2, 2).any((1, 3))
    ind = ndi.distance_transform_edt(~nmask, return_distances=False, return_indices=True); src_n = normal[tuple(ind)]
    out = np.zeros((A, A, 3), np.uint8); outn = np.zeros((A // 2, A // 2, 3), np.uint8); filled = np.zeros((A, A), bool)
    for (x0, y0, w, h), (X, Y) in zip(rects, dst):
        out[Y:Y + h, X:X + w] = src_b[y0:y0 + h, x0:x0 + w]; filled[Y:Y + h, X:X + w] = True
        outn[Y // 2:(Y + h) // 2, X // 2:(X + w) // 2] = src_n[y0 // 2:(y0 + h) // 2, x0 // 2:(x0 + w) // 2]
    ind = ndi.distance_transform_edt(~filled, return_distances=False, return_indices=True); out = out[tuple(ind)]      # gutters: nearest copied colour (for the mips)
    f2 = filled.reshape(A // 2, 2, A // 2, 2).any((1, 3)); ind = ndi.distance_transform_edt(~f2, return_distances=False, return_indices=True); outn = outn[tuple(ind)]
    off = (dst - rects[:, :2])[reg]; U = (px + off[:, None, :]) / A
    return U, out, outn, dict(regions=int(n), texels=int(need.sum()), size=A, used=float(filled.mean()))

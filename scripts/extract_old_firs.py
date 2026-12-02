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
SEED_MARGIN, SEED_MIN_H = .15, 1.3  # the sure part of a fir starts this far above its saddle, and never below SEED_MIN_H (bushes are lower)
TRUNK_BAND = (.12, .8)              # m above the ground: faces that vote for trunk centres
TRUNK_RADII = np.arange(.06, .34, .02)
TRUNK_SEARCH = .45                  # m: a trunk vote this close to the extended axis wins over the extension
TRUNK_MIN_VOTE = .03                # (m2 of vertical faces per m of circumference, smoothed) a weaker vote is not a trunk
TRUNK_CORE = .22                    # m round the axis below the crown: sure trunk (from TRUNK_CORE_Z up)
TRUNK_CORE_Z = .35
CROWN_SLOPE, CROWN_TIP, CROWN_MIN = .5, .25, .45      # crown radius at depth t below the top: max(CROWN_MIN, CROWN_SLOPE t + CROWN_TIP)
Q_REGION, Q_SOFT = 1.7, 1.0         # region of interest of one fir (normalised distance q); q above Q_SOFT costs to keep
K_FAR, K_NEAR, K_RIVAL = 30., 8., 25.               # data costs per m2 (see header)
RIVAL_RATIO = .8                    # another fir is the rival where its q < RIVAL_RATIO * this fir's q
LOW_H, LOW_FREE, LOW_K = .9, .4, 6. # below LOW_H, farther than LOW_FREE from the axis: K per m2 to keep (bushes sit there)
GROUND_H = .05                      # m: triangles with every vertex lower than this are ground
LAWN_UPN, LAWN_H, LAWN_FREE = .75, .3, .3            # flat faces this low and this far from the axis are lawn too
ORANGE_TIP = .9                     # m below the top: orange there is the fir's own painted tip
CREASE_DEG, CREASE_MIN = 22., .03   # cutting along a concave crease of angle a costs max(CREASE_MIN, exp(-(a / CREASE_DEG)^2)) per metre
PATCH_MAX_TRIS = 40                 # a piece this small, cut off from a fir and touching only it, is put back
SKIRT_DEPTH = .25                   # m below the lowest of: the cut loop, the planet.bin ground (toward the planet centre)
SKIRT_UV_REACH = .6                 # new faces show the texels of the face they hang from, mirrored, up to this share of its height
MAX_TRIS = 25000                    # a fir with more triangles is simplified (gently) — none is, so far
ROUGHNESS, NORMAL_SCALE = .9, .3    # the old planet material: roughness .9, normalTexture.scale as the cabin (normalScale .3)
SRC_ATLAS = 4096
ISLAND_PAD = 4                      # texels of the old atlas kept round every UV island (even: the normal map is half size)
MASK_GROW = 2                       # texels round an island's triangles that keep their old colour (bilinear neighbours)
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
    c = np.array(pred, float); tot = 0.
    for _ in range(it):
        vx, vy = c[0] - X, c[1] - Y; t = vx * ux + vy * uy; perp = np.abs(vx * uy - vy * ux)
        ww = w / (1 + (perp / sig) ** 2) * (t < 0); tot = float(ww.sum())
        if tot < 1e-6: return c, 0.
        Pxx, Pxy, Pyy = 1 - ux * ux, -ux * uy, 1 - uy * uy
        M = np.array([[(ww * Pxx).sum(), (ww * Pxy).sum()], [(ww * Pxy).sum(), (ww * Pyy).sum()]]) + .05 * tot * np.eye(2)
        b = np.array([(ww * (Pxx * X + Pxy * Y)).sum(), (ww * (Pxy * X + Pyy * Y)).sum()]) + .05 * tot * np.asarray(pred)
        new = np.linalg.solve(M, b); dd = new - pred; L = np.linalg.norm(dd)
        c = pred + dd / L * win if L > win else new
    return c, tot

def trunk_votes(G, sel, frame, centre, reach):
    """Hough votes for trunk centres from near-vertical faces (TRUNK_BAND) in the tangent plane of `frame` round `centre`"""
    up, e1, e2, origin = frame
    hc, upn = G['hc'][sel], G['upn'][sel]
    m = (hc > TRUNK_BAND[0]) & (hc < TRUNK_BAND[1]) & (np.abs(upn) < .45)
    s = sel[m]; c = G['cen'][s]; n = G['fn'][s]; a = G['area'][s]; dd = G['rad'][s]
    nh = n - dd * (n * dd).sum(1)[:, None]; nh /= np.linalg.norm(nh, axis=1)[:, None] + 1e-20
    px = 50; half = reach; W = int(2 * half * px) + 1
    acc = np.zeros((len(TRUNK_RADII), W, W))
    for k, rr in enumerate(TRUNK_RADII):
        p = c - nh * rr - origin; x = ((p @ e1 - centre[0] + half) * px).astype(int); y = ((p @ e2 - centre[1] + half) * px).astype(int)
        ok = (x >= 0) & (x < W) & (y >= 0) & (y < W)
        np.add.at(acc[k], (y[ok], x[ok]), a[ok] / (2 * math.pi * rr))
    acc = ndi.gaussian_filter(acc, (0, 1.5, 1.5)); tot = acc.sum(0)
    j = np.unravel_index(np.argmax(tot), tot.shape)
    rk = int(np.argmax(acc[:, j[0], j[1]]))
    return float(tot[j]), np.array([j[1] / px - half + centre[0], j[0] / px - half + centre[1]]), float(TRUNK_RADII[rk])

def find_axis(G, A, s, land, others_own):
    top = s['top']; H = s['H']
    up, e1, e2 = tangent_frame(top); g = float(land.ground(up)); origin = up * g; frame = (up, e1, e2, origin)
    level = max(s['saddle'] + SEED_MARGIN, SWEEP_FLOOR)
    own_v = own_region(G, A, s['v'], level); own_t = own_v[G['wt']].all(1)
    sel = np.nonzero(own_t & ~G['orange'] & ~G['blue'])[0]
    q = G['cen'][sel] - origin; X, Y, Z = q @ e1, q @ e2, q @ up
    n = G['fn'][sel]; nx, ny = n @ e1, n @ e2; nh = np.hypot(nx, ny) + 1e-9; ux, uy = nx / nh, ny / nh
    w0 = G['area'][sel] * nh
    zs, cs, ws = [H], [np.zeros(2)], [1.]
    def line_at(z):
        if len(zs) < 3: return cs[-1]
        zz, cc, ww = np.array(zs), np.array(cs), np.array(ws)
        Mx = np.stack([np.ones_like(zz), zz - H], 1) * np.sqrt(ww)[:, None]
        co = np.linalg.lstsq(Mx, cc * np.sqrt(ww)[:, None], rcond=None)[0]
        return co[0] + co[1] * (z - H)
    zc = H - AXIS_SLAB / 2
    while zc > max(level, .05):
        m = (Z >= zc - AXIS_SLAB / 2) & (Z < zc + AXIS_SLAB / 2)
        pred = line_at(zc)
        m &= np.hypot(X - pred[0], Y - pred[1]) < max(CROWN_MIN, CROWN_SLOPE * (H - zc) + CROWN_TIP) * 1.2
        if m.sum() >= 8:
            c, tot = slice_centre(X[m], Y[m], ux[m], uy[m], w0[m], pred)
            if tot > 1e-4: zs.append(zc); cs.append(c); ws.append(tot)
        zc -= AXIS_SLAB
    # the straight line through the slice points (and the top), extended to the ground
    zz, cc, ww = np.array(zs), np.array(cs), np.array(ws); ww[0] = max(ww[1:].sum(), 1e-3) * .5 if len(ww) > 1 else 1.
    Mx = np.stack([np.ones_like(zz), zz - H], 1) * np.sqrt(ww)[:, None]
    co = np.linalg.lstsq(Mx, cc * np.sqrt(ww)[:, None], rcond=None)[0] if len(zz) >= 3 else np.zeros((2, 2))
    ext = co[0] + co[1] * (0 - H)
    lean_ext = math.degrees(math.atan(np.linalg.norm(co[1]))) if len(zz) >= 3 else 0.
    # the trunk: votes of near-vertical faces near the extended line, not in another fir's own region
    reg = np.nonzero((np.linalg.norm(G['cen'] - (origin + e1 * ext[0] + e2 * ext[1]), axis=1) < TRUNK_SEARCH + .5) & ~others_own & ~G['orange'] & ~G['blue'])[0]
    vote, tc, tr = trunk_votes(G, reg, frame, ext, TRUNK_SEARCH + .3) if len(reg) else (0., ext, .15)
    use = vote >= TRUNK_MIN_VOTE and np.linalg.norm(tc - ext) <= TRUNK_SEARCH
    foot2 = tc if use else ext
    bd = unit(origin + e1 * foot2[0] + e2 * foot2[1]); base = bd * float(land.ground(bd))
    return dict(base=base, dir=bd, top=top, H=H, own_v=own_v, own_t=own_t, level=level, slices=list(zip(zs, [c.tolist() for c in cs], ws)),
                ext=ext, lean_ext=lean_ext, trunk_vote=vote, trunk_used=bool(use), trunk_r=tr if use else .15, frame=frame)

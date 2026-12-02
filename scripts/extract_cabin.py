#!/usr/bin/env python3
"""Split the CABIN out of the fused planet mesh (assets/models/planet-hq.glb) into its own game asset.

    python3 scripts/extract_cabin.py [--work DIR] [--no-qc] [--keep-work]

  writes  public/models/hero/cabin.glb          the cabin alone (meshopt + KTX2, materials "cabin" and "cabin_window_glass")
          assets-src/cabin_placement.json       where it stood: position + quaternion (asset frame -> world), door, windows, chimney
          assets-src/qc/cabin.png               QC row of the final file (scripts/qc_render.mjs)
          assets-src/qc/cabin_check.png         old fused mesh | final cabin.glb put back with the JSON, from the title camera and from behind
  needs   python3 with numpy, Pillow, scipy; node with the repo's node_modules (scripts/extract_cabin_helper.mjs decodes Draco / meshopt,
          scripts/process_asset.mjs --compress-only writes meshopt + KTX2, scripts/qc_render.mjs draws the QC row).

Method (every threshold is a named constant below)
  1 region    the triangles within REGION_R of the house (world.js PLACES[0] = at(2.6, -3.0)); planet.bin gives the ground radius there.
  2 frames    the two shingle planes (blue texels, more than ROOF_MIN_H above the planet.bin ground) give the house's own leaning axes;
              four planes are fitted to the walls. Everything about "inside / outside the walls" is measured against those planes.
  3 cut       the planet is ONE continuous surface, so the cabin is cut out with a minimum cut over the triangle graph:
                house for sure   the part above Y_UPPER that hangs together with the roof (the trees do not touch it there), wall
                                 triangles lying on a wall plane, protrusions that never reach the far field (the window flower box)
                not house        whatever sticks out further than D_TRIM and hangs together with something further than D_FAR (lawn,
                                 rocks, barrels, bushes); in front of the door (PORCH_X) the limit is D_FAR_PORCH so bench and steps stay
                in between       the cut runs where it is cheapest: along concave creases (wall / lawn, wall / rock ...), pushed by two
                                 colour hints (ground-like or green triangles cost K_GRASS per m2 to keep, wood near a wall or on the porch K_WOOD to drop)
              then: largest connected piece only, tiny cut-outs with no vertex of their own are put back.
  4 frame     origin = middle of the four wall planes on the plane fitted to the wall foot (so y = 0 is where the walls stand, on
              average); +Y = planet normal there, +Z = the door wall's normal made horizontal. The house leans about 14 degrees from
              that normal and its lot slopes; both stay in the geometry, as in the old scene.
  5 edges     normals of the vertices on the cut are recomputed from the kept faces; holes inside a wall (a bush was fused there) get a
              fan cap; every edge of a loop that touched the ground is extended: down along the wall to the foot line where a
              neighbour had covered the wall, then SKIRT_DEPTH further toward the planet centre. New faces start with the UVs of the
              edge they hang from and run SKIRT_UV_REACH of the way into the triangle above it (its texels, mirrored at the edge);
              a fan under the lower rim closes the underside.
  6 glass     triangles with at least GLASS_SHARE of "lamp" texels (the colour key of the old shader hook) -> "cabin_window_glass";
              its emissive texture = the pane texels' own colours times the key, black elsewhere.
  7 textures  no resampling: each UV island's texel rectangle (+ ISLAND_PAD) is copied from the 4096 planet atlas into a new atlas
              (normal map: the same layout at half size), foreign texels inside a rectangle are replaced by the island's nearest own
              texel, UVs are translated. The base colour is encoded as UASTC here (BASE_CODEC), then process_asset.mjs --compress-only
              does the rest (normal map UASTC, emissive ETC1S, meshopt geometry).
"""
import argparse, json, math, os, shutil, struct, subprocess, sys, tempfile
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import maximum_flow, breadth_first_order

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLANET_GLB = os.path.join(ROOT, 'assets/models/planet-hq.glb')
PLANET_BIN = os.path.join(ROOT, 'assets/models/planet.bin')
OUT_GLB = os.path.join(ROOT, 'public/models/hero/cabin.glb')
OUT_JSON = os.path.join(ROOT, 'assets-src/cabin_placement.json')
OUT_QC = os.path.join(ROOT, 'assets-src/qc/cabin.png')
OUT_CHECK = os.path.join(ROOT, 'assets-src/qc/cabin_check.png')
HELPER = os.path.join(ROOT, 'scripts/extract_cabin_helper.mjs')
KTX = os.path.join(ROOT, 'tools/ktx/bin/ktx')

# ---------------------------------------------------------------- constants
R_DOME = 9.5                        # world.js R: radius of the camp dome, used by at(x, z)
HOUSE_MAP = (2.6, -3.0)             # world.js PLACES[0].dir = at(2.6, -3.0), "the house body"
DOOR_NORMAL_MAP = (.359, .933)      # world.js DOORQ: N = (-u[1], u[0]) of u = (.933, -.359): the way the door wall faces on the map
DOOR_LEAF_WORLD = (3.086, 9.076, -2.349)   # where world.js buildDoor() stands its plank leaf (centre of the uCutA box)
DOOR_LEAF_SIZE = (.69, 1.10)        # DOORQ opening: s1 - s0, h1 - h0
REGION_R = 5.5                      # m, triangles looked at round the house
REGION_LIFT = 1.3                   # m above the ground: centre of that sphere
ROOF_MIN_H = 1.2                    # m above the planet.bin ground: shingles used for the roof planes
ROOF_BLUE = (1.15, 1.05)            # shingle texel: b > 1.15 r and b > 1.05 g
WALL_GUESS = {'+x': 1.85, '-x': -1.1, '+z': .85, '-z': -2.2}   # m, wall positions along the house axes from the map point (read off a slice)
WALL_BAND = (.5, 1.7)               # m, height band the wall planes are fitted in
WALL_FIT_TOL = .06                  # m, triangles further from the fitted plane are left out of the next fit
ZONE_C, ZONE_HALF, ZONE_FLOOR = (.4, -.7), 3.2, -1.6           # the cut works inside this box of the house frame
Y_UPPER = .9                        # m (house frame): above it the cabin hangs together with nothing else
ALIGNED_D, ALIGNED_COS = .05, .8    # a triangle "lies on a wall": this close to the plane, normal this parallel
D_TRIM = {'+x': .3, '-x': .3, '+z': .18, '-z': .4}             # m outside a wall plane: more than trim (posts, sills, the bulging back panel)
D_FAR = .6                          # m outside a wall plane: certainly not the cabin
PORCH_X, D_FAR_PORCH = (-1.3, .85), .85                        # in front of the door wall, bench and steps may reach this far
K_GRASS, K_WOOD, D_NEAR = 200., 6., .12                        # colour hints, cost per m2 (see header); wood counts within D_NEAR of a wall and all over the porch
GRASS_HUE, GREEN_HUE, WOOD_HUE, DARK_VAL = (40, 170), (65, 170), 40, .68
GROUND_UPN = .6                     # normal . planet radial above this = lies like ground
CREASE_DEG, CREASE_MIN = 22., .03   # cutting along a concave crease of angle a costs max(CREASE_MIN, exp(-(a / CREASE_DEG)^2)) per metre
PATCH_MAX_TRIS = 6                  # a cut-out this small with no vertex of its own is put back
LAWN_UPN, LAWN_SHEET_M2 = .8, .4    # flat rejected patches at least this big are lawn; a cut edge next to one is the wall's foot
FOOT_LOOP_SHARE = .3                # a loop with this share of its length on flat ground is a foot loop (gets the skirt), else a hole (cap)
SKIRT_DEPTH = .30                   # m below the foot line, toward the planet centre
WALL_SLIDE_COS = .7                 # cut vertices whose faces are this parallel to a wall are extended along that wall
SKIRT_UV_REACH = .6                 # new faces show the texels of the triangle they hang from, mirrored at the edge, up to this share of the way to its far corner
REVERSED_COS = -.3                  # a skirt face looking this much against the face it hangs from is left out
GLASS_SHARE = .2                    # share of lamp texels that sends a triangle to "cabin_window_glass" (the emissive map does the exact shape)
GLASS_MIN_M2 = .008                 # lit clusters smaller than this stay in "cabin"
WINDOW_JOIN = .45                   # m, lit clusters closer than this are one window
EMISSIVE_FACTOR = [1.0, .72, .32]
ROUGHNESS, NORMAL_SCALE = .9, .3    # the old planet material: roughness .9, normalScale .3
SRC_ATLAS = 4096
ISLAND_PAD = 4                      # texels of the old atlas kept round every UV island (even: the normal map is half size)
MASK_GROW = 2                       # texels round an island's triangles that keep their old colour (bilinear neighbours)
BASE_CODEC, UASTC_RDO = 'uastc', 1.0    # base colour: 'uastc' (about 0.8 MB, 43 dB) or 'etc1s' (process_asset.mjs default: 0.24 MB, 33 dB)
TITLE_CAM = (0., 9.713 + 2.2, 15.4) # world.js REST: FIRE.y + 2.2, z 15.4


# ---------------------------------------------------------------- small tools
def log(*a): print(*a, flush=True)

def at(x, z):
    """world.js at(x, z): metres east / south of the fire -> unit direction"""
    d = math.hypot(x, z); a = d / R_DOME
    return np.array([math.sin(a) * x / d, math.cos(a), math.sin(a) * z / d])

def unit(v): v = np.asarray(v, float); return v / np.linalg.norm(v)

class Land:
    """planet.bin: T = ground radius, HU = hull height above it (assets-src/audit/world_planet.md, section 2)"""
    def __init__(self, path):
        b = open(path, 'rb').read(); self.W, self.H = struct.unpack_from('<HH', b, 4)
        self.tmin, self.tstep, self.hstep = struct.unpack_from('<3f', b, 8); n = self.W * self.H
        self.T = np.frombuffer(b, np.uint8, n, 28).reshape(self.H, self.W).astype(float)
        self.HU = np.frombuffer(b, np.uint8, n, 28 + n).reshape(self.H, self.W).astype(float)
    def tap(self, A, d):
        W, H = self.W, self.H
        fu = (np.arctan2(d[..., 2], d[..., 1]) + np.pi) / (2 * np.pi) * W - .5
        fv = np.arccos(np.clip(d[..., 0], -1, 1)) / np.pi * H - .5
        i0 = np.floor(fu).astype(int); j0 = np.floor(fv).astype(int); tu = fu - i0; tv = fv - j0
        i1 = (i0 + 1) % W; i0 = i0 % W; j1 = np.clip(j0 + 1, 0, H - 1); j0 = np.clip(j0, 0, H - 1)
        return (A[j0, i0] * (1 - tu) + A[j0, i1] * tu) * (1 - tv) + (A[j1, i0] * (1 - tu) + A[j1, i1] * tu) * tv
    def ground(self, d): return self.tmin + self.tap(self.T, np.asarray(d, float)) * self.tstep
    def hull(self, d): return self.tap(self.HU, np.asarray(d, float)) * self.hstep

def weld(pos, tri, eps=1e-5):
    used, inv = np.unique(tri.ravel(), return_inverse=True)
    _, wid = np.unique(np.round(pos[used] / eps).astype(np.int64), axis=0, return_inverse=True)
    return wid[inv].reshape(-1, 3), int(wid.max()) + 1

def tri_adjacency(wt, nv):
    """pairs of triangles sharing an edge, and that edge's key a * nv + b (a < b)"""
    e = np.stack([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]], 1).reshape(-1, 2); e = np.sort(e, 1)
    ek = e[:, 0].astype(np.int64) * nv + e[:, 1]; tid = np.repeat(np.arange(len(wt)), 3)
    o = np.argsort(ek, kind='stable'); ek = ek[o]; tid = tid[o]; same = ek[1:] == ek[:-1]
    return tid[:-1][same], tid[1:][same], ek[:-1][same]

def components(n, a, b, mask=None):
    """connected components (label = smallest member); nodes outside mask get -1"""
    lab = np.arange(n)
    if mask is not None: ok = mask[a] & mask[b]; a, b = a[ok], b[ok]
    while True:
        m = np.minimum(lab[a], lab[b]); new = lab.copy()
        np.minimum.at(new, a, m); np.minimum.at(new, b, m); new = new[new]
        if np.array_equal(new, lab): break
        lab = new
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

def lamp_key(rgb8):
    """the window key of world.js planetHook: smoothstep(.5,.85,r) * smoothstep(.3,.55,g) * (1 - smoothstep(.3,.6,b)) on LINEAR albedo"""
    c = rgb8.astype(np.float32) / 255; lin = np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
    def ss(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
    return ss(.5, .85, lin[..., 0]) * ss(.3, .55, lin[..., 1]) * (1 - ss(.3, .6, lin[..., 2]))

def run(cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode: sys.stderr.write(r.stdout[-3000:] + r.stderr[-3000:]); raise SystemExit('failed: ' + ' '.join(map(str, cmd)))
    return r.stdout

def quat_of(M):
    """rotation matrix (columns = the asset's axes in world) -> quaternion [x, y, z, w] as three.js stores it"""
    m00, m01, m02, m10, m11, m12, m20, m21, m22 = M.ravel(); tr = m00 + m11 + m22
    if tr > 0: s = .5 / math.sqrt(tr + 1); q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, .25 / s]
    elif m00 > m11 and m00 > m22: s = 2 * math.sqrt(1 + m00 - m11 - m22); q = [.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    elif m11 > m22: s = 2 * math.sqrt(1 + m11 - m00 - m22); q = [(m01 + m10) / s, .25 * s, (m12 + m21) / s, (m02 - m20) / s]
    else: s = 2 * math.sqrt(1 + m22 - m00 - m11); q = [(m02 + m20) / s, (m12 + m21) / s, .25 * s, (m10 - m01) / s]
    return q


def plant_spin(M):
    """the yaw world.js plant(obj, dir, spin, sink) needs for the same orientation: quaternion = (UP -> dir) * rotY(spin)"""
    d = M[:, 1]; ax = np.cross([0, 1, 0], d); s_, c_ = np.linalg.norm(ax), d[1]; ax = ax / s_; K = np.array([[0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0]])
    Rb = np.eye(3) + s_ * K + (1 - c_) * K @ K; Ry = Rb.T @ M          # a rotation about Y
    return math.atan2(Ry[0, 2], Ry[0, 0])


# ---------------------------------------------------------------- 1-3: region, frames, the cut
def select_cabin(pos, uv, idx, base, land):
    up0 = at(*HOUSE_MAP); g0 = float(land.ground(up0)); c0 = up0 * g0
    cen_all = pos[idx].mean(1)
    ids = np.nonzero(np.linalg.norm(cen_all - up0 * (g0 + REGION_LIFT), axis=1) < REGION_R)[0]; tri = idx[ids]; T = len(tri)
    log(f'1 region    {T} triangles within {REGION_R} m of at{HOUSE_MAP}; planet.bin ground there {g0:.3f} m, hull {float(land.hull(up0)):.2f} m')
    A, B, C = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    fn = np.cross(B - A, C - A); area = .5 * np.linalg.norm(fn, axis=1); fn /= (2 * area[:, None] + 1e-20); cen = (A + B + C) / 3
    rad = cen / np.linalg.norm(cen, axis=1)[:, None]; upn = (fn * rad).sum(1)
    uvt = uv[tri]; uc = uvt.mean(1)
    col = np.stack([texel(base, uc)] + [texel(base, (uc + uvt[:, k]) / 2) for k in range(3)], 1).astype(float).mean(1) / 255
    hue, sat, val = hsv_of(col)
    # first guess of the axes from the map (door wall normal), then the roof
    e = 1e-3; v = at(HOUSE_MAP[0] + DOOR_NORMAL_MAP[0] * e, HOUSE_MAP[1] + DOOR_NORMAL_MAP[1] * e) - at(HOUSE_MAP[0] - DOOR_NORMAL_MAP[0] * e, HOUSE_MAP[1] - DOOR_NORMAL_MAP[1] * e)
    ez0 = unit(v - up0 * (v @ up0)); ex0 = np.cross(up0, ez0)
    L0 = (cen - c0) @ np.stack([ex0, up0, ez0]).T
    hT = np.linalg.norm(cen, axis=1) - land.ground(rad)
    blue = (col[:, 2] > col[:, 0] * ROOF_BLUE[0]) & (col[:, 2] > col[:, 1] * ROOF_BLUE[1]) & (hT > ROOF_MIN_H) & (np.abs(L0[:, 0]) < 3) & (np.abs(L0[:, 2]) < 3)
    rn = []
    for s in (1, -1):
        m = blue & ((fn @ ex0) * s > .2); rn.append(unit((fn[m] * area[m, None]).sum(0)))
    hy = unit(rn[0] + rn[1]); hz = unit(np.cross(rn[1], rn[0])); hz = hz if hz @ ez0 > 0 else -hz; hx = unit(np.cross(hy, hz))
    HF = np.stack([hx, hy, hz])
    log(f'2 frames    roof: {int(blue.sum())} shingle triangles, pitch {math.degrees(math.acos(rn[0] @ hy)):.1f} deg; the house leans {math.degrees(math.acos(hy @ up0)):.1f} deg from the planet normal at the map point')
    H = (cen - c0) @ HF.T; VH = (pos[tri] - c0) @ HF.T; Nh = fn @ HF.T
    walls = []
    for name, ax, s in (('+x', 0, 1), ('-x', 0, -1), ('+z', 2, 1), ('-z', 2, -1)):
        oth = 2 - ax; lo, hi = (-2.1, .75) if ax == 0 else (-.95, 1.75)
        m = (Nh[:, ax] * s > .85) & (H[:, 1] > WALL_BAND[0]) & (H[:, 1] < WALL_BAND[1]) & (np.abs(H[:, ax] - WALL_GUESS[name]) < .3) & (H[:, oth] > lo) & (H[:, oth] < hi)
        for it in range(4):
            w = area[m]; mu = (cen[m] * w[:, None]).sum(0) / w.sum(); cov = ((cen[m] - mu).T * w) @ (cen[m] - mu)
            n = np.linalg.eigh(cov)[1][:, 0]; n = n if n @ HF[ax] * s > 0 else -n
            m2 = m & (np.abs((cen - mu) @ n) < (2 * WALL_FIT_TOL if it == 0 else WALL_FIT_TOL))
            if m2.sum() == m.sum(): break
            m = m2
        rms = math.sqrt((((cen[m] - mu) @ n) ** 2 * area[m]).sum() / area[m].sum()); walls.append(np.r_[n, mu @ n])
        log(f'            wall {name}: {int(m.sum())} triangles, {area[m].sum():.2f} m2, rms {rms * 100:.1f} cm')
    Wp = np.array(walls); wn, wo = Wp[:, :3], Wp[:, 3]
    D = cen @ wn.T - wo; dw = D.max(1); kw = D.argmax(1); DVmax = (pos[tri] @ wn.T - wo).max(2).max(1)
    wt, nv = weld(pos, tri); ea, eb, ek = tri_adjacency(wt, nv)
    # ---- hard labels
    zone = (np.abs(H[:, 0] - ZONE_C[0]) < ZONE_HALF) & (np.abs(H[:, 2] - ZONE_C[1]) < ZONE_HALF) & (H[:, 1] > ZONE_FLOOR)
    upper = zone & (VH[:, :, 1].min(1) > Y_UPPER); lower = zone & ~upper
    lab = components(T, ea, eb, upper)
    seed = np.argmax(np.where(upper & (np.abs(H[:, 0] - .3) < .5) & (np.abs(H[:, 2] + .7) < .5), H[:, 1], -9))
    house_up = lab == lab[seed]
    porch = (kw == 2) & (H[:, 0] > PORCH_X[0]) & (H[:, 0] < PORCH_X[1])
    dtrim = np.array([D_TRIM[k] for k in ('+x', '-x', '+z', '-z')])
    Q = lower & ~porch & (DVmax > dtrim[kw]); ql = components(T, ea, eb, Q)
    junk = Q & np.isin(ql, np.unique(ql[Q & (DVmax > D_FAR)]))
    aligned = (np.abs(dw) < ALIGNED_D) & ((fn * wn[kw]).sum(1) > ALIGNED_COS)
    src = house_up | (lower & aligned) | (Q & ~junk)
    snk = (~zone | (upper & ~house_up) | junk | (lower & porch & (DVmax > D_FAR_PORCH))) & ~src
    # ---- colour hints
    groundlike = (upn > GROUND_UPN) & (hue >= GRASS_HUE[0]) & (hue < GRASS_HUE[1]) & (val < DARK_VAL) & (dw > .03) & ~upper
    green = (hue > GREEN_HUE[0]) & (hue < GREEN_HUE[1]) & (sat > .25) & (val < DARK_VAL) & (dw > .1)
    wood = ((hue < WOOD_HUE) | (hue > 350)) & (val > .12) & lower & (porch | (dw < D_NEAR))          # trims near a wall; bench and steps in front of the door
    cost_house = np.where(groundlike | green, area * K_GRASS, 0.); cost_not = np.where(wood, area * K_WOOD, 0.)
    # ---- crease weights
    wpos = np.zeros((nv, 3)); wpos[wt.ravel()] = pos[tri].reshape(-1, 3)
    elen = np.linalg.norm(wpos[ek // nv] - wpos[ek % nv], axis=1)
    ang = np.degrees(np.arccos(np.clip((fn[ea] * fn[eb]).sum(1), -1, 1))); concave = ((cen[eb] - cen[ea]) * fn[ea]).sum(1) > 1e-6
    wgt = elen * np.where(concave, np.maximum(CREASE_MIN, np.exp(-(ang / CREASE_DEG) ** 2)), 1.)
    SC, BIG = 1e6, int(1e9); s_, t_ = T, T + 1; inz = zone[ea] & zone[eb]; zi = np.nonzero(zone)[0]
    cap = np.maximum(1, wgt[inz] * SC).astype(np.int64)
    edge_out = np.zeros(T, bool); m = zone[ea] ^ zone[eb]; edge_out[ea[m]] = True; edge_out[eb[m]] = True
    cs = np.where(src[zi], BIG, (cost_not[zi] * SC).astype(np.int64))
    ct = np.where((snk[zi] | edge_out[zi]) & ~src[zi], BIG, (cost_house[zi] * SC).astype(np.int64))
    rows = np.concatenate([ea[inz], eb[inz], np.full(len(zi), s_), zi]); cols = np.concatenate([eb[inz], ea[inz], zi, np.full(len(zi), t_)])
    G = coo_matrix((np.concatenate([cap, cap, cs, ct]), (rows, cols)), shape=(T + 2, T + 2)).tocsr().astype(np.int32)
    res = maximum_flow(G, s_, t_); resid = (G - res.flow).tocsr(); resid.data = np.maximum(resid.data, 0); resid.eliminate_zeros()
    house = np.zeros(T + 2, bool); house[breadth_first_order(resid, s_, return_predecessors=False)] = True; house = house[:T]
    n_cut = int(house.sum())
    lab = components(T, ea, eb, house); u, c = np.unique(lab[lab >= 0], return_counts=True); house = lab == u[np.argmax(c)]
    # cut-outs with no vertex of their own go back in
    rl = components(T, ea, eb, ~house & zone); kept_v = np.zeros(nv, bool); kept_v[wt[house].ravel()] = True; back = 0
    ru, rc = np.unique(rl[rl >= 0], return_counts=True)
    for k in ru[rc <= PATCH_MAX_TRIS]:
        m = rl == k
        if kept_v[wt[m]].all() and not edge_out[m].any(): house[m] = True; back += int(m.sum())
    log(f'3 cut       sure house {int(src.sum())}, sure not {int((snk & zone).sum())}, decided by the cut {int((zone & ~src & ~snk).sum())}; cut cost {res.flow_value / SC:.2f}; '
        f'{n_cut} kept, {n_cut - int(house.sum()) + back} in loose pieces dropped, {back} put back -> {int(house.sum())} triangles, {area[house].sum():.1f} m2')
    return dict(tri=tri, ids=ids, house=house, wt=wt, nv=nv, ea=ea, eb=eb, ek=ek, wpos=wpos, fn=fn, area=area, cen=cen, upn=upn, hue=hue, sat=sat, val=val,
                wn=wn, wo=wo, kw=kw, dw=dw, HF=HF, c0=c0, porch=porch)


# ---------------------------------------------------------------- 4-5: loops, frame, caps and skirt
def boundary_loops(S):
    """directed boundary edges of the kept triangles (a -> b as the kept triangle runs), chained into loops"""
    wt, nv, house = S['wt'], S['nv'], S['house']
    E = np.stack([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]], 1)
    key = np.minimum(E[..., 0], E[..., 1]).astype(np.int64) * nv + np.maximum(E[..., 0], E[..., 1])
    uq, cnt = np.unique(key[house].ravel(), return_counts=True)
    isb = np.isin(key, uq[cnt == 1]) & house[:, None]; bt, bk = np.nonzero(isb)
    # the rejected triangle across each boundary edge
    across = {}
    for a, b, k in zip(S['ea'], S['eb'], S['ek']):
        if house[a] != house[b]: across[int(k)] = int(b if house[a] else a)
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
            b, tt, kk = cand[0]; used.add((cur, b)); loop.append(dict(a=cur, b=b, t=tt, k=kk, across=across.get(int(key[tt, kk]))))
            cur = b
            if cur == a0: break
        loops.append(loop)
    return loops

def finish_edges(S, pos, nrm, uv, land):
    tri, house, wt, wpos, fn, area = S['tri'], S['house'], S['wt'], S['wpos'], S['fn'], S['area']
    wn, wo = S['wn'], S['wo']; T = len(tri)
    loops = boundary_loops(S)
    # lawn sheets: flat rejected patches
    hue = S['hue']; flat = ~house & (S['upn'] > LAWN_UPN) & (hue >= 35) & (hue < 170)
    fl = components(T, S['ea'], S['eb'], flat); uu, inv = np.unique(fl[flat], return_inverse=True); asum = np.zeros(len(uu)); np.add.at(asum, inv, area[flat])
    sheet = np.zeros(T, bool); sheet[np.nonzero(flat)[0]] = asum[inv] > LAWN_SHEET_M2
    # per loop: foot loop or hole
    info = []
    for lp in loops:
        P = wpos[[e['a'] for e in lp]]; Q = wpos[[e['b'] for e in lp]]; ln = np.linalg.norm(Q - P, axis=1)
        g = np.array([e['across'] is not None and S['upn'][e['across']] > LAWN_UPN for e in lp])
        info.append(dict(len=float(ln.sum()), ground=float(ln[g].sum() / max(ln.sum(), 1e-9)), n=len(lp)))
    longest = int(np.argmax([i['len'] for i in info]))
    for i, d in enumerate(info): d['foot'] = i == longest or d['ground'] >= FOOT_LOOP_SHARE
    # ---- foot line: ground radius for every vertex of a foot loop
    rg = {}          # welded vertex -> ground radius
    foot_pts = []
    for lp, d in zip(loops, info):
        if not d['foot']: continue
        n = len(lp); va = [e['a'] for e in lp]; P = wpos[va]; r = np.linalg.norm(P, axis=1)
        isfoot = np.zeros(n, bool)
        for i, e in enumerate(lp):
            if e['across'] is not None and sheet[e['across']]: isfoot[i] = True; isfoot[(i + 1) % n] = True
        if not isfoot.any(): isfoot[:] = True
        s = np.r_[0, np.cumsum(np.linalg.norm(np.roll(P, -1, 0) - P, axis=1))]; total = s[-1]; s = s[:-1]
        fi = np.nonzero(isfoot)[0]; xs = np.r_[s[fi] - total, s[fi], s[fi] + total]; ys = np.r_[r[fi], r[fi], r[fi]]
        g = np.minimum(np.interp(s, xs, ys), r)
        for v, gv in zip(va, g): rg[v] = min(gv, rg.get(v, 1e9))
        if d is info[longest]: foot_pts = P / r[:, None] * g[:, None]
    # ---- asset frame: ground plane through the foot line, middle of the four wall planes on it
    foot_pts = np.asarray(foot_pts); mu = foot_pts.mean(0); gn = np.linalg.eigh(np.cov((foot_pts - mu).T))[1][:, 0]; gn = gn if gn @ mu > 0 else -gn
    corners = np.array([np.linalg.solve(np.stack([wn[i], wn[j], gn]), np.array([wo[i], wo[j], gn @ mu])) for i, j in ((0, 2), (2, 1), (1, 3), (3, 0))])
    origin = corners.mean(0); up = unit(origin)                          # on the foot plane: y = 0 of the asset is where its walls stand, on average
    ez = unit(wn[2] - up * (wn[2] @ up)); ex = np.cross(up, ez); M = np.stack([ex, up, ez], 1)        # columns: asset axes in world
    Lc = (corners - origin) @ M
    # for the record: the ground RADIUS a round planet would have there (a plane r = a x + b z + c through the foot line's radii, read at the middle)
    fr = np.linalg.norm(foot_pts, axis=1); seg = np.linalg.norm(np.roll(foot_pts, -1, 0) - foot_pts, axis=1); wgt = np.sqrt((seg + np.roll(seg, 1)) / 2)
    co = np.linalg.lstsq(np.c_[foot_pts @ ex, foot_pts @ ez, np.ones(len(fr))] * wgt[:, None], fr * wgt, rcond=None)[0]
    log(f'4 frame     origin {np.round(origin, 3).tolist()} on the plane through the wall foot (radius {np.linalg.norm(origin):.3f}; that plane tilts {math.degrees(math.acos(min(1, gn @ up))):.1f} deg from the planet normal; the foot line\'s radii give {co[2]:.3f} there, planet.bin {float(land.ground(up)):.3f}); '
        f'house axis leans {math.degrees(math.acos(S["HF"][1] @ up)):.1f} deg')
    # ---- normals on the cut: from the kept faces only
    ht = np.nonzero(house)[0]; vn = np.zeros((S['nv'], 3)); np.add.at(vn, wt[ht].ravel(), np.repeat(fn[ht] * area[ht, None], 3, 0))
    vn /= np.linalg.norm(vn, axis=1)[:, None] + 1e-20
    bverts = np.zeros(S['nv'], bool)
    for lp in loops:
        for e in lp: bverts[e['a']] = True
    P3 = pos[tri[ht]].copy(); N3 = nrm[tri[ht]].copy(); U3 = uv[tri[ht]].copy(); onb = bverts[wt[ht]]
    N3[onb] = vn[wt[ht]][onb]
    src_tri = [np.arange(len(ht))]; kind = [np.zeros(len(ht), np.int8)]          # 0 original, 1 cap, 2 skirt, 3 underside
    newP, newN, newU, newS, newK = [], [], [], [], []
    local_of = {int(t): i for i, t in enumerate(ht)}
    # which wall a cut vertex runs down along (-1: straight down)
    wall_of = {}
    for lp in loops:
        for e in lp:
            for v in (e['a'], e['b']):
                p = wpos[v]; k = int(np.argmax(p @ wn.T - wo))
                if abs(fn[e['t']] @ wn[k]) > WALL_SLIDE_COS and not (S['porch'][e['t']] and (p @ wn[k] - wo[k]) > D_NEAR): wall_of[v] = k
                else: wall_of.setdefault(v, -1)
    def bottom(v):
        p = wpos[v]; r = np.linalg.norm(p); g = rg.get(v, r); k = wall_of.get(v, -1)
        if k >= 0 and r > g + .005:
            rad = p / r; s = unit(-rad + (rad @ wn[k]) * wn[k])
            for it in range(3): p = p + s * max(0., (np.linalg.norm(p) - g) / max(.2, -(s @ unit(p))))
        d = unit(p); return d * (min(g, np.linalg.norm(p), float(land.ground(d))) - SKIRT_DEPTH)
    def edge_uv(t, k):
        """UVs for a face hung from edge k of kept triangle t: the edge's own UVs on top, below them the triangle's own texels mirrored at the edge"""
        ua, ub, uc = uv[tri[t, k]], uv[tri[t, (k + 1) % 3]], uv[tri[t, (k + 2) % 3]]
        return ua, ub, ua + SKIRT_UV_REACH * (uc - ua), ub + SKIRT_UV_REACH * (uc - ub), (ua + ub) / 2 + SKIRT_UV_REACH * (uc - (ua + ub) / 2)
    n_cap = n_skirt = n_floor = n_rev = 0; cap_len = []; raised = 0.
    for lp, d in zip(loops, info):
        if d['foot']:
            bot = {v: bottom(v) for v in {e['a'] for e in lp} | {e['b'] for e in lp}}
            quads = []
            for e in lp:
                a, b, t, k = e['a'], e['b'], e['t'], e['k']; ua, ub, ua2, ub2, um = edge_uv(t, k)
                pa, pb, qa, qb = wpos[a], wpos[b], bot[a], bot[b]
                for tp, tu in (((pb, pa, qa), (ub, ua, ua2)), ((pb, qa, qb), (ub, ua2, ub2))):
                    nf = np.cross(tp[1] - tp[0], tp[2] - tp[0]); ar = np.linalg.norm(nf) / 2
                    if ar < 1e-7: continue
                    if (nf / (2 * ar)) @ fn[t] < REVERSED_COS: n_rev += 1; continue      # hangs from the upper side of a kept face: it would lie on that face, back to front
                    quads.append((tp, tu, nf / (2 * ar), ar, (b, a, ('q', a)) if tp[1] is pa else (b, ('q', a), ('q', b)), local_of[t]))
                raised = max(raised, np.linalg.norm(pa) - rg.get(a, np.linalg.norm(pa)))
            acc = {}
            for tp, tu, nf, ar, keys, st in quads:
                for kk in keys:
                    base_k = kk[1] if isinstance(kk, tuple) else kk
                    acc[base_k] = acc.get(base_k, 0) + nf * ar          # top and bottom of a column share one smooth normal
            for tp, tu, nf, ar, keys, st in quads:
                newP.append(np.array(tp)); newU.append(np.array(tu)); newS.append(st); newK.append(2)
                newN.append(np.array([unit(acc[kk[1] if isinstance(kk, tuple) else kk]) for kk in keys])); n_skirt += 1
            # the underside: a fan over the lower rim, so nobody looks into the shell from below
            c = np.mean([bot[e['a']] for e in lp], 0); cn = -unit(c)
            for e in lp:
                a, b, t, k = e['a'], e['b'], e['t'], e['k']; ua, ub, ua2, ub2, um = edge_uv(t, k)
                tp = (bot[b], bot[a], c); nf = np.cross(tp[1] - tp[0], tp[2] - tp[0])
                if np.linalg.norm(nf) < 2e-7 or nf @ cn < 0: continue
                newP.append(np.array(tp)); newU.append(np.array([ub2, ua2, um])); newN.append(np.array([cn, cn, cn])); newS.append(local_of[t]); newK.append(3); n_floor += 1
        else:
            va = [e['a'] for e in lp]; c = wpos[va].mean(0); cn = np.zeros(3); tris_ = []
            for e in lp:
                a, b, t, k = e['a'], e['b'], e['t'], e['k']; ua, ub, ua2, ub2, um = edge_uv(t, k)
                nf = np.cross(wpos[a] - wpos[b], c - wpos[b]); cn += nf; tris_.append((a, b, ua, ub, um, local_of[t]))
            cn = unit(cn)
            for a, b, ua, ub, um, st in tris_:
                newP.append(np.array([wpos[b], wpos[a], c])); newU.append(np.array([ub, ua, um])); newN.append(np.array([vn[b], vn[a], cn])); newS.append(st); newK.append(1); n_cap += 1
            cap_len.append(d['len'])
    if newP:
        P3 = np.concatenate([P3, np.array(newP)]); N3 = np.concatenate([N3, np.array(newN)]); U3 = np.concatenate([U3, np.array(newU)])
        src_tri.append(np.array(newS)); kind.append(np.array(newK, np.int8))
    src_tri = np.concatenate(src_tri); kind = np.concatenate(kind)
    nfoot = sum(d['foot'] for d in info)
    log(f'5 edges     {len(loops)} loops: {nfoot} foot loops ({sum(d["len"] for d in info if d["foot"]):.1f} m) -> {n_skirt} skirt triangles (the wall is extended by up to {raised:.2f} m above the foot line where a neighbour had covered it, '
        f'then {SKIRT_DEPTH} m down; {n_rev} back-to-front ones left out), {n_floor} underside triangles; {len(loops) - nfoot} holes capped ({n_cap} triangles, longest rim {max(cap_len, default=0):.2f} m)')
    return dict(P3=P3, N3=N3, U3=U3, src_tri=src_tri, kind=kind, ht=ht, origin=origin, M=M, corners=Lc, foot_y=((foot_pts - origin) @ M)[:, 1],
                n_skirt=n_skirt, n_cap=n_cap, n_floor=n_floor, raised=raised, loops=info, foot_pts=(foot_pts - origin) @ M, foot_radius=float(co[2]))


# ---------------------------------------------------------------- 6: window glass
def find_glass(F, S, pos, uv, base):
    tri = S['tri'][F['ht']]; n0 = len(tri); rng = np.random.default_rng(3); N = 64
    r1 = np.sqrt(rng.random((1, N))); r2 = rng.random((1, N)); w = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], -1)
    U = (w[..., None] * uv[tri][:, None, :, :]).sum(2); lam = lamp_key(texel(base, U.reshape(-1, 2))).reshape(n0, N)
    share = (lam > .5).mean(1); area = S['area'][F['ht']]; lit = share * area
    wt = S['wt'][F['ht']]; a, b, _ = tri_adjacency(wt, S['nv'])
    glass = share >= GLASS_SHARE; lab = components(n0, a, b, glass)
    cen = (pos[tri].mean(1) - F['origin']) @ F['M']; fnl = S['fn'][F['ht']] @ F['M']
    clusters = []
    for k in np.unique(lab[lab >= 0]):
        m = lab == k; la = lit[m].sum()
        if la < GLASS_MIN_M2: glass[m] = False; continue
        clusters.append(dict(m=m, lit=la, c=(cen[m] * lit[m, None]).sum(0) / la))
    # clusters close together are one window
    grp = list(range(len(clusters)))
    def find(i):
        while grp[i] != i: i = grp[i]
        return i
    for i in range(len(clusters)):
        for j in range(i):
            if np.linalg.norm(clusters[i]['c'] - clusters[j]['c']) < WINDOW_JOIN: grp[find(i)] = find(j)
    windows = []
    for gid in sorted({find(i) for i in range(len(clusters))}):
        m = np.zeros(n0, bool); panes = 0
        for i, c in enumerate(clusters):
            if find(i) == gid: m |= c['m']; panes += 1
        la = lit[m].sum(); c = (cen[m] * lit[m, None]).sum(0) / la; n = unit((fnl[m] * area[m, None]).sum(0))
        V = ((w[..., None] * pos[tri[m]][:, None, :, :]).sum(2)[lam[m] > .5] - F['origin']) @ F['M']          # the lit sample points
        side = unit(np.cross([0, 1, 0], n)); upw = np.cross(n, side); lo, hi = np.percentile(V @ side, [1, 99]); lo2, hi2 = np.percentile(V @ upw, [1, 99])
        c = c + side * ((lo + hi) / 2 - c @ side) + upw * ((lo2 + hi2) / 2 - c @ upw)                           # middle of the lit rectangle, on the glass
        windows.append(dict(local=c, normal=n, size=[hi - lo, hi2 - lo2], lit=la, panes=panes, tris=int(m.sum())))
    # names: as seen from outside, facing the door (left = -x, right = +x)
    names = {}
    for wdw in windows:
        c, n = wdw['local'], wdw['normal']
        if n[2] > .6: nm = 'gable_round' if c[1] > 1.4 else ('front_left' if c[0] < F['corners'][:, 0].mean() - .2 else 'front_right')
        elif n[0] > .6: nm = 'side_right'
        elif n[0] < -.6: nm = 'side_left'
        else: nm = 'back'
        names[nm] = names.get(nm, 0) + 1; wdw['name'] = nm if names[nm] == 1 else f'{nm}_{names[nm]}'
    full = np.zeros(len(F['kind']), bool); full[:n0] = glass
    log(f'6 glass     {int(glass.sum())} triangles with >= {GLASS_SHARE:.0%} lamp texels carry {lit[glass].sum() / lit.sum():.0%} of the {lit.sum():.2f} m2 of lit texels; '
        + ', '.join(f"{w['name']} ({w['panes']} lit patches, {w['size'][0]:.2f} x {w['size'][1]:.2f} m)" for w in windows))
    return full, windows


# ---------------------------------------------------------------- 7: textures
def repack(F, S, glass, base, normal):
    tri = S['tri'][F['ht']]; n0 = len(tri)
    used, inv = np.unique(tri.ravel(), return_inverse=True); t3 = inv.reshape(-1, 3); lv = np.arange(len(used))
    while True:                                                           # UV islands: triangles sharing a glTF vertex (vertices are split at seams)
        m = lv[t3].min(1); new = lv.copy(); np.minimum.at(new, t3.ravel(), np.repeat(m, 3)); new = new[new]
        if np.array_equal(new, lv): break
        lv = new
    isl0 = lv[t3[:, 0]]; uq, isl0 = np.unique(isl0, return_inverse=True); isl = isl0[F['src_tri']]
    px = F['U3'] * SRC_ATLAS; rects = []
    for k in range(len(uq)):
        q = px[isl == k].reshape(-1, 2)
        x0 = max(0, (int(math.floor(q[:, 0].min())) - ISLAND_PAD) // 2 * 2); y0 = max(0, (int(math.floor(q[:, 1].min())) - ISLAND_PAD) // 2 * 2)
        x1 = min(SRC_ATLAS, (int(math.ceil(q[:, 0].max())) + ISLAND_PAD + 2) // 2 * 2); y1 = min(SRC_ATLAS, (int(math.ceil(q[:, 1].max())) + ISLAND_PAD + 2) // 2 * 2)
        rects.append([x0, y0, x1 - x0, y1 - y0])
    rects = np.array(rects); order = np.argsort(-rects[:, 3], kind='stable')
    for A in (256, 512, 1024, 2048, 4096):                               # shelves, tallest first
        x = y = sh = 0; dst = np.zeros((len(rects), 2), int); ok = True
        for k in order:
            w, h = rects[k, 2], rects[k, 3]
            if x + w > A: x, y, sh = 0, y + sh, 0
            if y + h > A or w > A: ok = False; break
            dst[k] = (x, y); x += w; sh = max(sh, h)
        if ok: break
    out = np.zeros((A, A, 3), np.uint8); outn = np.zeros((A // 2, A // 2, 3), np.uint8); filled = np.zeros((A, A), bool); own = 0
    for k in range(len(rects)):
        x0, y0, w, h = rects[k]; X, Y = dst[k]
        im = Image.new('L', (int(w), int(h)), 0); dr = ImageDraw.Draw(im)
        for q in px[isl == k]: dr.polygon([(float(a - x0), float(b - y0)) for a, b in q], fill=255, outline=255)
        mask = np.asarray(im) > 0
        if not mask.any(): mask[:] = True
        mask = ndi.binary_dilation(mask, np.ones((3, 3), bool), iterations=MASK_GROW); own += int(mask.sum())
        src = base[y0:y0 + h, x0:x0 + w]; ind = ndi.distance_transform_edt(~mask, return_distances=False, return_indices=True)
        out[Y:Y + h, X:X + w] = src[tuple(ind)]; filled[Y:Y + h, X:X + w] = True
        m2 = mask.reshape(h // 2, 2, w // 2, 2).any((1, 3)); srcn = normal[y0 // 2:(y0 + h) // 2, x0 // 2:(x0 + w) // 2]
        ind = ndi.distance_transform_edt(~m2, return_distances=False, return_indices=True); outn[Y // 2:(Y + h) // 2, X // 2:(X + w) // 2] = srcn[tuple(ind)]
    ind = ndi.distance_transform_edt(~filled, return_distances=False, return_indices=True); out = out[tuple(ind)]      # gutters: nearest island colour (for the mips)
    f2 = filled.reshape(A // 2, 2, A // 2, 2).any((1, 3)); ind = ndi.distance_transform_edt(~f2, return_distances=False, return_indices=True); outn = outn[tuple(ind)]
    off = (dst - rects[:, :2])[isl]; U = (px + off[:, None, :]) / A
    # emissive: the pane texels' own colours under the glass triangles, black elsewhere
    im = Image.new('L', (A, A), 0); dr = ImageDraw.Draw(im)
    for q in (U[glass] * A): dr.polygon([(float(a), float(b)) for a, b in q], fill=255, outline=255)
    gm = ndi.binary_dilation(np.asarray(im) > 0, np.ones((3, 3), bool)); key = lamp_key(out) * gm
    emis = np.round(out * key[..., None]).astype(np.uint8)
    log(f'7 textures  {len(rects)} UV islands, {own} texels of their own ({math.sqrt(own):.0f}^2), copied 1:1 into a {A}^2 atlas ({filled.mean():.0%} used); normal map {A // 2}^2; '
        f'emissive {A}^2 with {int((key > .5).sum())} lit texels')
    return U, out, outn, emis


# ---------------------------------------------------------------- GLB out
def write_glb(path, prims, images, materials):
    """prims: [(material index, P, N, U, idx)], images: [(name, png bytes)], materials: glTF material dicts (texture index = image index)"""
    chunks, views, accs = [], [], []
    def view(b, target=None):
        off = sum(len(c) for c in chunks); chunks.append(b + b'\0' * (-len(b) % 4))
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(b)}
        if target: v['target'] = target
        views.append(v); return len(views) - 1
    def acc(a, typ, ctype, target, minmax=False):
        d = {'bufferView': view(a.tobytes(), target), 'componentType': ctype, 'count': len(a), 'type': typ}
        if minmax: d['min'] = a.min(0).tolist(); d['max'] = a.max(0).tolist()
        accs.append(d); return len(accs) - 1
    gp = []
    for mi, P, N, U, I in prims:
        gp.append({'attributes': {'POSITION': acc(P.astype('<f4'), 'VEC3', 5126, 34962, True), 'NORMAL': acc(N.astype('<f4'), 'VEC3', 5126, 34962), 'TEXCOORD_0': acc(U.astype('<f4'), 'VEC2', 5126, 34962)},
                   'indices': acc(I.astype('<u4').ravel(), 'SCALAR', 5125, 34963), 'material': mi, 'mode': 4})
    g = {'asset': {'version': '2.0', 'generator': 'scripts/extract_cabin.py'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'name': 'cabin', 'mesh': 0}],
         'meshes': [{'name': 'cabin', 'primitives': gp}], 'materials': materials, 'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
         'images': [{'name': n, 'mimeType': 'image/ktx2' if b[:6] == b'\xabKTX 2' else 'image/png', 'bufferView': view(b)} for n, b in images],
         'textures': [{'name': n, 'sampler': 0, 'extensions': {'KHR_texture_basisu': {'source': i}}} if b[:6] == b'\xabKTX 2' else {'name': n, 'sampler': 0, 'source': i} for i, (n, b) in enumerate(images)],
         'accessors': accs, 'bufferViews': views}
    if any(b[:6] == b'\xabKTX 2' for n, b in images): g['extensionsUsed'] = g['extensionsRequired'] = ['KHR_texture_basisu']
    binb = b''.join(chunks); g['buffers'] = [{'byteLength': len(binb)}]
    js = json.dumps(g, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(js) + len(binb))); f.write(struct.pack('<I4s', len(js), b'JSON') + js); f.write(struct.pack('<I4s', len(binb), b'BIN\0') + binb)

def png_bytes(a):
    import io
    b = io.BytesIO(); Image.fromarray(a).save(b, 'PNG', optimize=True); return b.getvalue()

def uastc_bytes(a, work, name):
    """sRGB colour as UASTC KTX2 with mipmaps (process_asset.mjs would make it ETC1S: a third of the bytes, but 33 dB instead of 43 dB on this atlas)"""
    png, dst = os.path.join(work, name + '.png'), os.path.join(work, name + '.ktx2'); Image.fromarray(a).save(png)
    run([KTX, 'create', '--format', 'R8G8B8_SRGB', '--assign-tf', 'srgb', '--assign-primaries', 'bt709', '--generate-mipmap', '--encode', 'uastc', '--uastc-quality', '3',
         '--uastc-rdo', '--uastc-rdo-l', str(UASTC_RDO), '--uastc-rdo-d', '32768', '--zstd', '20', png, dst], env=dict(os.environ, LD_LIBRARY_PATH=os.path.join(ROOT, 'tools/ktx/lib')))
    return open(dst, 'rb').read()

def index_soup(P, N, U):
    """triangle soup (n,3,*) -> unique vertices + indices"""
    rows = np.concatenate([P.reshape(-1, 3), N.reshape(-1, 3), U.reshape(-1, 2)], 1).astype('<f4')
    _, first, inv = np.unique(rows.view([('', rows.dtype)] * 8).ravel(), return_index=True, return_inverse=True)
    return rows[first, :3], rows[first, 3:6], rows[first, 6:], inv.reshape(-1, 3)


# ---------------------------------------------------------------- check picture
def splat_persp(P, C, eye, target, fov_deg, size, bg=(26, 22, 44)):
    """perspective point splat, nearest point wins"""
    f = unit(np.asarray(target, float) - eye); r = unit(np.cross(f, [0, 1, 0])); u = np.cross(r, f)
    Q = P - eye; z = Q @ f; k = (size[0] / 2) / math.tan(math.radians(fov_deg) / 2)
    x = (Q @ r) / z * k + size[0] / 2; y = -(Q @ u) / z * k + size[1] / 2
    ok = (z > .1) & (x >= 0) & (x < size[0]) & (y >= 0) & (y < size[1]); x, y, z, C = x[ok].astype(int), y[ok].astype(int), z[ok], C[ok]
    key = y * size[0] + x; o = np.lexsort((z, key)); key = key[o]; first = np.r_[True, key[1:] != key[:-1]]
    img = np.zeros((size[1] * size[0], 3), np.uint8); img[:] = bg; img[key[first]] = C[o][first]
    return img.reshape(size[1], size[0], 3)

def sample_soup(P3, U3, img, density, rng):
    a, b, c = P3[:, 0], P3[:, 1], P3[:, 2]; fnn = np.cross(b - a, c - a); area = np.linalg.norm(fnn, axis=1) / 2; fnn /= (2 * area[:, None] + 1e-20)
    n = np.maximum(1, np.ceil(area * density)).astype(int); t = np.repeat(np.arange(len(P3)), n)
    r1 = np.sqrt(rng.random(len(t))); r2 = rng.random(len(t)); w = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], 1)
    P = (P3[t] * w[:, :, None]).sum(1); U = (U3[t] * w[:, :, None]).sum(1)
    col = texel(img, U).astype(np.float32); light = unit([.35, .8, .5]); sh = .62 + .38 * np.clip(fnn[t] @ light, 0, 1)
    return P, np.clip(col * sh[:, None], 0, 255).astype(np.uint8), fnn[t]

def check_picture(work, pos, uv, idx, base, place, final_glb, out_png):
    """left: the old fused mesh round the cabin; right: the FINAL cabin.glb (decoded again) put back with the placement JSON"""
    d = os.path.join(work, 'final'); meta = json.loads(run(['node', HELPER, 'dump', final_glb, d]))
    origin = np.array(place['position']); x, y, z, w = place['quaternion']
    Rm = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    tex = {}
    for name, t in meta['textures'].items():
        p = os.path.join(d, t['file'])
        if t['file'].endswith('.ktx2'):
            png = p[:-5] + '.png'; run([KTX, 'extract', '--transcode', 'rgba8', p, png], env=dict(os.environ, LD_LIBRARY_PATH=os.path.join(ROOT, 'tools/ktx/lib'))); p = png
        tex[name] = np.asarray(Image.open(p).convert('RGB'))
    rng = np.random.default_rng(5); centre = origin + Rm[:, 1] * 1.6
    near = np.nonzero(np.linalg.norm(pos[idx].mean(1) - centre, axis=1) < 4.6)[0]
    views = [('title camera', np.array(TITLE_CAM), 15.5), ('from behind', centre + unit(-Rm[:, 2] * 1.0 + Rm[:, 0] * .75 + Rm[:, 1] * .35) * 15., 22.)]
    size = (560, 500); rows = []
    for label, eye, fov in views:
        dens = (size[0] / (2 * np.linalg.norm(centre - eye) * math.tan(math.radians(fov) / 2))) ** 2 * 7      # samples per m2: 7 per pixel
        Po, Co, No = sample_soup(pos[idx[near]], uv[idx[near]], base, dens, rng); front = (No * (Po - eye)).sum(1) < 0
        old = splat_persp(Po[front], Co[front], eye, centre, fov, size)
        Pn, Cn, Nn = [], [], []
        for pr in meta['primitives']:
            P = np.fromfile(os.path.join(d, pr['pos']), '<f4').reshape(-1, 3).astype(float) @ Rm.T + origin
            U = np.fromfile(os.path.join(d, pr['uv']), '<f4').reshape(-1, 2).astype(float); I = np.fromfile(os.path.join(d, pr['idx']), '<u4').reshape(-1, 3)
            p_, c_, n_ = sample_soup(P[I], U[I], tex[pr['base']], dens, rng)
            front = (n_ * (p_ - eye)).sum(1) < 0; Pn.append(p_[front]); Cn.append(c_[front])     # single-sided, as the engine draws it: a hole would show the background
        new = splat_persp(np.concatenate(Pn), np.concatenate(Cn), eye, centre, fov, size)
        rows.append(np.concatenate([old, np.full((size[1], 6, 3), 255, np.uint8), new], 1))
    img = Image.fromarray(np.concatenate([rows[0], np.full((6, rows[0].shape[1], 3), 255, np.uint8), rows[1]], 0)); dr = ImageDraw.Draw(img)
    for i, (label, _, _) in enumerate(views):
        dr.text((8, 6 + i * (size[1] + 6)), f'planet-hq.glb (fused), {label}', fill=(255, 255, 255)); dr.text((size[0] + 14, 6 + i * (size[1] + 6)), f'cabin.glb + cabin_placement.json, {label}', fill=(255, 255, 255))
    os.makedirs(os.path.dirname(out_png), exist_ok=True); img.save(out_png)


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--work', help='folder for the intermediate files (default: a temporary one)')
    ap.add_argument('--no-qc', action='store_true', help='skip the two QC pictures'); ap.add_argument('--keep-work', action='store_true')
    a = ap.parse_args()
    work = a.work or tempfile.mkdtemp(prefix='extract-cabin-'); os.makedirs(work, exist_ok=True)
    src = os.path.join(work, 'src')
    if not os.path.exists(os.path.join(src, 'meta.json')): run(['node', HELPER, 'decode', PLANET_GLB, src])
    meta = json.load(open(os.path.join(src, 'meta.json')))
    pos = np.fromfile(os.path.join(src, 'pos.f32'), '<f4').reshape(-1, 3).astype(float); nrm = np.fromfile(os.path.join(src, 'nrm.f32'), '<f4').reshape(-1, 3).astype(float)
    uv = np.fromfile(os.path.join(src, 'uv.f32'), '<f4').reshape(-1, 2).astype(float); idx = np.fromfile(os.path.join(src, 'idx.u32'), '<u4').reshape(-1, 3).astype(np.int64)
    base = np.asarray(Image.open(os.path.join(src, meta['textures']['base']['file'])).convert('RGB')); normal = np.asarray(Image.open(os.path.join(src, meta['textures']['normal']['file'])).convert('RGB'))
    assert base.shape[0] == SRC_ATLAS and normal.shape[0] * 2 == SRC_ATLAS
    log(f'0 source    {os.path.relpath(PLANET_GLB, ROOT)}: {len(idx)} triangles, base colour {base.shape[1]}^2, normal {normal.shape[1]}^2')
    land = Land(PLANET_BIN)
    S = select_cabin(pos, uv, idx, base, land)
    F = finish_edges(S, pos, nrm, uv, land)
    glass, windows = find_glass(F, S, pos, uv, base)
    U, tex_base, tex_normal, tex_emis = repack(F, S, glass, base, normal)
    # ---- to the asset frame
    origin, M = F['origin'], F['M']; P = (F['P3'] - origin) @ M; N = F['N3'] @ M; N /= np.linalg.norm(N, axis=-1, keepdims=True) + 1e-20
    mats = [{'name': 'cabin', 'doubleSided': False, 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0, 'roughnessFactor': ROUGHNESS}, 'normalTexture': {'index': 1, 'scale': NORMAL_SCALE}},
            {'name': 'cabin_window_glass', 'doubleSided': False, 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0, 'roughnessFactor': ROUGHNESS}, 'normalTexture': {'index': 1, 'scale': NORMAL_SCALE},
             'emissiveTexture': {'index': 2}, 'emissiveFactor': EMISSIVE_FACTOR}]
    prims = [(mi,) + index_soup(P[m], N[m], U[m]) for mi, m in ((0, ~glass), (1, glass))]
    raw = os.path.join(work, 'cabin_raw.glb')
    if a.work:                                                            # for looking at intermediate results
        np.savez(os.path.join(work, 'soup.npz'), P=P, N=N, U=U, kind=F['kind'], glass=glass, origin=origin, M=M)
        for n_, t_ in (('base', tex_base), ('normal', tex_normal), ('emissive', tex_emis)): Image.fromarray(t_).save(os.path.join(work, f'atlas_{n_}.png'))
    base_img = uastc_bytes(tex_base, work, 'cabin_baseColor') if BASE_CODEC == 'uastc' and os.path.exists(KTX) else png_bytes(tex_base)
    write_glb(raw, prims, [('cabin_baseColor', base_img), ('cabin_normal', png_bytes(tex_normal)), ('cabin_emissive', png_bytes(tex_emis))], mats)
    os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
    out = run(['node', os.path.join(ROOT, 'scripts/process_asset.mjs'), '--in', raw, '--out', OUT_GLB, '--compress-only', '--name', 'cabin'], cwd=ROOT)
    stats = json.loads(run(['node', HELPER, 'stats', OUT_GLB]))
    ntri = sum(p['triangles'] for n in stats['nodes'] for p in n['primitives'])
    log(f'8 file      {os.path.relpath(OUT_GLB, ROOT)}: {stats["bytes"] / 1e6:.2f} MB, {ntri} triangles ({", ".join(str(p["material"]) + " " + str(p["triangles"]) for n in stats["nodes"] for p in n["primitives"])}); '
        + ', '.join(f"{t['name']} {t['size'][0]}x{t['size'][1]} {t['bytes'] // 1024} KB" for t in stats['textures']))
    # ---- placement
    w2 = lambda p: (origin + M @ np.asarray(p, float)); r4 = lambda v: [round(float(x), 4) for x in v]
    allP = P.reshape(-1, 3); orig = F['kind'] == 0; Po = P[orig].reshape(-1, 3)
    top = Po[Po[:, 1] > Po[:, 1].max() - .06]; chim = np.array([top[:, 0].mean(), Po[:, 1].max(), top[:, 2].mean()])
    leaf_l = (np.array(DOOR_LEAF_WORLD) - origin) @ M
    # the painted door: where the line through the leaf's place, along the door wall's normal, meets the kept surface
    k2 = S['wn'][2] @ M; front = (N[orig].mean(1) @ k2 > .5); tc = P[orig].mean(1)
    cand = front & (np.abs(tc[:, 0] - leaf_l[0]) < .25) & (np.abs(tc[:, 1] - leaf_l[1]) < .35)
    door_l = np.array([leaf_l[0], leaf_l[1], float(np.median(tc[cand, 2]))]) if cand.any() else leaf_l
    Lc = F['corners']; fy = F['foot_y']
    place = {
        'position': r4(origin), 'quaternion': [round(float(q), 6) for q in quat_of(M)], 'dir': [round(float(x), 6) for x in unit(origin)], 'ground_radius': round(float(np.linalg.norm(origin)), 4),
        'footprint': {'width': round(float(Lc[:, 0].max() - Lc[:, 0].min()), 3), 'depth': round(float(Lc[:, 2].max() - Lc[:, 2].min()), 3), 'radius': round(float(np.linalg.norm(Lc[:, [0, 2]], axis=1).max()), 3),
                      'corners_local': [r4(c) for c in Lc], 'foot_line_y': [round(float(fy.min()), 3), round(float(fy.max()), 3)],
                      'foot_line_local': [r4(p) for p in F['foot_pts'][::max(1, len(F['foot_pts']) // 40)]]},
        'ground_radius_from_foot_radii': round(F['foot_radius'], 4), 'planet_bin_ground_radius': round(float(land.ground(unit(origin))), 4),
        'height': round(float(Po[:, 1].max()), 3),
        'bbox_local': {'min': r4(allP.min(0)), 'max': r4(allP.max(0))},
        'door': {'world': r4(w2(door_l)), 'local': r4(door_l), 'normal_local': r4(k2), 'size': list(DOOR_LEAF_SIZE), 'leaf_world_js': list(DOOR_LEAF_WORLD), 'leaf_local': r4(leaf_l)},
        'windows': [{'name': w['name'], 'local': r4(w['local']), 'world': r4(w2(w['local'])), 'normal_local': r4(w['normal']), 'size': [round(float(s), 3) for s in w['size']], 'lit_m2': round(float(w['lit']), 3)} for w in windows],
        'chimney_top': {'local': r4(chim), 'world': r4(w2(chim))},
        'plant': {'dir': [round(float(x), 6) for x in unit(origin)], 'spin': round(plant_spin(M), 6), 'sink': round(R_DOME - float(np.linalg.norm(origin)), 4)},
        'house_up_local': r4(S['HF'][1] @ M), 'lean_deg': round(math.degrees(math.acos(S['HF'][1] @ M[:, 1])), 2),
        'source': 'planet-hq.glb', 'triangles': int(ntri),
        'materials': {'cabin': int(stats['nodes'][0]['primitives'][0]['triangles']), 'cabin_window_glass': int(stats['nodes'][0]['primitives'][1]['triangles']) if len(stats['nodes'][0]['primitives']) > 1 else 0},
        'file': {'path': os.path.relpath(OUT_GLB, ROOT), 'bytes': stats['bytes'], 'textures': {t['name']: t['size'] for t in stats['textures']}},
        'notes': [
            'asset frame: origin = middle of the wall footprint on the plane fitted to the wall foot, +Y = planet normal there (= dir), +Z = the way the door wall faces, made horizontal, +X = Y x Z (right of someone facing the door from outside); metres',
            'world = position + quaternion * local; the same as world.js plant(obj, plant.dir, plant.spin, plant.sink)',
            f'the house itself leans {math.degrees(math.acos(S["HF"][1] @ M[:, 1])):.1f} deg from +Y (house_up_local) and its lot slopes: the wall foot runs from y = {fy.min():.2f} m (front) to {fy.max():.2f} m (back), footprint.foot_line_local lists it; both are as in the old scene',
            f'ground_radius = |position|: the plane through the wall foot, at the middle. A round ground through the same foot line would stand {F["foot_radius"] - float(np.linalg.norm(origin)):.2f} m higher there (ground_radius_from_foot_radii), and planet.bin has {float(land.ground(unit(origin))):.3f} m in that direction, inside the house, where its ground grid is higher than at the wall foot (planet_bin_ground_radius); along the walls the skirt reaches 0.3 m below both the old foot line and the planet.bin ground',
            f'foundation skirt: every edge that touched the ground is extended {SKIRT_DEPTH} m toward the planet centre (below the lower of the old foot line and the planet.bin ground); where rocks, barrels or bushes had covered the wall it is first extended down along the wall (up to {F["raised"]:.2f} m). The new faces show the texels of the wall triangle they hang from, mirrored at the cut',
            'there is no floor inside; the underside is closed by a plain fan under the skirt, and holes where a bush had been fused into the left wall and the bench are closed with small fans',
            'the painted door of the old mesh is still on the wall (door.local is on its surface): world.js buildDoor() cut it away with the uCutA box and stood its own plank leaf at door.leaf_world_js, {:.2f} m behind that surface'.format(float(door_l[2] - leaf_l[2])),
            'cabin_window_glass: emissiveFactor x emissive texture (pane texels only); scale material.emissiveIntensity to flicker. The old shader added albedo * (3.0 * lamp + 0.11) instead',
            'window left / right = as seen from outside, facing the door (left = -x, right = +x); local = middle of the lit glass, size = [width, height] of it in metres',
            'side_right is the four-pane window above the flower box: only its two yellow panes pass the old colour key (the two whitish ones never glowed); side_right_2 is the lit end of that flower box, a painted glow, not a pane; the left wall has an unlit window',
            f'textures: copied texel for texel from the 4096 planet atlas (about 48 texels per metre there), normalTexture.scale {NORMAL_SCALE} as the old material',
        ],
    }
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True); json.dump(place, open(OUT_JSON, 'w'), indent=1); open(OUT_JSON, 'a').write('\n')
    log(f'9 placement {os.path.relpath(OUT_JSON, ROOT)}: position {place["position"]}, quaternion {place["quaternion"]}, footprint {place["footprint"]["width"]} x {place["footprint"]["depth"]} m, height {place["height"]} m')
    if not a.no_qc:
        os.makedirs(os.path.dirname(OUT_QC), exist_ok=True)
        run(['node', os.path.join(ROOT, 'scripts/qc_render.mjs'), '--asset', OUT_GLB, '--out', OUT_QC, '--beside', 'human', '--night', '--size', '512'], cwd=ROOT, timeout=900)
        check_picture(work, pos, uv, idx, base, place, OUT_GLB, OUT_CHECK)
        log(f'10 qc       {os.path.relpath(OUT_QC, ROOT)}, {os.path.relpath(OUT_CHECK, ROOT)}')
    if not a.work and not a.keep_work: shutil.rmtree(work, ignore_errors=True)

if __name__ == '__main__':
    main()

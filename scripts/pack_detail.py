#!/usr/bin/env python3
"""Crisp surfaces: pack real photo textures (Poly Haven, CC0) into the scene's detail maps.

    python3 -I scripts/pack_detail.py <folder with the Poly Haven 2K JPEGs> [out dir, default public/textures/detail]

One seamless 1024 px JPEG per kind of surface, read by assets/js/scene/kit.js (DETAIL, crispen):
  R, G  the photo's normal map X and Y (G points DOWN the image, DirectX style: the textures are uploaded with
        flipY = false), Z is rebuilt in the shader
  B     the photo's own light and shade as a ratio to its local mean, 0.5 = no change (log-ratio high-pass, wrapped
        blur, so it still tiles): the painted colour underneath keeps its hue and gains the real surface's fine detail
JPEG with 4:4:4 chroma, so the normal channels keep their full resolution. Sources and licences: credits.txt.
Download (2K JPG): https://api.polyhaven.com/files/<id> -> Diffuse/2k/jpg and nor_gl/2k/jpg."""
import os, sys
import numpy as np
from PIL import Image, ImageFile
ImageFile.MAXBLOCK = 1 << 25

SRC = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public/textures/detail')
SIZE, QUALITY = 1024, 88
#  name       Poly Haven id        diffuse suffix  high-pass (share of the tile)  normal gain  shade (std of the log-ratio)
TABLE = [
    ('bark',    'pine_bark',         'diff', 1 / 8,  1.0, .30),
    ('needles', 'forrest_ground_03', 'diff', 1 / 10, 1.0, .32),
    ('rock',    'mossy_rock',        'diff', 1 / 8,  1.0, .26),
    ('wood',    'fine_grained_wood', 'col',  1 / 8,  3.0, .24),
    ('grass',   'forrest_ground_01', 'diff', 1 / 10, 1.0, .30),
    ('soil',    'forest_ground_04',  'diff', 1 / 8,  1.0, .30),
    ('leaves',  'leafy_grass',       'diff', 1 / 10, 1.0, .28),
    ('planks',  'old_planks_02',     'diff', 1 / 8,  1.0, .22),      # pass 6: the cabin's boards (with planks_col below)
]

def blur(a, sigma):                                    # gaussian on a torus: the texture still tiles
    fy = np.fft.fftfreq(a.shape[0])[:, None]; fx = np.fft.fftfreq(a.shape[1])[None, :]
    return np.real(np.fft.ifft2(np.fft.fft2(a) * np.exp(-2 * np.pi ** 2 * sigma ** 2 * (fx ** 2 + fy ** 2))))

def lin(c):
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)

os.makedirs(OUT, exist_ok=True)
for name, pid, dsuf, hp, ngain, lstd in TABLE:
    d = lin(np.asarray(Image.open(os.path.join(SRC, f'{pid}_{dsuf}_2k.jpg')).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)).astype(np.float64) / 255)
    lg = np.log(np.maximum(d @ np.array([.2126, .7152, .0722]), 1e-4))
    h = lg - blur(lg, SIZE * hp); h -= h.mean(); h *= lstd / max(h.std(), 1e-6)
    B = np.clip(.5 * np.exp(h), 0, 1)
    n = np.asarray(Image.open(os.path.join(SRC, f'{pid}_nor_gl_2k.jpg')).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)).astype(np.float64) / 255 * 2 - 1
    n[..., :2] *= ngain; n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    px = np.stack([n[..., 0] * .5 + .5, -n[..., 1] * .5 + .5, B], -1)
    f = os.path.join(OUT, name + '.jpg')
    Image.fromarray(np.clip(np.round(px * 255), 0, 255).astype(np.uint8)).save(f, quality=QUALITY, subsampling=0, optimize=True)
    print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB  shade std {B.std():.3f}  relief std {n[..., :2].std():.3f}')

# ---------- pass 5: real colour where the painted one is replaced (the lawn, the rocks) ----------
# The photo's own colour, its very large-scale light and shade taken out (so its repeats don't show), scaled so its mean
# luminance is 0.18 (linear): the shader sets the brightness (kit.js LAWN, rock albedo). Same photos and the same tile as
# 'grass' and 'rock' above, so the colour and the relief line up.
#  name        Poly Haven id        suffix  flatten (share of the tile)  saturation
ALBEDO = [
    ('lawn',     'forrest_ground_01', 'diff', 1 / 4, 1.0),
    ('rock_col', 'mossy_rock',        'diff', 1 / 4, .7),
    ('soil_col', 'forest_ground_04',  'diff', 1 / 4, .85),     # pass 6: paths and bare earth
    ('planks_col', 'old_planks_02',   'diff', 1 / 3, 1.0),     # pass 6: the cabin's boards
]
for name, pid, dsuf, fl, sat in ALBEDO:
    d = lin(np.asarray(Image.open(os.path.join(SRC, f'{pid}_{dsuf}_2k.jpg')).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)).astype(np.float64) / 255)
    L = d @ np.array([.2126, .7152, .0722])
    low = np.exp(blur(np.log(np.maximum(L, 1e-4)), SIZE * fl))
    d *= (np.exp(np.log(np.maximum(L, 1e-4)).mean()) / low)[..., None]
    L = d @ np.array([.2126, .7152, .0722]); d = L[..., None] + (d - L[..., None]) * sat
    d *= .18 / max((d @ np.array([.2126, .7152, .0722])).mean(), 1e-6)
    s = np.where(d <= .0031308, d * 12.92, 1.055 * np.power(np.maximum(d, 0), 1 / 2.4) - .055)
    f = os.path.join(OUT, name + '.jpg')
    Image.fromarray(np.clip(np.round(s * 255), 0, 255).astype(np.uint8)).save(f, quality=86, optimize=True)
    print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB  mean sRGB {s.mean(axis=(0, 1)).round(3)}')

# ---------- pass 5: grass cards (world.js grass) ----------
# Five photographed grass clumps and two single sprigs, cut out of the Poly Haven grass_medium_01 and grass_bermuda_01
# atlases (CC0) into one 1024 x 1024 atlas: grass_cards.jpg (colour, spread into the transparent parts so mipmaps don't
# darken the edges) + grass_cards_a.png (grey = coverage; no alpha channel, so browsers can't premultiply it away).
# Each cell is bottom-aligned; the printed rects (u0, v0, u1, v1, with v down the image) go into world.js GRASS_CELLS.
from scipy import ndimage
CARDS = [  # source, crop box in the 2K atlas (x0, y0, x1, y1), cell (x, y, w, h) in the 1024 atlas
    ('grass_medium_01', (400, 1525, 1015, 1802), (0, 0, 512, 256)),
    ('grass_medium_01', (1190, 1550, 1665, 1752), (512, 0, 512, 256)),
    ('grass_medium_01', (55, 1778, 420, 2000), (0, 256, 512, 256)),
    ('grass_medium_01', (488, 1812, 1025, 2010), (512, 256, 512, 256)),
    ('grass_medium_01', (1170, 1760, 1610, 2045), (0, 512, 512, 256)),
    ('grass_bermuda_01', (465, 1284, 795, 2024), (512, 512, 256, 512)),
    ('grass_bermuda_01', (860, 1398, 1265, 2035), (768, 512, 256, 512)),
]
col = np.zeros((1024, 1024, 3)); alp = np.zeros((1024, 1024)); rects = []
for src, box, (cx, cy, cw, ch) in CARDS:
    c = Image.open(os.path.join(SRC, f'{src}_diff_2k.jpg')).convert('RGB').crop(box); a = Image.open(os.path.join(SRC, f'{src}_alpha_2k.png')).convert('L').crop(box)
    k = min(cw / c.width, ch / c.height); w, h = max(1, round(c.width * k)), max(1, round(c.height * k))
    c = c.resize((w, h), Image.LANCZOS); a = a.resize((w, h), Image.LANCZOS)
    A = np.asarray(a) / 255; lab, n = ndimage.label(ndimage.binary_dilation(A > .1, iterations=3))      # keep the clump, drop stray bits of other cards
    if n > 1: sizes = ndimage.sum(np.ones_like(A), lab, range(1, n + 1)); A = A * (lab == 1 + int(np.argmax(sizes)))
    a = Image.fromarray(np.round(A * 255).astype(np.uint8), 'L')
    x0, y0 = cx + (cw - w) // 2, cy + ch - h
    col[y0:y0 + h, x0:x0 + w] = np.asarray(c) / 255; alp[y0:y0 + h, x0:x0 + w] = np.asarray(a) / 255
    rects.append((round(x0 / 1024, 4), round(y0 / 1024, 4), round((x0 + w) / 1024, 4), round((y0 + h) / 1024, 4), round(w / h, 3)))
solid = alp > .35
idx = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
col = col[idx[0], idx[1]]
col = np.where(solid[..., None], col, ndimage.gaussian_filter(col, (3, 3, 0)))
f = os.path.join(OUT, 'grass_cards.jpg'); Image.fromarray(np.clip(np.round(col * 255), 0, 255).astype(np.uint8)).save(f, quality=88, optimize=True)
g = os.path.join(OUT, 'grass_cards_a.png'); Image.fromarray(np.clip(np.round(alp * 255), 0, 255).astype(np.uint8), 'L').save(g, optimize=True)
print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB, {g}: {os.path.getsize(g) / 1024:.0f} KB')
print('GRASS_CELLS (u0, v0, u1, v1, width/height):', rects)

# ---------- pass 6: real firs (kit.js FIRS, scripts/build_firs.mjs) ----------
# Four photographed fir twig sprays cut out of Poly Haven's fir_tree_01 twig atlas (4K, CC0) into one 2048 atlas, one
# spray per 1024 cell, stem at the bottom middle: fir_twigs.jpg (colour, spread into the empty parts so mipmaps keep the
# edges green) + fir_twigs_a.png (coverage). And its bark (fir_tree_01 bark, tileable): fir_bark.jpg. The cells (u0 v0 u1
# v1 in the image, v down; width/height; where the stem leaves the cell, as a share of the width) go to
# assets-src/fir_twig_cells.json for build_firs.mjs.
import json
TW = os.path.join(SRC, 'fir_tree_01_twig_diff_4k.png'); TA = os.path.join(SRC, 'fir_tree_01_twig_alpha_4k.png')
if os.path.exists(TW):
    Image.MAX_IMAGE_PIXELS = None
    col4 = Image.open(TW).convert('RGB'); a4 = np.asarray(Image.open(TA))
    a4 = (a4[..., 0] if a4.ndim == 3 else a4).astype(np.float64); a4 /= a4.max()
    SPRAYS = [(617, 810, 1328, 1700), (1290, 918, 1969, 1700), (1328, 74, 1929, 790), (379, 87, 886, 670)]      # in the 2K atlas: x0 y0 x1 y1
    out = np.zeros((2048, 2048, 3)); oa = np.zeros((2048, 2048)); cells = []
    for k, (x0, y0, x1, y1) in enumerate(SPRAYS):
        X0, Y0, X1, Y1 = 2 * x0, 2 * y0, 2 * x1, 2 * y1
        A = a4[Y0:Y1, X0:X1].copy()
        lab, n = ndimage.label(ndimage.binary_dilation(A > .2, iterations=4))
        if n > 1: sizes = ndimage.sum(np.ones_like(A), lab, range(1, n + 1)); A *= (lab == 1 + int(np.argmax(sizes)))
        ys, xs = np.nonzero(A > .2); A = A[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        C = np.asarray(col4.crop((X0 + xs.min(), Y0 + ys.min(), X0 + xs.max() + 1, Y0 + ys.max() + 1))).astype(np.float64) / 255
        h, w = A.shape; s = min(1000 / w, 1000 / h); W, Hh = max(1, round(w * s)), max(1, round(h * s))
        Cr = np.asarray(Image.fromarray((C * 255).astype(np.uint8)).resize((W, Hh), Image.LANCZOS)) / 255
        Ar = np.asarray(Image.fromarray((A * 255).astype(np.uint8), 'L').resize((W, Hh), Image.LANCZOS)) / 255
        cx, cy = (k % 2) * 1024, (k // 2) * 1024; ox, oy = cx + (1024 - W) // 2, cy + 1024 - Hh - 4
        out[oy:oy + Hh, ox:ox + W] = Cr; oa[oy:oy + Hh, ox:ox + W] = Ar
        bot = Ar[-12:].sum(0); stem = float((np.argmax(bot) if bot.max() > 0 else W / 2) / W)      # where the stem leaves the bottom
        cells.append([round(ox / 2048, 4), round(oy / 2048, 4), round((ox + W) / 2048, 4), round((oy + Hh) / 2048, 4), round(W / Hh, 3), round(stem, 3)])
    solid = oa > .3
    idx = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    out = out[idx[0], idx[1]]; out = np.where(solid[..., None], out, ndimage.gaussian_filter(out, (4, 4, 0)))
    f = os.path.join(OUT, 'fir_twigs.jpg'); Image.fromarray(np.clip(np.round(out * 255), 0, 255).astype(np.uint8)).save(f, quality=87, optimize=True)
    g = os.path.join(OUT, 'fir_twigs_a.png'); Image.fromarray(np.clip(np.round(oa * 255), 0, 255).astype(np.uint8), 'L').save(g, optimize=True)
    b = Image.open(os.path.join(SRC, 'fir_tree_01_bark_diff_2k.jpg')).convert('RGB').resize((1024, 1024), Image.LANCZOS)
    hb = os.path.join(OUT, 'fir_bark.jpg'); b.save(hb, quality=86, optimize=True)
    cj = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets-src/fir_twig_cells.json'); json.dump(cells, open(cj, 'w'))
    print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB, {g}: {os.path.getsize(g) / 1024:.0f} KB, {hb}: {os.path.getsize(hb) / 1024:.0f} KB; cells {cells}')

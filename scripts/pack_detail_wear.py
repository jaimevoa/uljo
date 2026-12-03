#!/usr/bin/env python3
"""Real photos for Jaime, his guitar and his house (Poly Haven, CC0): the same two kinds of 1024 px JPEG as
scripts/pack_detail.py, into public/textures/detail/.

    python3 -I scripts/pack_detail_wear.py <folder with the Poly Haven 2K JPEGs> [out dir, default public/textures/detail]

Detail maps (read by world.js: Jaime's clothes, skin and hair; and by kit.js crispen: the house's wood)
  R, G  the photo's normal X and Y (G down the image: uploaded with flipY = false), B  its fine light and shade as a
  ratio to its local mean (0.5 = no change). Where the photo's own normal map is nearly flat (a veneer), the relief is
  rebuilt from its light and shade instead.
Colour maps (*_col): the photo's own colour, its largest light and shade taken out (so repeats don't show), mean
  luminance 0.18 linear (the shader or the material sets the brightness).
Wood is turned so that its grain runs DOWN the image (kit.js: grain along a model's "up", or level with grain:'level').
Download (2K JPG): https://api.polyhaven.com/files/<id> -> Diffuse/2k/jpg (leather_red_02: coll1) and nor_gl/2k/jpg.
Sources and licences: credits.txt."""
import os, sys
import numpy as np
from PIL import Image, ImageFile
ImageFile.MAXBLOCK = 1 << 25

SRC = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public/textures/detail')
SIZE = 1024
#  name        Poly Haven id        turn  high-pass (share of the tile)  normal gain  shade (std)  + relief from the shade
DETAIL = [
    ('knit',     'jogging_melange',  0, 1 / 6,  1.6, .20, 0),     # his hoodie: cotton sweatshirt jersey
    ('denim',    'denim_fabric_06',  0, 1 / 8,  1.3, .24, 0),     # his jeans
    ('leather',  'leather_red_02',   0, 1 / 8,  1.0, .22, 0),     # his shoes, the strap; very fine and faint, his skin
    ('strand',   'ash_veneer',       1, 1 / 10, 1.0, .30, 2.2),   # his hair: straight fibres
    ('oak',      'oak_wood_planks',  1, 1 / 6,  2.0, .16, 1.2),     # the house: walls, floor, its furniture, the hatch
    ('mahogany', 'dark_wood',        1, 1 / 6,  2.0, .16, 1.0),     # the record cabinet
]
#  name           Poly Haven id       turn  flatten  saturation  tint (linear multipliers, or None)
COLOUR = [
    ('oak_col',      'oak_wood_planks',  1, 1 / 3, 1.0, None),
    ('mahogany_col', 'dark_wood',        1, 1 / 3, .72, None),
    ('rosewood_col', 'rosewood_veneer1', 0, 1 / 2, .72, (1.0, .9, 1.0)),      # a little less orange: rosewood's purple-brown
    ('spruce_col',   'ash_veneer',       1, 1 / 3, 0, (1.0, .6, .26)),   # ash's straight grain, the colour of a spruce top
]

CONTRAST = {'spruce_col': 1.9}

def blur(a, sigma):                                    # gaussian on a torus: the texture still tiles
    fy = np.fft.fftfreq(a.shape[0])[:, None]; fx = np.fft.fftfreq(a.shape[1])[None, :]
    return np.real(np.fft.ifft2(np.fft.fft2(a) * np.exp(-2 * np.pi ** 2 * sigma ** 2 * (fx ** 2 + fy ** 2))))

def lin(c):
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)

def load(pid, kind, turn):
    f = os.path.join(SRC, f'{pid}_{kind}_2k.jpg')
    im = Image.open(f).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)
    if turn: im = im.transpose(Image.Transpose.ROTATE_90)
    return np.asarray(im).astype(np.float64) / 255

LUM = np.array([.2126, .7152, .0722])
os.makedirs(OUT, exist_ok=True)
for name, pid, turn, hp, ngain, lstd, fromshade in DETAIL:
    d = lin(load(pid, 'diff', turn))
    lg = np.log(np.maximum(d @ LUM, 1e-4))
    h = lg - blur(lg, SIZE * hp); h -= h.mean(); h *= lstd / max(h.std(), 1e-6)
    B = np.clip(.5 * np.exp(h), 0, 1)
    n = load(pid, 'nor', turn) * 2 - 1
    if turn:                                            # the picture was turned a quarter left: so are its normals
        n = np.stack([-n[..., 1], n[..., 0], n[..., 2]], -1)
    n[..., :2] *= ngain
    if fromshade:                                       # and relief from the light and shade: dark lines are grooves
        hs = blur(h, 1.0); gy, gx = np.gradient(hs)
        n[..., 0] -= gx * fromshade * 4; n[..., 1] += gy * fromshade * 4
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    px = np.stack([n[..., 0] * .5 + .5, -n[..., 1] * .5 + .5, B], -1)
    f = os.path.join(OUT, name + '.jpg')
    Image.fromarray(np.clip(np.round(px * 255), 0, 255).astype(np.uint8)).save(f, quality=84, subsampling=0, optimize=True)
    print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB  shade std {B.std():.3f}  relief std {n[..., :2].std():.3f}')

for name, pid, turn, fl, sat, tint in COLOUR:
    d = lin(load(pid, 'diff', turn))
    L = d @ LUM
    low = np.exp(blur(np.log(np.maximum(L, 1e-4)), SIZE * fl))
    d *= (np.exp(np.log(np.maximum(L, 1e-4)).mean()) / low)[..., None]
    L = d @ LUM; d = L[..., None] + (d - L[..., None]) * sat
    if name in CONTRAST:                                # a spruce top's grain shows more than ash's: the light and shade deepened
        L = np.maximum(d @ LUM, 1e-5); d *= (np.exp(np.log(L).mean()) * (L / np.exp(np.log(L).mean())) ** CONTRAST[name] / L)[..., None]
    if tint: d *= np.array(tint)
    d *= .18 / max((d @ LUM).mean(), 1e-6)
    s = np.where(d <= .0031308, d * 12.92, 1.055 * np.power(np.maximum(d, 0), 1 / 2.4) - .055)
    f = os.path.join(OUT, name + '.jpg')
    Image.fromarray(np.clip(np.round(s * 255), 0, 255).astype(np.uint8)).save(f, quality=86, optimize=True)
    print(f'{f}: {os.path.getsize(f) / 1024:.0f} KB  mean sRGB {s.mean(axis=(0, 1)).round(3)}')

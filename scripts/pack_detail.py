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

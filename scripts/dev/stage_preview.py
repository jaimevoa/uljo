#!/usr/bin/env python3
"""Stage the site for the Claude preview panel (an "artifact"), which only serves some file types.

    python3 scripts/dev/stage_preview.py <out dir>

Copies the site from the repo into <out dir> with the renames the panel needs (.glb -> .glb.wasm, world/planet.bin ->
.bin.wasm, .m4a -> .m4a.mp4, with every reference rewritten), and writes <out dir>/_batches.json: the files split into
publish batches of at most 240 files and 60 MB each. Left out: the 4K kiosk frames (the panel holds at most 511 files),
the local Manic GT prototype's audio, data and images (the panel's copies are packed differently and are copied
server-side from the main preview instead), tools and sources."""
import json, os, re, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.abspath(sys.argv[1])
SKIP_DIRS = ('assets/frames/kiosk-4k', 'assets/img/airbnb', 'assets/proto/manic-gt/audio', 'assets/proto/manic-gt/data', 'assets/proto/manic-gt/img', 'assets/look')
SKIP_FILES = {'look.html', 'checkout-flow.mp4', 'ec-kiosk-anim.mp4', 'hero-city.mp4', 'ui-animation.mp4'}      # (videos no page uses)
TEXT = ('.html', '.js', '.css', '.json', '.mjs')

def rename(rel):
    if rel.endswith('.glb'): return rel + '.wasm'
    if re.search(r'(world|planet)\.bin$', rel): return rel + '.wasm'
    if rel.endswith('.m4a'): return rel + '.mp4'
    if rel.endswith('.ktx2'): return rel + '.wasm'
    return rel

def rewrite(s):
    s = re.sub(r'\.glb(?=[?\'"`])', '.glb.wasm', s)
    s = re.sub(r'((?:world|planet)\.bin)(?=[?\'"`])', r'\1.wasm', s)
    s = re.sub(r'\.m4a(?=[?\'"`])', '.m4a.mp4', s)
    s = re.sub(r'\.ktx2(?=[?\'"`])', '.ktx2.wasm', s)
    return s

files = []
for top in ['.', 'assets', 'public']:
    base = os.path.join(ROOT, top)
    for dp, dn, fn in os.walk(base):
        rd = os.path.relpath(dp, ROOT).replace('\\', '/')
        if top == '.':
            dn[:] = []                                  # root: only the pages
        if any(rd == d or rd.startswith(d + '/') for d in SKIP_DIRS):
            dn[:] = []; continue
        for f in fn:
            rel = (f if rd == '.' else rd + '/' + f)
            if top == '.' and not (f.endswith('.html') or f == 'credits.txt'): continue
            if f in SKIP_FILES or f.startswith('.'): continue
            if rel.startswith('assets/proto/manic-gt/') and rel != 'assets/proto/manic-gt/index.html': continue
            files.append(rel)

if os.path.exists(OUT): shutil.rmtree(OUT)
out = []
for rel in sorted(set(files)):
    src = os.path.join(ROOT, rel); dst_rel = rename(rel); dst = os.path.join(OUT, dst_rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if rel.endswith(TEXT):
        s = open(src, encoding='utf-8', errors='surrogateescape').read(); t = rewrite(s)
        if rel.endswith('easy-checkout.html'): t = t.replace(' data-frames-hd="assets/frames/kiosk-4k/f{i}.webp"', '')
        open(dst, 'w', encoding='utf-8', errors='surrogateescape').write(t)
    else:
        shutil.copyfile(src, dst)
    out.append((dst_rel, os.path.getsize(dst)))

# the page itself is published as file_path; everything else goes in batches
batches, cur, size = [], [], 0
for rel, n in out:
    if rel == 'index.html': continue
    if cur and (len(cur) >= 240 or size + n > 60e6):
        batches.append(cur); cur, size = [], 0
    cur.append(rel); size += n
if cur: batches.append(cur)
json.dump({'files': len(out), 'bytes': sum(n for _, n in out), 'batches': batches}, open(os.path.join(OUT, '_batches.json'), 'w'), indent=0)
print(len(out), 'files', round(sum(n for _, n in out) / 1e6, 1), 'MB in', len(batches), 'batches:', [len(b) for b in batches])

#!/usr/bin/env python3
"""Put a fresh copy of one of Jaime's apps on the site, with the site's own changes put back in.

HOW TO UPDATE AN APP (one command)
  1. Get the newest version of the app as a single .html file: in Claude, open the app's artifact
     (the links are in scripts/dev/APPS.md) and download it, or ask Claude to "read" the artifact
     and save the page it returns. Either form works (with or without Claude's page wrapper).
  2. From the top folder of the site, run:

        python3 scripts/dev/apply_app.py <app> <path-to-the-downloaded.html>

     <app> is one of:  recyco  track-on  manic-gt  easy-pad  screen
       recyco    -> assets/proto/recyco.html            (Recyco)
       track-on  -> assets/proto/track-on/index.html    (Track On, one self-contained file)
       manic-gt  -> assets/proto/manic-gt/index.html    (Manic GT; its data/ img/ audio/ folders stay)
       easy-pad  -> assets/proto/easy-pad.html          (Easy Checkout, "Easy Checkout Prototype")
       screen    -> assets/proto/screen.html            (Easy Checkout, "Decathlon - Easy Checkout")

     Manic GT only, when its place photos changed: also give the artifact's photo files,
         python3 scripts/dev/apply_app.py manic-gt index.html --photos photos.json photos-2.json
     (the photos are taken out of the .json into img/places/*.jpg and merged into one data/photos.json,
     which keeps the app light on the site).

  3. Check it: open http://127.0.0.1:<port>/assets/proto/... in a browser, and the home page.
     If the home page's poster should change, retake it (see scripts/dev/APPS.md).

WHAT IT PUTS BACK (the "site patches")
  every app   the file is written as the site expects it (Claude's page wrapper kept for recyco,
              track-on and manic-gt, as the artifact shows them; taken off for easy-pad and screen,
              which never had it).
  recyco      ?inphone : inside the iPhone drawn on the home page (440 x 956) the app goes full-bleed,
              shows its own status bar and home bar, and hides its own island (the page draws one).
  track-on    ?inphone : the same for Track On (402 x 874): its own status bar, no island, headers
              pushed under the status bar. (?desktop is Jaime's own and is left as it is.)
  manic-gt    the place photos come from one merged data/photos.json (pictures in img/places/),
              not from the artifact's two heavy photos*.json files.
  The script stops with a message, and writes nothing, if a patch cannot find where it goes.
  It also warns about files the new app asks for that the site does not have yet.

  The home page drives the apps in its demo (assets/js/main.js, DEMO = {...}) by their element ids
  (#tbRecord, #fab, #searchQ ...). The script checks those are still there and warns if one is gone:
  then the demo steps in main.js need a look.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PROTO = os.path.join(ROOT, 'assets', 'proto')

TARGET = {
    'recyco': 'recyco.html',
    'track-on': 'track-on/index.html',
    'manic-gt': 'manic-gt/index.html',
    'easy-pad': 'easy-pad.html',
    'screen': 'screen.html',
}
KEEP_WRAPPER = {'recyco', 'track-on', 'manic-gt'}

# Claude's artifact page wrapper (what the artifact viewer puts round the app)
WRAP_RE = re.compile(r'<!doctype html><html><head><meta charset=utf8><meta name=viewport[^>]*>'
                     r'<style>:root\{color-scheme:light;.*?</style></head><body>', re.S)
WRAP = ('<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,'
        'initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;box-sizing:border-box;'
        'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}'
        'html{scroll-padding-top:env(safe-area-inset-top,0px)}body{margin:0;padding:0;font:14px '
        '-apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}img{max-width:100%}'
        '[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>')
WRAP_END = '</body></html>'

# what assets/js/main.js reaches inside each app (its demo and its notes)
HOOKS = {
    'recyco': ['id="fab"', 'id="s-opts"', 'data-go="s-form"', 'cat-plus', 'id="${mode}-${k}"',
               'id="pk-cam"', 'id="form-next"', 'id="s-approved"', 'id="pub-appr"', 'id="rec-btn"',
               'id="nb-map"', 'id="nb-home"', 'id="in-cam"', 'id="in-gal"', 'soundOn', 'closeSheets', 'const PH=',
               'paintCat', 'updateCont', 'function goTo', "'s-welcome'", 'class="sbar', 'class="hbar',
               'class="island'],
    'track-on': ['id="tbRecord"', 'id="chatsBtn"', 'dSave', 'id="songTitle"', 'recog', 'chordBox', 'data-inst', 'id="lyrics"',
                 'id="screen-song"', 'data-back', 'memo-row', 'data-a="open"', 'id="songTabs"', 'data-tab="mood"',
                 'id="homeChips"', 'id="tabbar"', 'data-tb="friends"', 'data-tb="insp"', 'id="chatsPanel"',
                 'id="screen-chat"', 'renderInsp', 'renderBoards', 'inspItems', 'onboarded.v2', 'renderDemo',
                 'class="statusbar"', 'class="island"', 'class="top"'],
    'manic-gt': ['rail-btn', 'data-go="nav"', 'data-go="phone"', 'data-go="profile"', 'id="searchQ"',
                 'data-cat', 'data-pick', 'data-pc', 'data-rc', 'setBoost', 'id="tags"', 'id="parkAct"',
                 'data-s="done"'],
    'easy-pad': ['id="kPrev"', 'id="kNext"', 'id="kOk"', 'id="kUndo"', 'id="kHelp"', 'id="kTerm"', '"guide"', '"play"'],
    'screen': ['id="p-welcome"', 'id="p-scan"', 'id="p-cart"', 'id="p-pay"', 'id="p-term"', 'id="p-proc"',
               'id="p-succ"', 'id="p-rcpt"', 'id="pop-access"', 'id="pop-lang"', 'id="pop-help"',
               'id="pop-confirm"', 'data-go="scan"', 'data-go="cart"', 'id="toPay"', 'id="payBtn"',
               'id="termblock"', 'data-finish'],
}


class PatchError(Exception):
    pass


def insert_after(t, anchor, text, what):
    i = t.find(anchor)
    if i < 0:
        raise PatchError('%s: could not find %r' % (what, anchor))
    i += len(anchor)
    return t[:i] + text + t[i:]


def unwrap(t):
    """Returns (app html, had wrapper)."""
    m = WRAP_RE.match(t)
    if not m:
        return t, False
    body = t[m.end():]
    if body.startswith('\n'):
        body = body[1:]
    if body.rstrip().endswith(WRAP_END):
        body = body.rstrip()[:-len(WRAP_END)]
        if body.endswith('\n'):
            body = body[:-1]
    return body, True


# --- the site patches, one per app ---------------------------------------------------------------

RECYCO_JS = "<script>if(/[?&]inphone\\b/.test(location.search))document.documentElement.classList.add('inphone')</script>"
RECYCO_CSS = """/* ?inphone: inside the phone on Jaime's home page (an iPhone drawn round it, 440 × 956): full-bleed, with the app's own status bar and
   home bar, as in its own phone frame; the page draws the island */
html.inphone .sbar{display:flex;z-index:999}            /* (above its sheets, as a phone's own status bar is) */
html.inphone .hbar{display:block}
html.inphone .island{display:none}

"""


def patch_recyco(t):
    # (its switch, RECYCO_JS, goes into the page wrapper's head: see main())
    if 'html.inphone' in t:
        return t
    if '/* ── ATMOSPHERE' in t:                          # where it always went
        i = t.find('/* ── ATMOSPHERE')
        return t[:i] + RECYCO_CSS + t[i:]
    i = t.find('</style>')                                       # else at the end of the app's first style
    if i < 0:
        raise PatchError('recyco ?inphone: no <style> found in the app')
    return t[:i] + '\n' + RECYCO_CSS + t[i:]


TRACKON_PATCH = """  <!-- ?inphone: inside the phone on Jaime's home page (an iPhone drawn round it, 402 x 874): full-bleed, with the app's own status bar
       and its headers clear of it, as in its own phone frame; the page draws the island -->
  <script>if(/[?&]inphone\\b/.test(location.search)) document.documentElement.classList.add('inphone');</script>
  <style>html.inphone .statusbar{display:flex;z-index:999}html.inphone .island{display:none}html.inphone .top{padding-top:58px}</style>
"""


def patch_trackon(t):
    if 'html.inphone' in t:
        return t
    i = t.rfind('</head>')                                     # the app's own head: after all its styles
    if i < 0:
        raise PatchError('track-on ?inphone: no </head>')
    return t[:i] + TRACKON_PATCH + t[i:]


PHOTOS_LIST_RE = re.compile(r"\[\s*'data/photos[^']*\.json'(?:\s*,\s*'data/photos[^']*\.json')+\s*\]")


def patch_manic(t):
    # the artifact loads data/photos.json + data/photos-2.json (pictures inside); the site has one merged file
    t2, n = PHOTOS_LIST_RE.subn("['data/photos.json']", t)
    if n == 0 and "fetch('data/photos.json')" not in t:
        print('  note (manic-gt): the way it loads its photos changed; check that data/photos.json is still what it reads')
    return t2


def merge_manic_photos(files):
    places = os.path.join(PROTO, 'manic-gt', 'img', 'places')
    os.makedirs(places, exist_ok=True)
    known = {}
    for f in os.listdir(places):
        with open(os.path.join(places, f), 'rb') as fh:
            known[hashlib.sha1(fh.read()).hexdigest()] = f
    rows, new = [], 0
    for path in files:
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        for r in data:
            r = list(r)
            pic = r[3] if len(r) > 3 else None
            if isinstance(pic, str) and pic.startswith('data:'):
                head, b64 = pic.split(',', 1)
                raw = base64.b64decode(b64)
                ext = '.png' if 'png' in head else '.webp' if 'webp' in head else '.jpg'
                h = hashlib.sha1(raw).hexdigest()
                name = known.get(h)
                if not name:
                    name = 'p-' + h[:12] + ext
                    with open(os.path.join(places, name), 'wb') as out:
                        out.write(raw)
                    known[h] = name
                    new += 1
                r[3] = 'img/places/' + name
            rows.append(r)
    out = os.path.join(PROTO, 'manic-gt', 'data', 'photos.json')
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump(rows, fh, ensure_ascii=False, separators=(',', ':'))
    print('  photos: %d places in data/photos.json, %d new pictures in img/places/' % (len(rows), new))


PATCH = {'recyco': patch_recyco, 'track-on': patch_trackon, 'manic-gt': patch_manic}


def missing_files(app, t):
    base = os.path.dirname(os.path.join(PROTO, TARGET[app]))
    refs = set(re.findall(r"""(?:src|href)\s*=\s*["']([^"'#?:]+\.[a-z0-9]{2,5})(?:\?[^"']*)?["']""", t, re.I))
    refs |= set(re.findall(r"""fetch\(\s*['"]([^'"]+)['"]""", t))
    refs |= set(re.findall(r"""['"]((?:data|img|audio|css|js|vendor|assets)/[^'"$`{}]+\.[a-z0-9]{2,5})['"]""", t))
    out = []
    for r in sorted(refs):
        if r.startswith(('http', '//', 'data:', 'blob:')) or '${' in r:
            continue
        if not os.path.exists(os.path.join(base, r)):
            out.append(r)
    return out


def main():
    ap = argparse.ArgumentParser(description='Put a fresh copy of one of Jaime\'s apps on the site (see the top of this file).')
    ap.add_argument('app', choices=sorted(TARGET))
    ap.add_argument('artifact', help='the downloaded artifact .html')
    ap.add_argument('--photos', nargs='+', help='manic-gt only: the artifact\'s data/photos*.json files')
    ap.add_argument('--dry-run', action='store_true', help='check only, write nothing')
    a = ap.parse_args()

    with open(a.artifact, encoding='utf-8') as fh:
        src = fh.read()
    app_html, had_wrap = unwrap(src)
    if not re.search(r'<html|<body|<script', app_html[:200000], re.I):
        sys.exit('This does not look like an app page: %s' % a.artifact)

    try:
        t = PATCH.get(a.app, lambda x: x)(app_html)
    except PatchError as e:
        sys.exit('Stopped, nothing written. %s' % e)

    if a.app in KEEP_WRAPPER:
        t = WRAP + '\n' + t.rstrip('\n') + '\n' + WRAP_END + '\n'
        if a.app == 'recyco' and RECYCO_JS not in t:              # its switch: first thing in the head, before anything paints
            t = insert_after(t, '<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">',
                             RECYCO_JS, 'recyco ?inphone')
    elif not t.endswith('\n'):
        t += '\n'

    gone = [h for h in HOOKS[a.app] if h not in t]
    if gone:
        print('  WARNING: the home page demo (assets/js/main.js) looks for these and they are gone from the new app:')
        for h in gone:
            print('     ' + h)
    miss = missing_files(a.app, t)
    if miss:
        print('  WARNING: the new app asks for files the site does not have (get them from the artifact):')
        for m in miss:
            print('     ' + m)

    out = os.path.join(PROTO, TARGET[a.app])
    if a.dry_run:
        print('Checked (dry run, nothing written): %s -> %s' % (a.artifact, os.path.relpath(out, ROOT)))
        return
    with open(out, 'w', encoding='utf-8') as fh:
        fh.write(t)
    if a.app == 'manic-gt' and a.photos:
        merge_manic_photos(a.photos)
    print('Wrote %s (%d KB)%s' % (os.path.relpath(out, ROOT), len(t.encode('utf-8')) // 1024,
                                   '' if had_wrap else '; the download had no Claude page wrapper'))


if __name__ == '__main__':
    main()

# Jaime's apps on the site

The site shows copies of four apps Jaime made in Claude. To put a newer version on the site, download
the app from its artifact (link below) and run, from the site's top folder:

    python3 scripts/dev/apply_app.py <app> <downloaded-file.html>

The script puts the site's own changes back (the `?inphone` mode for the phone on the home page, etc.)
and warns if something the home page's demo uses has gone from the app. Details at the top of
`scripts/dev/apply_app.py`.

| App | `<app>` | Artifact (the newest version) | Site copy | Poster |
|---|---|---|---|---|
| Recyco | `recyco` | https://claude.ai/artifact/1ZEAqx6nGEKFehXn43rZzz | `assets/proto/recyco.html` | `assets/img/blocks/recyco-poster.webp` (440 x 956) |
| Track On | `track-on` | https://claude.ai/artifact/37mfRtqv3WFemzv1WwGm8A | `assets/proto/track-on/index.html` | `assets/img/blocks/track-on-poster.webp` (804 x 1748, i.e. 402 x 874 at 2x) |
| Manic GT | `manic-gt` | https://claude.ai/artifact/Fe6eLg8aSj7PPTCF3KsdEt | `assets/proto/manic-gt/index.html` (+ its `data/`, `img/`, `audio/`) | `assets/img/blocks/manic-gt-poster.webp` (1280 x 832) |
| Easy Checkout, keypad ("Easy Checkout Prototype") | `easy-pad` | https://claude.ai/artifact/JeMpjw3wMTFSZsSfbmVr9v | `assets/proto/easy-pad.html` | none |
| Easy Checkout, screen ("Decathlon · Easy Checkout") | `screen` | https://claude.ai/artifact/9sCzc15MEBGPXKmfYqYqFd | `assets/proto/screen.html` | none |

Older artifacts, not to use: Recyco https://claude.ai/artifact/NtCLqTBcngozfq8KK1Svic (Nov 13) and
"Recyco (Copy)" https://claude.ai/artifact/5eLug26e8eUyqciWjU3HVh (a copy of the one above);
Manic GT https://claude.ai/artifact/XbGfnYDfCpMTMD1xdznUej (older than Fe6e…).

Notes

- Track On: the artifact page is one self-contained file (styles, fonts and code inside). Its other
  published files (`css/`, `js/`, `vendor/`) are out of date and are not used.
- Manic GT: if the places' photos changed, also download the artifact's `data/photos.json` and
  `data/photos-2.json` and add `--photos photos.json photos-2.json`. New audio or pictures the app asks
  for are listed by the script; take them from the artifact's files into `assets/proto/manic-gt/`.
- Recyco: a newer version was made on Jaime's Mac around Dec 8 (quiet taps, the + opens a pop-up, the
  tab bar stays, "From home" fits without scrolling). It is not in an artifact or in Drive yet: once it is
  published, put its link above and run the script.
- If an app's first screen changes, retake its poster at the size in the table (the Track On poster
  is taken with the home page demo's three sample ideas in the list).

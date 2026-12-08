"""Builds zamch-sans-wght.woff2, the app's only font file.

The source is IBM Plex Sans as published in google/fonts
(ofl/ibmplexsans/IBMPlexSans[wdth,wght].ttf, SHA-256
3b031aa4216174205bd8471f88a49b91f093169e9e87bd5262242bc5967fe2e3).
The script keeps the characters the app renders (scanned from src/,
index.html and public/data/*.json), the default OpenType features plus
tabular figures, pins the width axis at 100 and limits the weight axis to
400–600, the weights the app uses (DESIGN.md).

The Reserved Font Name "Plex" (OFL 1.1, condition 3) may not be carried by a
modified version, so the subset's own name records say "Zamch Sans". The
copyright, trademark and licence records are kept; OFL.txt is the licence.

Run with the pipeline's Python (fonttools and brotli installed there):

    pipeline/.venv/bin/python -I src/assets/fonts/subset.py IBMPlexSans[wdth,wght].ttf src/assets/fonts/zamch-sans-wght.woff2

Add a range below when the app starts to render a new character; a character
missing from the font falls back to the system font for that letter only.
"""

import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

RANGES = [
    (0x0020, 0x007E),  # ASCII: digits, Latin letters (OSM names, typed queries), punctuation
    (0x00A0, 0x00A0),  # no-break space (formatInt, units)
    (0x00A9, 0x00A9),  # © (attribution)
    (0x00AB, 0x00AB),  # «
    (0x00B0, 0x00B0),  # °
    (0x00B7, 0x00B7),  # ·
    (0x00BB, 0x00BB),  # »
    (0x00D6, 0x00D6),  # Ö  Latin spellings typed into the search (Mörön, Ölgii)
    (0x00DC, 0x00DC),  # Ü
    (0x00F6, 0x00F6),  # ö
    (0x00FC, 0x00FC),  # ü
    (0x0401, 0x0401),  # Ё
    (0x0410, 0x044F),  # А–я
    (0x0451, 0x0451),  # ё
    (0x04AE, 0x04AF),  # Ү ү
    (0x04E8, 0x04E9),  # Ө ө
    (0x2013, 0x2014),  # – —
    (0x2018, 0x2019),  # ‘ ’
    (0x201C, 0x201D),  # “ ” (OSM names)
    (0x2026, 0x2026),  # …
    (0x2116, 0x2116),  # №
    (0x2192, 0x2192),  # →
    (0x2212, 0x2212),  # − (temperatures)
]
WEIGHTS = (400, 600)
NAME = ('Zamch Sans', 'ZamchSans')


def build(src: str, out: str) -> None:
    font = TTFont(src)
    cmap = font.getBestCmap()
    unicodes = [u for a, b in RANGES for u in range(a, b + 1)]
    missing = [f'U+{u:04X}' for u in unicodes if u not in cmap]
    if missing:
        raise SystemExit(f'not in the source font: {", ".join(missing)}')

    opts = subset.Options()
    opts.flavor = 'woff2'
    opts.layout_features = subset.Options().layout_features + ['tnum']
    opts.name_IDs = ['*']
    opts.name_languages = ['*']
    opts.notdef_outline = True
    opts.hinting = False
    opts.desubroutinize = True
    sub = subset.Subsetter(options=opts)
    sub.populate(unicodes=unicodes)
    # Subset first, then instance: the other order trips over lazily loaded gvar data.
    sub.subset(font)
    font = instancer.instantiateVariableFont(font, {'wdth': 100, 'wght': (WEIGHTS[0], 400, WEIGHTS[1])})

    family, ps = NAME
    for rec in list(font['name'].names):
        if rec.nameID in (0, 7, 13, 14):  # copyright, trademark, licence, licence URL
            continue
        text = rec.toUnicode()
        new = (
            text.replace('IBM Plex Sans', family)
            .replace('IBMPlexSans', ps)
            .replace('IBM Plex', family)
            .replace('Plex', family)
        )
        if new != text:
            font['name'].setName(new, rec.nameID, rec.platformID, rec.platEncID, rec.langID)

    font.flavor = 'woff2'
    font.save(out)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    build(sys.argv[1], sys.argv[2])

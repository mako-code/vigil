"""Outlines Vigil's Horizon wordmark and its icon from Mona Sans at weight 650 into plain SVG paths.

  python3 scripts/brand/outline.py node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-wght-normal.woff2 \
    > scripts/brand/outlined.json

Needs fontTools and Brotli (pip install fonttools brotli) and `npm ci` for the font; then `node scripts/app-icons.mjs`
writes the logo's files from the new outlines. The geometry: tracking -0.03 em; the bar 0.8 of the l's stem thick, its
top a quarter stem above the l's top, from the left edge of the first i's stem to the right edge of the second. Writes
JSON with the paths in font units scaled to a 100-unit cap so the caller can place them.
"""
import json, sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.transformPen import TransformPen

src = sys.argv[1]
f = TTFont(src)
f = instantiateVariableFont(f, {"wght": 650, "wdth": 100} if "wdth" in [a.axisTag for a in f["fvar"].axes] else {"wght": 650})
gs = f.getGlyphSet()
cmap = f.getBestCmap()
upm = f["head"].unitsPerEm
hmtx = f["hmtx"]
S = 100 / upm  # to a 100 px font size

def name(ch):
    return cmap[ord(ch)]

def bounds(g):
    p = BoundsPen(gs); gs[g].draw(p); return p.bounds  # xMin, yMin, xMax, yMax (y up)

def path(g, dx):
    pen = SVGPathPen(gs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
    # font units, y up -> 100 px, y down; shifted by dx (in px)
    t = TransformPen(pen, (S, 0, 0, -S, dx, 0))
    gs[g].draw(t)
    return pen.getCommands()

track = -0.03 * 100
word = "vıgıl"
x = 0.0
parts, xs = [], []
for ch in word:
    g = name(ch)
    parts.append(path(g, x)); xs.append(x)
    x += hmtx[g][0] * S + track
total = x - track

lb = bounds(name("l")); stem = (lb[2] - lb[0]) * S; asc = lb[3] * S
ib = bounds(name("ı")); i_l, i_r = ib[0] * S, ib[2] * S
d = stem * 0.8
bar_top = -(asc + stem * 0.25)  # y down
bx1, bx2 = xs[1] + i_l, xs[3] + i_r
ink = [bounds(name(c)) for c in word]
x_min = xs[0] + ink[0][0] * S
x_max = xs[4] + ink[4][2] * S
y_min = bar_top
y_max = -min(b[1] for b in ink) * S

vb = bounds(name("v"))
out = {
    "wordmark": {"letters": " ".join(parts), "bar": [bx1, bar_top, bx2 - bx1, d], "box": [x_min, y_min, x_max - x_min, y_max - y_min]},
    "v": {"path": path(name("v"), 0), "ink": [vb[0] * S, -vb[3] * S, (vb[2] - vb[0]) * S, (vb[3] - vb[1]) * S]},
    "stem": stem, "xh": bounds(name("ı"))[3] * S,
}
print(json.dumps(out))

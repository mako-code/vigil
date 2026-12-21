"""Create the React and SVG sources for scripts/app-icons.mjs from the checked-in outlines."""

import json
from pathlib import Path

o = json.loads(Path(__file__).with_name("outlined.json").read_text(encoding="utf-8"))


def r(value):
    return f"{value:.2f}".rstrip("0").rstrip(".")


wm = o["wordmark"]
bx, by, bw, bh = wm["bar"]
VB_WM = " ".join(map(r, wm["box"]))

# the icon glyph on a 32 grid: v at 19 px centred, baseline 24.2; the bar 18 wide at y 8.2, 2.6 high
vx, _, vw, _ = o["v"]["ink"]
k = 0.19
tx = 16 - (vx + vw / 2) * k
V_T = f"translate({r(tx)} 24.2) scale({k})"
V_PATH = o["v"]["path"]
BAR_ICON = (7, 8.2, 18, 2.6)

tsx = f'''/**
 * Vigil's logo: the wordmark "vigil" with one bar in the accent across both i's (the Horizon mark), and its icon, the v
 * under the same bar. Outlined from Mona Sans at weight 650 by scripts/brand (outline.py, then build.py), so it needs no font. The
 * letters wear the colour of the text around them, the bar the accent (`--mark`).
 */
// i18n-ignore: an SVG path
const LETTERS =
  '{wm["letters"]}';

/** The wordmark. Its height sets its size (`className="h-5"`); the width follows. */
export function VigilWordmark({{ className }}: {{ className?: string }}) {{
  return (
    <svg viewBox="{VB_WM}" fill="none" role="img" aria-label="Vigil" className={{className}}>
      <path fill="currentColor" d={{LETTERS}} />
      <rect x="{r(bx)}" y="{r(by)}" width="{r(bw)}" height="{r(bh)}" fill="var(--mark)" />
    </svg>
  );
}}

// i18n-ignore: an SVG path
const V = '{V_PATH}';

/** The icon's glyph, the v under the bar, on a 32 grid with no tile: where the mark stands alone (a not-found page). */
export function VigilMark({{ className }}: {{ className?: string }}) {{
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={{className}}>
      <path fill="currentColor" transform="{V_T}" d={{V}} />
      <rect x="{BAR_ICON[0]}" y="{BAR_ICON[1]}" width="{BAR_ICON[2]}" height="{BAR_ICON[3]}" fill="var(--mark)" />
    </svg>
  );
}}
'''

LIGHT_MARK, DARK_MARK = "#6e4ff0", "#b49cff"
# the favicon: an ink tile with a white v and the accent bar; on a dark browser the tile turns light
fav = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>.t{fill:#16161a}.v{fill:#fff}.b{fill:' + DARK_MARK +
       '}@media (prefers-color-scheme:dark){.t{fill:#f2f2f5}.v{fill:#16161a}.b{fill:' + LIGHT_MARK + '}}</style>'
       f'<rect class="t" width="32" height="32" rx="7.5"/><path class="v" transform="{V_T}" d="{V_PATH}"/>'
       f'<rect class="b" x="{BAR_ICON[0]}" y="{BAR_ICON[1]}" width="{BAR_ICON[2]}" height="{BAR_ICON[3]}"/></svg>')
# Android crops the maskable tile. Keep its glyph inside the central safe zone.
tile = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#16161a"/>'
glyph = (f'<path fill="#fff" transform="{V_T}" d="{V_PATH}"/>'
         f'<rect x="{BAR_ICON[0]}" y="{BAR_ICON[1]}" width="{BAR_ICON[2]}" height="{BAR_ICON[3]}" fill="{DARK_MARK}"/>')
square = f'{tile}{glyph}</svg>'
maskable = f'{tile}<g transform="translate(16 16) scale(0.72) translate(-16 -16)">{glyph}</g></svg>'

def wordmark(ink, bar, attrs):
    return (
        f'<svg {attrs} viewBox="{VB_WM}"><path fill="{ink}" d="{wm["letters"]}"/>'
        f'<rect x="{r(bx)}" y="{r(by)}" width="{r(bw)}" height="{r(bh)}" fill="{bar}"/></svg>')


wordmarks = {}
for name, ink, bar in (("wordmark-light.svg", "#16161a", LIGHT_MARK), ("wordmark-dark.svg", "#f2f2f5", DARK_MARK)):
    wordmarks[name] = wordmark(ink, bar, 'xmlns="http://www.w3.org/2000/svg"') + "\n"
print(json.dumps(dict(component=tsx, favicon=fav + "\n", square=square, maskable=maskable, wordmarks=wordmarks)))

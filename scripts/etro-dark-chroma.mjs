#!/usr/bin/env node
/**
 * Vigil's colour pairs, drawn more saturated in the dark theme (the palette is meant to be vivid and
 * saturated by night). Etro draws a pair's dark choice (`--mark`) at a lightness of 0.80 to 0.83, where sRGB holds little chroma
 * for violet, red and blue, so they read pastel. To keep them vivid, this tries each choice at every
 * lightness from 0.76 (LIGHTNESS; never lower) up to Etro's own and draws it where it holds the most chroma that passes,
 * keeping its hue; then it raises its chroma, and the activity's (`--signal`, at Etro's lightness), as far as Etro's own
 * proofs allow, read from Etro's token source (packages/tokens/src, read-only):
 *
 *   - the whole contrast contract in the dark theme (contrast.ts `measureTheme`, as a browser draws it, in sRGB),
 *     the button's label on the fill (`--mark-foreground` on `--mark`) among it, each ratio 0.02 above its floor;
 *   - the status floor (a touch stays ΔE 5 from every status colour) and the colour-vision floor (the two touches stay
 *     as far apart under protanopia and deuteranopia as Etro's own), as palettes.ts `checkPalette` holds a pair;
 *   - for a display-p3 screen, the mark's text pairs again from the colour's own luminance (CIE Y).
 *
 * Each pair gets an sRGB value (at most sRGB's edge) and, on a wide-gamut screen (`@media (color-gamut: p3)`), a P3 one
 * (at most P3's edge): an sRGB screen never has to map a colour it cannot show. The tokens Etro derives from the mark
 * (ring, sidebar ring, selection tint, wash, line, edge) are derived the same way. The light theme, high contrast and the
 * charts stay Etro's. The result is written to packages/web/src/styles/vivid-dark.css.
 *
 *   node scripts/etro-dark-chroma.mjs             write the stylesheet and print the table
 *   node scripts/etro-dark-chroma.mjs --check     exit 1 when the stylesheet differs from what it would write
 *
 * It reads Etro's own source, so it needs a checkout of Etro with its dependencies installed: ETRO_ROOT, else the
 * checkout etro.json's `registry` names when that is a folder (`<checkout>/apps/www/public/r`). Without one, --check
 * passes and a write stops. The pairs are theme.ts `HUES`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'packages/web/src/styles/vivid-dark.css');
const check = process.argv.includes('--check');
/** the lowest lightness a choice may take in the dark theme (Etro's is 0.80 to 0.83) */
const LIGHTNESS = 0.76;
const registry = JSON.parse(readFileSync(join(ROOT, 'packages/web/etro.json'), 'utf8')).registry ?? '';
const ETRO = process.env.ETRO_ROOT ?? (/^https?:/.test(registry) ? '' : resolve(registry.replace(/^~/, homedir()), '../../../..'));
const TOKENS = join(ETRO, 'packages/tokens/src');
if (!existsSync(join(TOKENS, 'contrast.ts'))) {
  console.error(`etro-dark-chroma: no Etro checkout${ETRO ? ` at ${ETRO}` : ''} (set ETRO_ROOT)`);
  process.exit(check ? 0 : 1);
}
const load = (f) => import(pathToFileURL(join(TOKENS, f)).href);
const { converter, displayable } = await import(pathToFileURL(join(ETRO, 'node_modules/culori/src/index.js')).href);
const { themes, touchDerived, toCss } = await load('color.ts');
const { measureTheme } = await load('contrast.ts');
const { PALETTE_TABLE } = await load('palette-table.ts');
const { apartUnderCvd, buildPair, LEVEL, nearestStatus, PALETTE_FLOORS, visionFloor } = await load('pair-core.ts');

const PAIRS = [
  ...readFileSync(join(ROOT, 'packages/web/src/theme.ts'), 'utf8')
    .match(/const HUES = \{([\s\S]*?)\}/)[1]
    .matchAll(/(\w+):/g),
].map((m) => m[1]);

const toP3 = converter('p3');
const toXyz = converter('xyz65');
const inP3 = (c) => {
  const p = toP3(c);
  return [p.r, p.g, p.b].every((v) => v >= -1e-6 && v <= 1 + 1e-6);
};
/** the most chroma a gamut holds at a lightness and hue */
function edge(l, h, inside) {
  let lo = 0;
  let hi = 0.5;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (inside({ mode: 'oklch', l, c: m, h })) lo = m;
    else hi = m;
  }
  return lo;
}
const Y = (c) => Math.max(0, toXyz({ ...c, alpha: undefined }).y);
/** WCAG's ratio from the colour's own luminance: a P3 colour measured as a P3 screen shows it */
const trueRatio = (a, b) => (Math.max(Y(a), Y(b)) + 0.05) / (Math.min(Y(a), Y(b)) + 0.05);

/** a pair's dark tokens, its mark and signal at the chroma given (not pulled into sRGB), the rest derived as Etro does */
function darkTokens(p, c, ca) {
  const mark = { mode: 'oklch', l: p.l, c, h: p.h };
  const selected = { ...mark, alpha: LEVEL.selectedAlpha.dark };
  return {
    ...buildPair('dark', p),
    mark,
    ring: mark,
    'sidebar-ring': mark,
    selected,
    signal: { mode: 'oklch', l: p.la, c: ca, h: p.ha },
    ...touchDerived({ mark, selected, 'border-strong': themes.dark['border-strong'] }, LEVEL.washAlpha.dark, LEVEL.lineAlpha.dark),
  };
}
/** everything Etro holds a pair to in the dark theme, and the mark's text pairs on a P3 screen */
/**
 * How far above a contrast floor a value must sit: Etro measures the colours as drawn (rounded to 8-bit sRGB), so a
 * ratio on the floor (4.50 one step, 4.49 the next) passes only on rounding, and a screen can draw it the other way. A
 * row Etro's own pair already has nearer its floor (Cobalt's destructive words on the menu highlight at 4.50) is held to
 * Etro's own ratio instead: never worse than Etro.
 */
const MARGIN = 0.02;
const rowKey = (r) => `${r.fg}|${r.bg}|${r.tint ?? ''}`;
/** Etro's own ratios for a pair in the dark theme, by row */
const etroRatios = new Map();
function enough(p, r) {
  if (!etroRatios.has(p.h)) etroRatios.set(p.h, new Map());
  return r.pass && r.ratio >= Math.min(r.min + MARGIN, etroRatios.get(p.h).get(rowKey(r)) ?? Infinity);
}
function passes(p, c, ca) {
  const t = darkTokens(p, c, ca);
  const contract = measureTheme('dark', { ...themes.dark, ...t }).every((r) => enough(p, r));
  const status = Math.min(nearestStatus(t.mark, 'dark').d, nearestStatus(t.signal, 'dark').d) >= PALETTE_FLOORS.status[0];
  const vision = apartUnderCvd(t.mark, t.signal) >= visionFloor(false) - 1e-9;
  const p3 =
    trueRatio(t['mark-foreground'], t.mark) >= 4.5 + MARGIN &&
    ['background', 'card', 'popover'].every((s) => trueRatio(t.mark, themes.dark[s]) >= 4.5 + MARGIN) &&
    trueRatio(t.signal, themes.dark.background) >= 3 + MARGIN;
  return contract && status && vision && p3;
}
/**
 * The most chroma from `from` up to `to` that passes, in steps of 0.001, searched from the top, or null for none. The
 * passing chroma need not be one run: a choice near a status colour (Jade by success's green) can fail the status floor
 * on its way out and clear it again further on.
 */
function most(from, to, ok) {
  const steps = Math.floor((to - from) / 0.001 + 1e-6);
  for (let i = steps; i >= 0; i--) {
    const c = +(from + i * 0.001).toFixed(4);
    if (ok(c)) return c;
  }
  return null;
}
/** what a pair fails at these numbers, in words (the table's last column) */
function fails(p, c, ca) {
  const t = darkTokens(p, c, ca);
  const out = measureTheme('dark', { ...themes.dark, ...t })
    .filter((r) => !enough(p, r))
    .map((r) => `${r.fg} on ${r.bg} ${r.ratio.toFixed(2)}:1`);
  for (const k of ['mark', 'signal']) {
    const s = nearestStatus(t[k], 'dark');
    if (s.d < PALETTE_FLOORS.status[0]) out.push(`${k} ${s.d.toFixed(1)} from ${s.to}`);
  }
  const apart = apartUnderCvd(t.mark, t.signal);
  if (apart < visionFloor(false) - 1e-9) out.push(`touches ${apart.toFixed(1)} apart under colour blindness`);
  return out.length ? out.join(', ') : 'the mark on the ground, as a P3 screen shows it';
}

const rows = PAIRS.map((id) => {
  const etro = PALETTE_TABLE[id].params.dark;
  const drawn = buildPair('dark', etro);
  etroRatios.set(etro.h, new Map(measureTheme('dark', { ...themes.dark, ...drawn }).map((r) => [rowKey(r), r.ratio])));
  const now = { l: etro.l, c: +drawn.mark.c.toFixed(3), ca: +drawn.signal.c.toFixed(3) };
  // the choice's lightness: of every one from LIGHTNESS up to Etro's own (in steps of 0.005) where the choice passes at
  // Etro's chroma or more within sRGB, the one that holds the most chroma (the lower on a tie). The floor is the lowest
  // that passes; its reason is what fails just below it
  const tried = [];
  let floor = '';
  for (let l = Math.min(LIGHTNESS, etro.l); l <= etro.l + 1e-9; l += 0.005) {
    const q = { ...etro, l: +l.toFixed(3) };
    const top = edge(q.l, q.h, displayable);
    const c = most(Math.min(now.c, top), top, (c) => passes(q, c, now.ca));
    if (c !== null) tried.push({ q, c });
    else if (!tried.length)
      floor = `fails below ${(q.l + 0.005).toFixed(3)} (at ${q.l.toFixed(3)}: ${fails(q, Math.max(now.c, top), now.ca)})`;
  }
  if (!tried.length) throw new Error(`${id}: no lightness from ${LIGHTNESS} up passes`);
  const peak = tried.reduce((a, b) => (b.c > a.c + 1e-9 ? b : a));
  const p = peak.q;
  const at = (l) => tried.find((x) => Math.abs(x.q.l - l) < 1e-6)?.c;
  const why = [
    floor,
    `the most sRGB chroma of L ${tried[0].q.l.toFixed(3)} to ${etro.l.toFixed(3)} (at ${LIGHTNESS}: ${at(LIGHTNESS)?.toFixed(3) ?? 'fails'}; at Etro's: ${at(etro.l)?.toFixed(3) ?? 'fails'})`,
  ]
    .filter(Boolean)
    .join('; ');
  const gamut = {
    srgb: +edge(p.l, p.h, displayable).toFixed(3),
    p3: +edge(p.l, p.h, inP3).toFixed(3),
    srgbA: +edge(p.la, p.ha, displayable).toFixed(3),
    p3A: +edge(p.la, p.ha, inP3).toFixed(3),
  };
  // the mark first, the signal as Etro has it; then the signal with that mark; each screen's own, at most its edge
  // from Etro's chroma, or sRGB's edge where that is lower (as the lightness was chosen)
  const from = Math.min(now.c, gamut.srgb);
  const p3 = { c: most(from, gamut.p3, (c) => passes(p, c, now.ca)) };
  p3.ca = most(now.ca, gamut.p3A, (ca) => passes(p, p3.c, ca)) ?? now.ca;
  const srgb = { c: most(from, Math.min(p3.c, gamut.srgb), (c) => passes(p, c, now.ca)) };
  srgb.ca = most(now.ca, Math.min(p3.ca, gamut.srgbA), (ca) => passes(p, srgb.c, ca)) ?? now.ca;
  if (!passes(p, p3.c, p3.ca) || !passes(p, srgb.c, srgb.ca)) throw new Error(`${id}: the chosen chroma does not pass`);
  // what stops the mark's chroma on each screen: its gamut's edge, or the check the next step fails
  const stop = (c, top, ca) => (c + 0.001 > top ? 'the gamut' : fails(p, c + 0.001, ca));
  return { id, p, now, gamut, srgb, p3, why, stop: { srgb: stop(srgb.c, gamut.srgb, now.ca), p3: stop(p3.c, gamut.p3, now.ca) } };
});

const block = (selector, p, c, ca) => {
  const t = darkTokens(p, c, ca);
  const v = (k) => toCss(t[k]);
  return [
    `${selector} {`,
    ...['mark', 'ring', 'sidebar-ring', 'selected', 'mark-wash', 'mark-line', 'mark-edge', 'signal'].map((k) => `  --${k}: ${v(k)};`),
    '}',
  ];
};
const sel = (id) => `:root.dark[data-palette='${id}'],\n.dark [data-palette='${id}']`;
const prettier = await import('prettier');
const css = await prettier.format(
  [
    "/* Written by scripts/etro-dark-chroma.mjs from Etro's token source: do not edit. Vigil's colour pairs in the dark",
    " * theme: their choice (--mark) at the lightness from 0.76 up to Etro's where it holds the most chroma, and it and",
    " * their activity (--signal) at the most chroma Etro's contrast contract and its status and colour-vision floors",
    ' * allow: an sRGB value, and a P3 one for a wide-gamut screen. The light theme, high contrast and the charts are',
    " * Etro's own. */",
    '',
    ...rows.flatMap((r) => [...block(sel(r.id), r.p, r.srgb.c, r.srgb.ca), '']),
    '@media (color-gamut: p3) {',
    ...rows.flatMap((r) => [...block(sel(r.id), r.p, r.p3.c, r.p3.ca), ''].map((l) => (l ? `  ${l}` : l))),
    '}',
    '',
  ].join('\n'),
  { ...(await prettier.resolveConfig(OUT)), filepath: OUT },
);

// the table docs/DESIGN_SYSTEM.md › Colour quotes: lightness, the mark's chroma on each screen, the signal's, and what stops each
console.log("| Pair | L (Etro's) | Why that L | Mark C sRGB / P3 (Etro's) | Signal C sRGB / P3 (Etro's) | What stops the chroma |");
console.log('|---|---|---|---|---|---|');
for (const r of rows)
  console.log(
    `| ${r.id} | ${r.p.l.toFixed(3)} (${r.now.l}) | ${r.why} | ${r.srgb.c.toFixed(3)} / ${r.p3.c.toFixed(3)} (${r.now.c.toFixed(3)}) | ${r.srgb.ca.toFixed(3)} / ${r.p3.ca.toFixed(3)} (${r.now.ca.toFixed(3)}) | sRGB: ${r.stop.srgb}; P3: ${r.stop.p3} |`,
  );
if (check) {
  const had = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (had !== css) {
    console.error('etro-dark-chroma: packages/web/src/styles/vivid-dark.css is not what the script writes: run it');
    process.exit(1);
  }
  console.log('etro-dark-chroma: vivid-dark.css is current');
} else {
  writeFileSync(OUT, css);
  console.log(`etro-dark-chroma: wrote ${OUT.slice(ROOT.length + 1)}`);
}

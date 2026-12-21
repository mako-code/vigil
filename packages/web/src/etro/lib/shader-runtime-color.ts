/**
 * Etro's colors for a shader. Tokens are written in OKLCH, so they are read as the browser computes them and turned
 * into linear RGB by arithmetic, with no 8-bit step in between. A shader mixes in linear light or in OKLab and
 * encodes once, on its way out.
 */

export type Rgb = readonly [number, number, number];
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
type Rgba = readonly [number, number, number, number];

const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** OKLab to linear sRGB. */
export function oklabToLinear(L: number, a: number, b: number): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** Linear sRGB to OKLab. */
export function linearToOklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** Two linear colors mixed in OKLab, the way a shader's `sh_mix` does. */
export function mixOklab(a: Rgb, b: Rgb, t: number): Rgb {
  const x = linearToOklab(a);
  const y = linearToOklab(b);
  return oklabToLinear(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

/** A linear color as a CSS color, for a fallback drawn without WebGL. */
export function toCss(c: Rgb): string {
  const [r, g, b] = c.map((v) => Math.round(clamp01(encode(clamp01(v))) * 255)) as [number, number, number];
  return `rgb(${r} ${g} ${b})`;
}

/** CIE Lab (D50), as a production build's minifier rewrites every OKLCH token, to linear sRGB. */
export function labToLinear(L: number, a: number, b: number): Rgb {
  const e = 216 / 24389;
  const k = 24389 / 27;
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const x = (fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k) * 0.9642956764295677;
  const y = L > k * e ? fy ** 3 : L / k;
  const z = (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k) * 0.8251046025104602;
  // D50 to D65 by Bradford, then to linear sRGB, as CSS Color 4 gives them.
  const X = 0.9554734527042182 * x - 0.023098536874261423 * y + 0.0632593086610217 * z;
  const Y = -0.028369706963208136 * x + 1.0099954580058226 * y + 0.021041398966943008 * z;
  const Z = 0.012314001688319899 * x - 0.020507696433477912 * y + 1.3303659366080753 * z;
  return [3.2409699419045226 * X - 1.537383177570094 * Y - 0.4986107602930034 * Z, -0.9692436362808796 * X + 1.8759675015077202 * Y + 0.04155505740717559 * Z, 0.05563007969699366 * X - 0.20397695888897652 * Y + 1.0569715142428786 * Z];
}

const P3_TO_SRGB = [1.2249401762, -0.2249401762, 0, -0.0420569547, 1.0420569547, 0, -0.0196375546, -0.0786360456, 1.0982736002] as const;

/**
 * A computed CSS color as linear sRGB with alpha. Chrome, Safari and Firefox keep the color space a token was
 * written in, so an OKLCH token arrives as `oklch(…)` and a `color-mix` as `oklab(…)` or `color(srgb …)`. A
 * production build's minifier rewrites every OKLCH token as CIE `lab(…)`, so that is what a built page reports, and
 * it is read here by arithmetic too, as are `lch(…)` and `color(display-p3 …)`. Any other form gives null, so the
 * caller reads it through a canvas and never falls back to gray.
 */
export function parseColor(css: string): Rgba | null {
  const m = /^\s*(oklch|oklab|lab|lch|rgba?|color)\(\s*(.*)\)\s*$/i.exec(css);
  if (!m) return null;
  const kind = m[1]!.toLowerCase();
  let body = m[2]!;
  let space = "";
  if (kind === "color") {
    const s = /^([a-z0-9-]+)\s+(.*)$/i.exec(body);
    if (!s) return null;
    space = s[1]!.toLowerCase();
    body = s[2]!;
  }
  const [main, slash] = body.split("/");
  const parts = main!.split(/[\s,]+/).filter(Boolean);
  const num = (token: string | undefined, percentOf: number) => {
    if (!token || token === "none") return 0;
    const v = parseFloat(token);
    if (!Number.isFinite(v)) return 0;
    return token.endsWith("%") ? (v / 100) * percentOf : v;
  };
  let alpha = slash !== undefined ? num(slash.trim(), 1) : 1;
  if (slash === undefined && parts.length === 4) alpha = num(parts[3], 1);
  if (kind === "oklch") {
    const L = num(parts[0], 1);
    const C = num(parts[1], 0.4);
    const h = (num(parts[2], 360) * Math.PI) / 180;
    return [...oklabToLinear(L, C * Math.cos(h), C * Math.sin(h)), alpha];
  }
  if (kind === "oklab") return [...oklabToLinear(num(parts[0], 1), num(parts[1], 0.4), num(parts[2], 0.4)), alpha];
  if (kind === "lab") return [...labToLinear(num(parts[0], 100), num(parts[1], 125), num(parts[2], 125)), alpha];
  if (kind === "lch") {
    const C = num(parts[1], 150);
    const h = (num(parts[2], 360) * Math.PI) / 180;
    return [...labToLinear(num(parts[0], 100), C * Math.cos(h), C * Math.sin(h)), alpha];
  }
  if (kind === "rgb" || kind === "rgba") return [decode(num(parts[0], 255) / 255), decode(num(parts[1], 255) / 255), decode(num(parts[2], 255) / 255), alpha];
  const c = [num(parts[0], 1), num(parts[1], 1), num(parts[2], 1)] as const;
  if (space === "srgb") return [decode(c[0]), decode(c[1]), decode(c[2]), alpha];
  if (space === "srgb-linear") return [c[0], c[1], c[2], alpha];
  if (space === "display-p3") {
    const [r, g, b] = [decode(c[0]), decode(c[1]), decode(c[2])];
    const M = P3_TO_SRGB;
    return [M[0] * r + M[1] * g + M[2] * b, M[3] * r + M[4] * g + M[5] * b, M[6] * r + M[7] * g + M[8] * b, alpha];
  }
  return null;
}

let probe: CanvasRenderingContext2D | null = null;

/** Any other CSS color, read through a one-pixel canvas. Eight bits a channel, so it is the last resort. */
function rasterColor(css: string): Rgba {
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!probe || !css) return [0, 0, 0, 0];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "rgba(0,0,0,0)";
  probe.fillStyle = css;
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  const a = d[3]! / 255;
  return a ? [decode(d[0]! / 255 / a), decode(d[1]! / 255 / a), decode(d[2]! / 255 / a), a] : [0, 0, 0, 0];
}

/** A color with alpha laid over a ground, the way the browser lays it: in encoded sRGB, not in linear light. */
function over(c: Rgba, ground: Rgb): Rgb {
  if (c[3] >= 1) return [c[0], c[1], c[2]];
  const mix = (i: 0 | 1 | 2) => decode(encode(clamp01(ground[i])) * (1 - c[3]) + encode(clamp01(c[i])) * c[3]);
  return [mix(0), mix(1), mix(2)];
}

// ---------------------------------------------------------------- the theme

export type Ground = "page" | "card" | "muted";

/** The colors a shader draws in, as linear RGB, read where its element sits. */
export type Theme = {
  /** `--background`, `--card` and `--muted`: what a surface sits on. */
  page: Rgb;
  card: Rgb;
  muted: Rgb;
  /** `--foreground`. */
  ink: Rgb;
  /** `--muted-foreground`. */
  quiet: Rgb;
  /** `--border` as drawn on the card, and `--border-strong`. */
  line: Rgb;
  edge: Rgb;
  /** The color pair: `--mark` is what you chose, `--signal` is the system at work. */
  mark: Rgb;
  signal: Rgb;
  warn: Rgb;
  danger: Rgb;
  ok: Rgb;
  /** Light marks on a dark ground. */
  dark: boolean;
  /** The system or the app asks for more contrast. */
  strong: boolean;
};

const TOKENS = ["--background", "--card", "--muted", "--foreground", "--muted-foreground", "--border", "--border-strong", "--mark", "--signal", "--warning", "--destructive", "--success"] as const;

let epoch = 0;
const listeners = new Set<() => void>();
let watching = false;
const cache = new WeakMap<Element, { epoch: number; theme: Theme }>();

function bump() {
  epoch++;
  for (const l of listeners) l();
}

/**
 * Forgets the colors read so far and tells every watcher, for code that has just changed the theme itself and reads
 * it back in the same task, before the page's own observers have heard of it.
 */
export function refreshTheme() {
  bump();
}

/**
 * Calls back when the theme, the contrast mode or the color pair changes. The pair is set with `data-palette` on
 * any element, so that attribute is watched through the whole page; the rest are set on the root.
 */
export function watchTheme(callback: () => void): () => void {
  listeners.add(callback);
  if (!watching) {
    watching = true;
    new MutationObserver(bump).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-contrast", "data-theme"] });
    new MutationObserver(bump).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["data-palette"] });
    window.matchMedia("(prefers-contrast: more)").addEventListener("change", bump);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", bump);
  }
  return () => void listeners.delete(callback);
}

/**
 * The theme where `el` sits. Colors are read once for each scope (the nearest element that sets a pair or a theme,
 * or the page) and kept until something changes, so a list of fifty surfaces costs one read.
 */
export function readTheme(el: Element): Theme {
  const scope = el.closest("[data-palette], .dark, [data-theme]") ?? document.documentElement;
  const hit = cache.get(scope);
  if (hit && hit.epoch === epoch) return hit.theme;
  const span = document.createElement("span");
  span.style.display = "none";
  // The page's colors are read from a probe in <body>, which inherits them from <html>. A child added to <html> itself
  // restyled the whole page, once as it went in and again as it came out: 24 to 46 ms at 4x on the home page, twice
  // inside a theme switch's tap. Added to <body> it restyles the probe alone.
  (scope === document.documentElement ? (document.body ?? scope) : scope).appendChild(span);
  const read = (token: string): Rgba => {
    span.style.color = "";
    span.style.color = `var(${token})`;
    const css = getComputedStyle(span).color;
    return parseColor(css) ?? rasterColor(css);
  };
  const [page, card, muted, ink, quiet, line, edge, mark, signal, warn, danger, ok] = TOKENS.map(read) as [Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba, Rgba];
  span.remove();
  const solid = (c: Rgba, ground: Rgb): Rgb => over(c, ground);
  const p = solid(page, [1, 1, 1]);
  const c = solid(card, p);
  const theme: Theme = {
    page: p,
    card: c,
    muted: solid(muted, p),
    ink: solid(ink, c),
    quiet: solid(quiet, c),
    line: solid(line, c),
    edge: solid(edge, c),
    mark: solid(mark, c),
    signal: solid(signal, c),
    warn: solid(warn, c),
    danger: solid(danger, c),
    ok: solid(ok, c),
    dark: 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2] < 0.18,
    strong: document.documentElement.getAttribute("data-contrast") === "more" || window.matchMedia("(prefers-contrast: more)").matches,
  };
  cache.set(scope, { epoch, theme });
  return theme;
}

/**
 * The night sky's geometry, computed once: a plain star chart's plate (three declination circles, eight hour
 * spokes, the ecliptic, the edge) and a seeded field of stars, in CSS px about the pole, which sits just off the
 * page pane's upper right so the chart's busy centre never sits on a page.
 */

/** a seeded random (mulberry32): the same sky on every load */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a stable number from a string (FNV-1a) */
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const R = 780; // the plate's edge
export const PX = 60; // the pole: right of the card's corner…
export const PY = -100; // …and above it
const R_SKY = R - 10; // the spokes end here
const R_FIELD = R - 24; // the stars end here

const rad = (d: number) => (d * Math.PI) / 180;
/** one decimal is plenty for a path, and keeps the markup small */
export const f = (n: number) => Math.round(n * 10) / 10;

/** stereographic radius of a declination (wider toward the edge, as on a planisphere), down to −40° */
const K = R_SKY / Math.tan(rad((90 + 40) / 2));
export const decR = (dec: number) => K * Math.tan(rad((90 - dec) / 2));

/** hour spokes from an inner declination out to the sky's edge, one every `every` hours */
export function spokes(every: number, fromDec: number) {
  let d = '';
  const r0 = decR(fromDec);
  for (let h = 0; h < 24; h += every) {
    const a = rad(h * 15);
    d += `M${f(Math.cos(a) * r0)} ${f(Math.sin(a) * r0)}L${f(Math.cos(a) * R_SKY)} ${f(Math.sin(a) * R_SKY)}`;
  }
  return d;
}

/** the ecliptic, tilted 23.4°: in this projection a circle off the pole, through +23.4° at 6h and −23.4° at 18h */
const ECL_IN = decR(23.44);
const ECL_OUT = decR(-23.44);
export const ecliptic = { cy: f(-(ECL_OUT - ECL_IN) / 2), r: f((ECL_OUT + ECL_IN) / 2) };

/** star diameters (px) by magnitude, brightest first */
export const MAGS = [2.3, 2.1, 1.6, 1.25, 0.95, 0.7];
/** which depth each magnitude lies in: 0 far (the faintest), 1 mid, 2 near (the brightest) */
export const DEPTH_OF_MAG = [2, 2, 2, 1, 1, 0];

/** a star that breathes: where, how large, and its own slow rhythm (in seconds) */
interface Breather {
  x: number;
  y: number;
  d: number;
  dur: number;
  delay: number;
}

/**
 * The field: 900 seeded stars in six magnitudes. Each magnitude is one path of round-capped zero-length strokes
 * (a point each), so the whole sky is six paths. Up to 16 mid-bright stars away from the pole are kept apart to
 * breathe, each on its own rhythm.
 */
export const field = (() => {
  const r = rng(hash('vigil:starchart'));
  const paths = MAGS.map(() => '');
  const breathe: Breather[] = [];
  for (let i = 0; i < 900; i++) {
    const rr = Math.sqrt(r()) * R_FIELD;
    const a = r() * Math.PI * 2;
    const u = r();
    const m = u < 0.012 ? 0 : u < 0.035 ? 1 : u < 0.09 ? 2 : u < 0.2 ? 3 : u < 0.45 ? 4 : 5;
    const x = f(Math.cos(a) * rr);
    const y = f(Math.sin(a) * rr);
    if (m >= 1 && m <= 3 && breathe.length < 16 && rr > 260 && r() < 0.4) {
      breathe.push({ x, y, d: MAGS[m] ?? 1.6, dur: 6 + r() * 7, delay: -r() * 13 });
      continue;
    }
    paths[m] += `M${x} ${y}h0`;
  }
  return { paths, breathe };
})();

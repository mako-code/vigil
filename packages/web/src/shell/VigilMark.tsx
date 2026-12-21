/**
 * Vigil's logo: the wordmark "vigil" with one bar in the accent across both i's (the Horizon mark), and its icon, the v
 * under the same bar. Outlined from Mona Sans at weight 650 by scripts/brand (outline.py, then build.py), so it needs no font. The
 * letters wear the colour of the text around them, the bar the accent (`--mark`).
 */
// i18n-ignore: an SVG path
const LETTERS =
  'M19.82 0 1.44 -53.44H16.05L24.66 -22.73L28.03 -10.43H28.56L31.93 -22.73L40.54 -53.44H55.21L36.83 0Z M60.21 0V-53.44H73.81V0Z M105.56 17.7Q98.69 17.7 93.69 15.71Q88.69 13.73 85.8 10.12Q82.91 6.51 82.46 1.66H95.58Q95.92 3.54 97.28 4.97Q98.64 6.41 100.82 7.19Q102.99 7.97 105.88 7.97Q110.46 7.97 113.25 6.67Q116.03 5.37 117.27 2.83Q118.52 0.29 118.52 -3.46V-11.84H117.87Q116.29 -7.62 111.99 -4.98Q107.68 -2.33 101.8 -2.33Q97.14 -2.33 93.32 -4.1Q89.5 -5.86 86.73 -9.21Q83.96 -12.56 82.46 -17.38Q80.96 -22.19 80.96 -28.35Q80.96 -36.54 83.58 -42.39Q86.2 -48.24 90.9 -51.34Q95.6 -54.44 101.8 -54.44Q107.42 -54.44 111.79 -51.92Q116.16 -49.41 117.87 -44.96H118.62L119.01 -53.44H132.12V-6.04Q132.12 2.56 128.86 7.8Q125.6 13.04 119.64 15.37Q113.68 17.7 105.56 17.7ZM106.81 -13.38Q110.65 -13.38 113.24 -15.05Q115.83 -16.72 117.14 -19.56Q118.46 -22.4 118.46 -25.89V-30.89Q118.46 -34.56 117.08 -37.39Q115.7 -40.21 113.16 -41.81Q110.62 -43.42 107.14 -43.42Q103.09 -43.42 100.35 -41.57Q97.62 -39.73 96.24 -36.34Q94.86 -32.94 94.86 -28.35Q94.86 -23.79 96.18 -20.43Q97.49 -17.07 100.16 -15.23Q102.83 -13.38 106.81 -13.38Z M142.11 0V-53.44H155.71V0Z M165.71 0V-72.9H179.31V0Z';

/** The wordmark. Its height sets its size (`className="h-5"`); the width follows. */
export function VigilWordmark({ className }: { className?: string }) {
  return (
    <svg viewBox="1.44 -76.3 177.86 94" fill="none" role="img" aria-label="Vigil" className={className}>
      <path fill="currentColor" d={LETTERS} />
      <rect x="60.21" y="-76.3" width="95.5" height="10.88" fill="var(--mark)" />
    </svg>
  );
}

// i18n-ignore: an SVG path
const V = 'M19.82 0 1.44 -53.44H16.05L24.66 -22.73L28.03 -10.43H28.56L31.93 -22.73L40.54 -53.44H55.21L36.83 0Z';

/** The icon's glyph, the v under the bar, on a 32 grid with no tile: where the mark stands alone (a not-found page). */
export function VigilMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <path fill="currentColor" transform="translate(10.62 24.2) scale(0.19)" d={V} />
      <rect x="7" y="8.2" width="18" height="2.6" fill="var(--mark)" />
    </svg>
  );
}

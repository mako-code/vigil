// Vigil's motion stays one system: Etro's (its items move on their own, on its tokens), plus the few motions of Vigil's
// own in styles/motion.css (docs/DESIGN_SYSTEM.md › Motion). This checks the web app's source and exits 1 on anything that
// would start a second one:
//   - a duration or a curve written out (120ms, .3s, ease-out, cubic-bezier(…), linear(…)) in a transition or an
//     animation, in CSS or in a style object, instead of Etro's tokens (--etro-dur-<name>, --etro-spring-<name>). A loop
//     that turns at an even pace (an `infinite` animation of the motion file's keyframes) may be `linear`;
//   - el.animate() with a figure for its duration, delay or easing (read the token: getComputedStyle(…)
//     .getPropertyValue('--etro-dur-present'), or Etro's lib/motion springFor);
//   - a @keyframes of our own outside the motion file (styles/motion.css).
// Dialogs grow from what opened them by themselves (Etro's dialog, alert-dialog and popover), and src/etro is Etro's
// own, on its own tokens: it is not checked here.
//   node scripts/motion-lint.mjs            the whole app
//   node scripts/motion-lint.mjs <file>…    just these files (paths from the repo root)
// A line can be let off with a comment on it or the line before: `motion-lint: allow <why>`.
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'packages/web/src');
/**
 * The files that are motion: they may hold keyframes and loops on `linear`. A redesign with its own motion system
 * names its own here; every other rule holds for any design.
 */
const MOTION_FILES = new Set([
  // the page's arrival, a tab's body, the row-to-page morph (lib/router)
  'packages/web/src/styles/motion.css',
  // the night sky: its turn, its breathing stars (components/sky/StarChart.tsx), Vigil's artistic moment
  'packages/web/src/components/sky/sky.css',
]);
const SKIP = [/^packages\/web\/src\/lab\//, /^packages\/web\/src\/etro\//];

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(css|tsx?)$/.test(n) ? [p] : [];
  });
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const files = (args.length ? args.map((a) => join(root, a)) : walk(src))
  .map((p) => relative(root, p))
  .filter((f) => !SKIP.some((r) => r.test(f)));

const findings = [];
const say = (file, line, rule, text) => findings.push({ file, line, rule, text: text.trim().slice(0, 140) });
const allowed = (lines, i) => /motion-lint: allow/.test(lines[i] ?? '') || /motion-lint: allow/.test(lines[i - 1] ?? '');

const RAW_TIME = /(?<![\w-])(\d*\.?\d+)(ms|s)\b/g;
const RAW_CURVE = /cubic-bezier\(|linear\(|steps\(|(?<![\w-])(ease|ease-in|ease-out|ease-in-out|linear)(?![\w-])/;
/** what is left of a value once var(--token, fallback) is taken out (a fallback is still a figure written out) */
const bare = (v) => {
  let out = v;
  for (let i = 0; i < 4; i++) out = out.replace(/var\(--[\w-]+\)/g, ' ').replace(/calc\(([^()]*)\)/g, ' $1 ');
  return out;
};
const rawTimeIn = (v) => [...bare(v).matchAll(RAW_TIME)].some((m) => Number(m[1]) !== 0);

/** the keyframes the motion files define: a loop on one of them may turn at an even pace */
const HOUSE = new Set(
  [...MOTION_FILES]
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => {
      try {
        return [...readFileSync(join(root, f), 'utf8').matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
      } catch {
        return [];
      }
    }),
);
/** `animation: <a house keyframe> … linear infinite`: a turn at an even pace */
const evenLoop = (prop, value) =>
  /^animation$/.test(prop) &&
  /\binfinite\b/.test(value) &&
  /(?<![\w-])linear(?![\w-])/.test(value) &&
  HOUSE.has(value.trim().split(/\s+/)[0]);

function css(file, text) {
  const motion = MOTION_FILES.has(file);
  const lines = text.split('\n');
  // keyframes
  lines.forEach((l, i) => {
    if (/@keyframes\s/.test(l) && !motion && !allowed(lines, i)) say(file, i + 1, 'keyframes', l);
  });
  // declarations: transition / animation (and their longhands) with figures or curves of their own
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const decl =
    /(^|[;{\s])(transition(?:-duration|-delay|-timing-function)?|animation(?:-duration|-delay|-timing-function)?)\s*:\s*([^;}]*)/g;
  let m;
  while ((m = decl.exec(stripped))) {
    const value = m[3];
    const at = stripped.slice(0, m.index + m[1].length).split('\n').length;
    if (allowed(lines, at - 1)) continue;
    if (/^\s*none\s*$/.test(value)) continue;
    if (rawTimeIn(value)) say(file, at, 'raw-duration', `${m[2]}: ${value}`);
    if (!motion && !evenLoop(m[2], value) && RAW_CURVE.test(bare(value))) say(file, at, 'raw-curve', `${m[2]}: ${value}`);
  }
}

function ts(file, text) {
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    if (allowed(lines, i)) return;
    // el.animate(keyframes, { duration: 300, easing: 'ease-out', delay: 100 })
    if (/\.animate\(/.test(l) && /\b(duration|delay)\s*:\s*\d/.test(l)) say(file, i + 1, 'raw-duration', l);
    if (/\.animate\(/.test(l) && /\beasing\s*:\s*['"`]/.test(l)) say(file, i + 1, 'raw-curve', l);
    // a lucid tween or transition with a figure: { type: 'tween', duration: 0.14 }
    if (/type\s*:\s*['"]tween['"]/.test(l) && /duration\s*:\s*\d/.test(l)) say(file, i + 1, 'raw-duration', l);
    // style objects and inline style strings: transition / animation with figures or curves
    const s = l.match(/['"]?(transition|animation)(-duration|-delay|-timing-function)?['"]?\s*:\s*(['"`])([^'"`]*)\3/);
    if (
      s &&
      !/transition\s*:\s*['"](snappy|smooth|gentle|bouncy|heavy|swift|sheet|arrive|pop|night|flight|keystroke|carriage)['"]/.test(l)
    ) {
      if (rawTimeIn(s[4])) say(file, i + 1, 'raw-duration', l);
      else if (RAW_CURVE.test(bare(s[4]))) say(file, i + 1, 'raw-curve', l);
    }
  });
}

for (const f of files) {
  const text = readFileSync(join(root, f), 'utf8');
  if (f.endsWith('.css')) css(f, text);
  else ts(f, text);
}

const WHY = {
  'raw-duration': "a duration written out: use Etro's tokens (--etro-dur-<name>: fast, base, present, arrive, reveal, settle…)",
  'raw-curve': "a curve written out: use Etro's tokens (--etro-spring-<name>: press, present, arrive, reveal, settle, glide…)",
  keyframes: "keyframes of our own: an Etro item's motion, or styles/motion.css's (vigil-rise); a new motion goes in styles/motion.css",
};
if (findings.length) {
  for (const x of findings) console.log(`${x.file}:${x.line}  ${x.rule}  ${x.text}`);
  console.log('');
  for (const r of [...new Set(findings.map((x) => x.rule))]) console.log(`${r}: ${WHY[r]}`);
  console.log(
    `\nmotion-lint: ${findings.length} finding${findings.length === 1 ? '' : 's'} in ${new Set(findings.map((x) => x.file)).size} files`,
  );
  process.exit(1);
}
console.log(`motion-lint: ${files.length} files, every motion on the system's tokens`);

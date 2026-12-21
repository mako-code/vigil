#!/usr/bin/env node
// The colour pair's change, timed: signed in as admin / vigil-admin-pw, the account menu's swatches pressed one after another
// (a beat apart, then quickly), at each width and theme given. For each change, from the page's own frame stamps
// (requestAnimationFrame) and the transition engine's marks (`__etroTransitionProbe`):
//   wait    ms from the press to the first frame of the reveal (the page holds still meanwhile)
//   worst   the longest gap between two frames from the press until the change ended
//   late    gaps over 20 ms in that time (a frame missed at 60 Hz)
//   frames  frames drawn in that time
// It fails when a press played no change (a dev server too: every press plays), when the reveal showed a blank ground
// mid-way instead of the old page outside the circle, or when a press while a change played closed the menu; the
// frame numbers are the machine's, said and never judged. Chromium runs headless on the machine's GPU (the headless
// shell draws in software, which a large window outruns whatever the page does); `--dpr 2` is a Retina screen.
// The choice is put back as it was when the run is over (the swatches save it to the account).
//   node e2e/colour-swap.mjs <base> [<widths: 1440,2560>] [<themes: dark,light>] [--dpr <n>] [--trace <dir>]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const traceDir = flag('--trace');
const dpr = Number(flag('--dpr') ?? 1);
const base = args[0] ?? 'http://localhost:5492';
const widths = (args[1] ?? '1440,2560').split(',').map(Number);
const themes = (args[2] ?? 'dark,light').split(',');
const ORDER = ['fuchsia', 'jade', 'azure', 'crimson', 'reef', 'cobalt', 'current'];
const HEIGHT = { 1440: 900, 1920: 1080, 2560: 1440 };

const browser = await chromium.launch({ channel: 'chromium' });
const results = [];
let kept;

async function run(width, theme) {
  const ctx = await browser.newContext({ viewport: { width, height: HEIGHT[width] ?? 900 }, colorScheme: theme, deviceScaleFactor: dpr });
  await ctx.addInitScript(
    ([th]) => {
      try {
        localStorage.setItem('vigil:lang', 'en');
        localStorage.setItem('vigil:theme', th);
        localStorage.setItem('vigil:palette', 'current');
      } catch {}
      const acc = (window.__acc = { stamps: [], marks: [], on: true });
      globalThis.__etroTransitionProbe = acc.marks;
      const loop = (t) => {
        acc.stamps.push(t);
        if (acc.stamps.length > 20000) acc.stamps.splice(0, 10000);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      // a swatch pressed (not the account button pressed to open the menu again)
      addEventListener('pointerdown', () => acc.choosing && acc.marks.push({ name: 'press', t: performance.now() }), true);
    },
    [theme],
  );
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const res = await ctx.request.post(`${base}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  if (!res.ok()) throw new Error(`sign in: ${res.status()}`);
  kept ??= (await res.json()).user?.appearance;
  await page.goto(`${base}/`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 20000 });
  await page.waitForTimeout(2500);
  await openMenu(page);

  const cdp = traceDir ? await ctx.newCDPSession(page) : null;
  for (const [label, gap] of [
    ['apart', 1400],
    ['quick', 280],
  ]) {
    if (cdp && label === 'apart') {
      await cdp.send('Tracing.start', {
        traceConfig: {
          includedCategories: [
            'devtools.timeline',
            'disabled-by-default-devtools.timeline',
            'disabled-by-default-devtools.timeline.frame',
            'blink',
            'cc',
            'viz',
            'gpu',
            'disabled-by-default-devtools.screenshot',
          ],
        },
        transferMode: 'ReturnAsStream',
      });
    }
    await page.evaluate(() => ((window.__acc.marks.length = 0), (window.__acc.stamps.length = 0), (window.__acc.choosing = true)));
    const shots = [];
    let closed = 0;
    let blank = 0;
    for (const p of ORDER) {
      // a press while the last change plays must leave the menu open: count it when it closed, and open it again
      if (!(await page.locator('[data-pair]').count())) {
        closed++;
        await page.evaluate(() => (window.__acc.choosing = false));
        await openMenu(page);
        await page.evaluate(() => (window.__acc.choosing = true));
      }
      const box = await page.locator(`[data-pair="${p}"]`).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      if (label === 'apart') {
        // mid-way through the reveal, outside the circle: the page as it was, never a blank ground
        await page.waitForTimeout(150);
        const shown = await page.evaluate(() =>
          document.documentElement.hasAttribute('data-etro-transition')
            ? getComputedStyle(document.documentElement, '::view-transition-old(root)').display !== 'none'
            : null,
        );
        if (shown === false) blank++;
        if (traceDir && shots.length < 2) shots.push(await page.screenshot({ type: 'png' }));
      }
      await page.waitForTimeout(gap);
    }
    await page.waitForTimeout(1200);
    if (cdp && label === 'apart') {
      const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
      await cdp.send('Tracing.end');
      const { stream } = await done;
      let data = '';
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream });
        data += chunk.data;
        if (chunk.eof) break;
      }
      mkdirSync(traceDir, { recursive: true });
      writeFileSync(join(traceDir, `trace-${width}-${theme}.json`), data);
    }
    if (traceDir)
      shots.forEach((s, i) => {
        mkdirSync(traceDir, { recursive: true });
        writeFileSync(join(traceDir, `mid-${width}-${theme}-${i}.png`), s);
      });
    const { stamps, marks } = await page.evaluate(() => ({ stamps: [...window.__acc.stamps], marks: [...window.__acc.marks] }));
    results.push({
      width: `${width}${dpr === 1 ? '' : `@${dpr}x`}`,
      theme,
      label,
      closed,
      blank: label === 'apart' ? blank : 0,
      ...measure(stamps, marks),
    });
  }
  if (errors.length) console.log(`  page errors at ${width} ${theme}:`, errors);
  await ctx.close();
}

/** the account menu, with its swatches (the account's language may be German) */
async function openMenu(page) {
  await page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
  await page.waitForSelector('[data-pair]');
  await page.waitForTimeout(600);
}

/** each press's change, from the press to the end of what it started (or the next press) */
function measure(stamps, marks) {
  const presses = marks.filter((m) => m.name === 'press');
  const per = presses.map((press, i) => {
    const until = presses[i + 1]?.t ?? Infinity;
    // this press's own change: the marks after its ask (a press mid-change first ends the one before)
    const mine = marks.filter((m) => m.t >= press.t && m.t < until);
    const ask = mine.find((m) => m.name.startsWith('ask'))?.t ?? press.t;
    const ready = mine.find((m) => m.name === 'ready' && m.t >= ask)?.t;
    const end = mine.find((m) => m.name.startsWith('end') && m.t >= ask)?.t ?? Math.min(until, press.t + 1000);
    const stop = Math.min(end, until);
    const s = stamps.filter((x) => x >= press.t - 0.5 && x <= stop + 17);
    const gaps = s.slice(1).map((x, k) => x - s[k]);
    const first = ready === undefined ? undefined : stamps.find((x) => x >= ready);
    const played = mine.some((m) => m.name.startsWith('ask'));
    return {
      played,
      wait: first === undefined ? NaN : first - press.t,
      worst: Math.max(0, ...gaps),
      late: gaps.filter((g) => g > 20).length,
      frames: gaps.length,
      ms: stop - press.t,
    };
  });
  const avg = (k) =>
    per.reduce((a, b) => a + (Number.isNaN(b[k]) ? 0 : b[k]), 0) / Math.max(1, per.filter((x) => !Number.isNaN(x[k])).length);
  return {
    changes: per.length,
    still: per.filter((x) => !x.played).length,
    wait: Math.round(avg('wait')),
    waitMax: Math.round(Math.max(...per.map((x) => x.wait).filter((x) => !Number.isNaN(x)), 0)),
    worst: Math.round(Math.max(...per.map((x) => x.worst))),
    late: per.reduce((a, b) => a + b.late, 0),
    frames: per.reduce((a, b) => a + b.frames, 0),
    per: per.map((x) => `${Math.round(x.wait)}/${Math.round(x.worst)}/${x.late}`).join(' '),
  };
}

try {
  for (const w of widths) for (const th of themes) await run(w, th);
} finally {
  // the swatches saved the choice on the account: put back what it was
  if (kept) {
    const ctx = await browser.newContext();
    await ctx.request.post(`${base}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
    await ctx.request.post(`${base}/api/v1/SetUserAppearance`, { data: { appearance: { ...kept, at: Date.now() } } });
    await ctx.close();
  }
  await browser.close();
}
console.log(
  'width   theme  pace   changes  still  blank  closed  wait(avg/max ms)  worst gap  late frames  frames   per change wait/worst/late',
);
for (const r of results)
  console.log(
    `${String(r.width).padEnd(7)} ${r.theme.padEnd(6)} ${r.label.padEnd(6)} ${String(r.changes).padEnd(8)} ${String(r.still).padEnd(6)} ${String(r.blank).padEnd(6)} ${String(r.closed).padEnd(7)} ${`${r.wait}/${r.waitMax}`.padEnd(17)} ${String(r.worst).padEnd(10)} ${String(r.late).padEnd(12)} ${String(r.frames).padEnd(8)} ${r.per}`,
  );
const failed = results.filter((r) => r.still || r.blank || r.closed);
for (const r of failed)
  console.log(
    `  FAIL ${r.width} ${r.theme} ${r.label}: ${[r.still && `${r.still} press(es) played no change`, r.blank && `${r.blank} reveal(s) over a blank ground`, r.closed && `the menu closed ${r.closed} time(s)`].filter(Boolean).join(', ')}`,
  );
if (failed.length) process.exit(1);

// float-check: floating text (words or a control far from what they belong to). It flags, in the page's own content
// (the shell left out):
//   gap     a short text or a control on a line of its own row far from the nearest thing on that line: more than
//           GAP px (160) and more than 40% of its frame's width (a state word at the far end of a 750 px row, a field's
//           hint 1 100 px from its field, a lone "Close" across a wide picker, Cancel and Continue at the two ends of a
//           form); in a row up to 480 wide only past 240
//   lone    a sentence (four words or more) alone in a region of at least 400 × 200 with nothing else in it
//   hint    a line of words alone at the far end of a wide frame (over 720) under a control: a hint detached from the
//           button it explains
// Not flagged: a table's cells (columns line them up), a page's header and its actions (they trail by design), a
// toolbar, a meter (its label and figure stand at the two ends of its bar), a group's head ("Recent runs … All runs": a title and its action; words at a row's start and their control
// at its end), two columns read down (each in its own child, 200 wide or more, of a grid, a row or a block set in CSS
// columns: a page's `Columns` side by side), a column's label over its own chart, code, logs and terminals. A thing's frame is
// the nearest surface that holds something else too.
//   node e2e/float-check.mjs [base=http://localhost:23691] path [path…]       e.g. / /apps/<id> /workflows/new
// Env: SIZES=1440,1920,2560 (each 900, 1080, 1440 tall; 390 and 700 too, 844 and 900 tall), THEMES=dark, WAIT=ms (2200), GAP=px (160), UX_USER, UX_PASS.
// Prints every finding (page, size, the words, how far) and exits 1 when there is any.
// `scan` is exported for checks that drive a page into a state first (a flow's every step):
//   const found = await page.evaluate(scan, 160)
import { chromium } from 'playwright-core';
import { signInPage } from './sign-in-form.mjs';
import { stubChanges } from './stub-changes.mjs';

if (import.meta.main) await main();

async function main() {
  const base = process.argv[2] ?? 'http://localhost:23691';
  const paths = process.argv.slice(3);
  if (!paths.length) {
    console.log('usage: node e2e/float-check.mjs <base> <path> [path…]');
    process.exit(2);
  }
  const HEIGHT = { 390: 844, 700: 900, 1440: 900, 1920: 1080, 2560: 1440, 2000: 1250 };
  const sizes = (process.env.SIZES ?? '1440,1920,2560').split(',').map(Number);
  const wait = Number(process.env.WAIT ?? 2200);
  const GAP = Number(process.env.GAP ?? 160);
  const user = process.env.UX_USER ?? 'admin';
  const pass = process.env.UX_PASS ?? 'vigil-admin-pw';

  const browser = await chromium.launch();
  let findings = 0;
  for (const w of sizes) {
    const ctx = await browser.newContext({
      viewport: { width: w, height: HEIGHT[w] ?? Math.round(w * 0.5625) },
      colorScheme: process.env.THEMES ?? 'dark',
    });
    await stubChanges(ctx);
    const page = await ctx.newPage();
    await page.goto(base);
    await signInPage(page, user, pass, { timeout: 20000 });
    for (const path of paths) {
      await page.evaluate((p) => (history.pushState({}, '', p), dispatchEvent(new PopStateEvent('popstate'))), path);
      await page.waitForTimeout(wait);
      const found = await page.evaluate(scan, GAP);
      for (const f of found) console.log(`FLOAT ${w} ${path}  ${f}`);
      if (!found.length) console.log(`ok    ${w} ${path}`);
      findings += found.length;
    }
    await ctx.close();
  }
  await browser.close();
  console.log(findings ? `${findings} floating` : 'nothing floats');
  process.exit(findings ? 1 : 0);
}

/** in the page: the findings, as lines */
export function scan(GAP) {
  const out = [];
  const root = document.querySelector('[data-page-slot]') ?? document.body;
  // a drawing's words (a chart's axis, a figure drawn as an image: `[role="img"]`) are read by its label, not laid out as text
  const SKIP =
    'svg, [role="img"], code, pre, .cm-editor, .cm-content, .xterm, [data-sky], [aria-hidden="true"], .sr-only, [data-slot="tooltip-content"]';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    for (let e = el; e && e !== root.parentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      // scrolled out of a scroller (a pane's own): clipped, not seen
      if (e !== el && (cs.overflowY !== 'visible' || cs.overflowX !== 'visible')) {
        const c = e.getBoundingClientRect();
        if (r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right) return false;
      }
    }
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const CONTROL = 'button, a[href], input, select, textarea, [role="button"], [role="switch"], [role="checkbox"], [role="tab"]';
  /** what frames a thing: the nearest ancestor drawn as a surface (a fill, a border or a shadow) that holds something
   *  else too (a field's own box or a chip's pill is the thing's dress, not its frame), or its pane */
  const frameOf = (a) => {
    for (let e = a.el.parentElement; e && e !== root; e = e.parentElement) {
      if (e.matches('[data-page-slot], [role="dialog"]')) return e;
      if (!atoms.some((b) => b !== a && e.contains(b.el) && !a.el.contains(b.el) && !b.el.contains(a.el))) continue;
      const cs = getComputedStyle(e);
      const fill = cs.backgroundColor && !/rgba\(.*,\s*0\)$|transparent/.test(cs.backgroundColor);
      if (fill || (cs.borderStyle !== 'none' && parseFloat(cs.borderWidth) > 0) || cs.boxShadow !== 'none') return e;
    }
    return root;
  };
  /** a chart (or picture) starting just under a thing: a column's label over its own chart */
  const charts = [...root.querySelectorAll('svg, canvas, img')]
    .filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width >= 40 && r.height >= 40 && visible(v);
    })
    .map((v) => v.getBoundingClientRect());
  const overChart = (a) =>
    charts.some((c) => c.top >= a.r.bottom - 2 && c.top - a.r.bottom < 120 && c.left < a.r.right && c.right > a.r.left);
  const exempt = (el) =>
    !!el.closest(
      '[role="row"], table, [data-slot="page-header"], [data-slot="page-header-bar"], [data-slot="page-header-actions"], [data-slot="progress"], [role="meter"], [role="progressbar"], [data-filter-bar], [data-slot="bulk-bar"], [role="tablist"], [data-slot="step-form-step"] > header, [data-slot="card-header"], header',
    );
  const heading = (el) =>
    !!el.closest('h1, h2, h3, h4, h5, h6, [role="heading"], [data-slot="card-title"], [data-slot="page-header-title"]');
  // the atoms: a control as a whole, or a run of words (its own text's box, not its block's)
  const atoms = [];
  const seen = new Set();
  for (const c of root.querySelectorAll(CONTROL)) {
    if (c.closest(SKIP) || !visible(c) || seen.has(c)) continue;
    const outer = c.parentElement?.closest(CONTROL);
    if (outer && root.contains(outer)) continue;
    seen.add(c);
    atoms.push({
      el: c,
      r: c.getBoundingClientRect(),
      text: (c.getAttribute('aria-label') || c.textContent || c.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' '),
      control: true,
    });
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = tw.nextNode());) {
    const t = (n.textContent ?? '').trim();
    const el = n.parentElement;
    if (!t || !el || el.closest(SKIP) || el.closest(CONTROL) || !visible(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rs = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rs.length) continue;
    const r = {
      left: Math.min(...rs.map((x) => x.left)),
      right: Math.max(...rs.map((x) => x.right)),
      top: Math.min(...rs.map((x) => x.top)),
      bottom: Math.max(...rs.map((x) => x.bottom)),
    };
    atoms.push({ el, r, text: t.replace(/\s+/g, ' '), control: false });
  }
  for (const a of atoms) a.frame = frameOf(a);
  const sameLine = (a, b) => {
    const top = Math.max(a.r.top, b.r.top);
    const bot = Math.min(a.r.bottom, b.r.bottom);
    return bot - top >= 0.5 * Math.min(a.r.bottom - a.r.top, b.r.bottom - b.r.top);
  };
  /** two things in different columns (each in its own child, 200 px wide or more, of a grid, a row or a multi-column
   *  box they share: a form's packed columns) are not on one line: each column is read down */
  const columns = (a, b) => {
    let lca = a.el;
    while (lca && !lca.contains(b.el)) lca = lca.parentElement;
    if (!lca || lca === a.el || lca === b.el) return false;
    const kid = (x) => [...lca.children].find((c) => c.contains(x.el));
    const ka = kid(a);
    const kb = kid(b);
    if (!ka || !kb || ka === kb) return false;
    const cs = getComputedStyle(lca);
    // a grid, a row, or a block set in columns (CSS multi-column, packed columns: a settings form's or a resource's
    // settings sections fill each column top to bottom); two things in one column of it are read down, not across
    const multicol = (cs.columnCount !== 'auto' && cs.columnCount !== '1') || cs.columnWidth !== 'auto';
    const across =
      cs.display.includes('grid') ||
      (cs.display.includes('flex') && !cs.flexDirection.startsWith('column')) ||
      (multicol && ka.getBoundingClientRect().left !== kb.getBoundingClientRect().left);
    return across && ka.getBoundingClientRect().width >= 200 && kb.getBoundingClientRect().width >= 200;
  };
  const gapOf = (a, b) => Math.max(0, Math.max(a.r.left, b.r.left) - Math.min(a.r.right, b.r.right));
  const words = (s) => s.split(/\s+/).filter(Boolean).length;
  const short = (s) => (s.length > 48 ? `${s.slice(0, 46)}…` : s);
  const said = new Set();
  // gap: on a line of its own frame, far from the nearest thing on that line
  for (const a of atoms) {
    if (exempt(a.el) || a.text.length > 60) continue;
    const fr = a.frame.getBoundingClientRect();
    const mates = atoms.filter(
      (b) => b !== a && b.frame === a.frame && sameLine(a, b) && !a.el.contains(b.el) && !b.el.contains(a.el) && !columns(a, b),
    );
    if (!mates.length) continue;
    const near = mates.reduce((m, b) => (gapOf(a, b) < gapOf(a, m) ? b : m));
    const g = gapOf(a, near);
    // (a list row's trailing words in a pane-wide row, up to 480, belong to it unless the gap is very wide)
    if (g <= GAP || g <= 0.4 * fr.width || (fr.width <= 480 && g <= 240)) continue;
    // something stands in between (in a frame of its own, as a field's box): the line is not empty
    const lo = Math.min(a.r.right, near.r.right);
    const hi = Math.max(a.r.left, near.r.left);
    if (atoms.some((b) => b !== a && b !== near && sameLine(a, b) && b.r.left < hi && b.r.right > lo)) continue;
    // a group's head: its title, then its action at the end ("Recent runs … All runs"); words at the start and their
    // control at the end ("The last 3 minutes … 3 min | 10 min"); two columns' labels, each over its own chart
    if (a.control && mates.some((b) => heading(b.el))) continue;
    if (!a.control && heading(a.el) && near.control) continue;
    const [l, r] = a.r.left < near.r.left ? [a, near] : [near, a];
    if (!l.control && r.control) continue;
    if (overChart(a) && overChart(near)) continue;
    const key = [a.text, near.text].sort().join('|');
    if (said.has(key)) continue;
    said.add(key);
    out.push(
      `gap   "${short(a.text)}" is ${Math.round(g)} px from "${short(near.text)}" on its line (its frame ${Math.round(fr.width)} wide)`,
    );
  }
  // lone: a sentence alone in a region of 400 × 200 or more
  // (what SKIP leaves out as words still fills its space: a code editor's lines, a log, a terminal, a block of code
  // with something in it is a neighbour, as an atom is; an empty one is not)
  const held = [...root.querySelectorAll('.cm-line, .cm-placeholder, .xterm-screen, pre')].filter(
    (e) => (e.textContent ?? '').trim() && visible(e),
  );
  for (const a of atoms) {
    if (a.control || words(a.text) < 4 || heading(a.el)) continue;
    let region = a.el;
    for (let e = a.el.parentElement; e && e !== root; e = e.parentElement) {
      if (atoms.some((b) => b !== a && e.contains(b.el) && !a.el.contains(b.el))) break;
      if (held.some((h) => e.contains(h) && !a.el.contains(h))) break;
      region = e;
    }
    // the part of it on screen: a list that runs on past the window's foot is not empty there, its rows are only out of view
    const b = region.getBoundingClientRect();
    const r = { width: Math.min(b.right, innerWidth) - Math.max(b.left, 0), height: Math.min(b.bottom, innerHeight) - Math.max(b.top, 0) };
    if (r.width >= 400 && r.height >= 200)
      out.push(`lone  "${short(a.text)}" alone in an empty ${Math.round(r.width)} × ${Math.round(r.height)}`);
  }
  // hint: words alone on their line at the far end of a wide frame, just under a control
  for (const a of atoms) {
    if (a.control || exempt(a.el)) continue;
    const fr = a.frame.getBoundingClientRect();
    if (fr.width <= 720) continue;
    const cs = getComputedStyle(a.frame);
    const right = fr.right - parseFloat(cs.paddingRight);
    const alone = !atoms.some((b) => b !== a && b.frame === a.frame && sameLine(a, b));
    const atEnd = right - a.r.right < 32 && a.r.left > fr.left + fr.width / 2;
    // (the control it would explain is in its own frame: a button in the pane beside is not its button)
    const under = atoms.some(
      (b) => b.control && a.frame.contains(b.el) && b.r.bottom <= a.r.top + 2 && a.r.top - b.r.bottom < 48 && b.r.right > a.r.left,
    );
    if (alone && atEnd && under)
      out.push(`hint  "${short(a.text)}" alone at the far end of a ${Math.round(fr.width)} wide frame, under a control`);
  }
  return out;
}

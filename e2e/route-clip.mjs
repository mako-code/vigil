// Text a page cuts off: what e2e/route-sweep.mjs looks for on every view, and what it leaves alone on purpose.
//
// Two faults, one class (a person sees part of a text and nothing says there is more):
//
//   cut      a text runs past an ancestor that hides its overflow (overflow hidden or clip), part of it is in view,
//            and nothing stands in for the rest: no ellipsis (text-overflow, or a line clamp), and no way to read it
//            whole (a title or an aria-label on it or on what holds it);
//   scroll   a box that scrolls sideways holds more than it shows, and nothing in view says so. A scrollbar is no
//            cue: most systems draw one only while scrolling. The app's tables say it with components/Table.tsx
//            (`data-scroll-cue`, `data-more-columns` while columns are off-screen).
//
// `findClipped` runs in the page (page.evaluate(findClipped, DELIBERATE)); `node e2e/route-clip.mjs` plants each case
// in a page of its own and checks that the finder flags exactly the faults.

/**
 * What is left alone, and why. `scroll`: boxes that scroll sideways by design, where the content is one a person
 * expects to scroll (a log's long lines) or the box draws its own cue. `cut`: text hidden on purpose.
 */
export const DELIBERATE = {
  scroll: [
    ['pre, pre *, [role=log], [role=log] *', 'a log, a command or a file as it is: long lines scroll, as in a terminal'],
    ['.cm-editor, .cm-editor *, .xterm, .xterm *', 'the code editor and the terminal scroll their own lines'],
    ['[role=tablist], [role=tablist] *, [data-slot=tabs-list], [data-slot=tabs-list] *', 'a row of tabs scrolls under its own edge fades'],
    ['[data-slot=segmented-control], [data-slot=segmented-control] *', 'a row of choices scrolls like a row of tabs'],
    ['[data-slot=breadcrumb-list], [data-slot=breadcrumb-list] *', 'the crumbs keep their last part in view'],
    ['[data-slot=code-block], [data-slot=code-block] *, code', 'code as it is'],
    [
      '[data-slot=command-snippet], [data-slot=command-snippet] *',
      'a command to copy, as it is typed: it scrolls, and Copy takes all of it',
    ],
    ['[data-scrolls-sideways], [data-scrolls-sideways] *', 'marked in the source as a strip that scrolls (its reason is there)'],
  ],
  cut: [
    ['[data-slot=sidebar] *, nav[aria-label] [data-collapsed] *', 'the sidebar folds to its icons: its words are its tooltips'],
    ['[data-slot=input-otp] *', 'a code field draws its own cells'],
    ['[data-sky], [data-sky] *, [data-scene], [data-scene] *', 'the night sky and a header’s scene are pictures'],
    ['.cm-editor *, .xterm *', 'the code editor and the terminal draw their own lines'],
    ['[data-slot=chart] *, svg *', 'a chart’s labels are drawn by the chart'],
  ],
};

/**
 * In the page: every text cut off with nothing standing in for it, and every box that scrolls sideways with no cue.
 * Answers [{ kind, text, where, by, px }] (at most 40), and what was left alone on purpose as `deliberate`.
 */
export function findClipped(deliberate) {
  const H = 2; // px a text may run past an edge sideways before it counts (subpixel layout, italics)
  const found = [];
  const left = [];
  const seen = new Set();
  const matches = (el, list) => list.find(([sel]) => el.matches(sel));
  const where = (el) => {
    const parts = [];
    for (let a = el; a && a !== document.body && parts.length < 4; a = a.parentElement) {
      const mark =
        a.id && !/^(_|:|radix|base-ui)/.test(a.id)
          ? `#${a.id}`
          : a.getAttribute('data-slot')
            ? `[data-slot=${a.getAttribute('data-slot')}]`
            : [...a.attributes].find((x) => /^data-(?!slot|state|morph|page-part)/.test(x.name) && x.name.length < 28)
              ? `[${[...a.attributes].find((x) => /^data-(?!slot|state|morph|page-part)/.test(x.name) && x.name.length < 28).name}]`
              : '';
      parts.unshift(`${a.tagName.toLowerCase()}${mark}`);
      if (mark.startsWith('#')) break;
    }
    return parts.join(' > ');
  };
  const shown = (el) => {
    // (a folded <details> keeps its lines laid out but draws none of them)
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const folded = el.closest('details:not([open])');
    if (folded && !el.closest('summary')) return false;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number(s.opacity) < 0.05) return false;
      if (a.getAttribute('aria-hidden') === 'true' || a.hasAttribute('inert')) return false;
    }
    return true;
  };
  /** the box an element shows its content in: inside its borders */
  const clipOf = (a) => {
    const r = a.getBoundingClientRect();
    return {
      left: r.left + a.clientLeft,
      top: r.top + a.clientTop,
      right: r.left + a.clientLeft + a.clientWidth,
      bottom: r.top + a.clientTop + a.clientHeight,
    };
  };
  const hides = (v) => v === 'hidden' || v === 'clip';
  const scrolls = (v) => v === 'auto' || v === 'scroll';
  /** a way to read a text whole: a title or a label on it, or on anything up to (and with) what cuts it */
  const saysWhole = (el, upTo, text) => {
    const head = text.slice(0, 12).toLowerCase();
    for (let a = el; a; a = a.parentElement) {
      for (const name of ['title', 'aria-label']) {
        const v = a.getAttribute(name);
        if (v && v.toLowerCase().includes(head)) return true;
      }
      if (a === upTo) break;
    }
    return false;
  };
  /** whether `t` draws an ellipsis for the inline text of `el`: a block box with text-overflow, the text in its own lines */
  const drawsEllipsis = (el, t) => {
    const s = getComputedStyle(t);
    if (s.textOverflow !== 'ellipsis' || !hides(s.overflowX)) return false;
    if (/flex|grid/.test(s.display)) return false; // text straight in a flex or grid box is an item of its own: no ellipsis
    for (let a = el; a && a !== t; a = a.parentElement) if (!/^(inline|contents)/.test(getComputedStyle(a).display)) return false;
    return true;
  };

  // ---------------------------------------------------------------- boxes that scroll sideways
  for (const box of document.querySelectorAll('*')) {
    if (box.scrollWidth <= box.clientWidth + 1 || box.clientWidth < 24) continue;
    const s = getComputedStyle(box);
    if (!scrolls(s.overflowX) || !shown(box)) continue;
    if (box === document.documentElement || box === document.body) continue; // the page's own overflow is the sweep's other check
    const cue = box.closest('[data-scroll-cue]');
    if (cue?.hasAttribute('data-more-columns')) continue;
    const why = matches(box, deliberate.scroll);
    const row = {
      kind: 'scroll',
      text: (box.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
      where: where(box),
      by: where(box),
      px: box.scrollWidth - box.clientWidth,
    };
    if (why) left.push({ ...row, why: why[1] });
    else found.push(row);
  }

  // ---------------------------------------------------------------- text cut by an ancestor
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
    if (text.length < 2) continue;
    const el = node.parentElement;
    if (!el || el.closest('script, style, noscript, template, option') || !shown(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) continue;
    let box = {
      left: Math.min(...rects.map((r) => r.left)),
      top: Math.min(...rects.map((r) => r.top)),
      right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    const line = Math.max(...rects.map((r) => r.height));
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      const x = s.overflowX;
      const y = s.overflowY;
      if (x === 'visible' && y === 'visible') continue;
      const c = clipOf(a);
      if (c.right - c.left <= 2 || c.bottom - c.top <= 2) break; // a box of no size hides its text for a screen reader only
      // out of sight altogether: scrolled away, folded shut or off-canvas; nothing is half shown
      if (box.right <= c.left + 1 || box.left >= c.right - 1 || box.bottom <= c.top + 1 || box.top >= c.bottom - 1) break;
      const overX = Math.max(box.right - c.right, c.left - box.left);
      const overY = Math.max(box.bottom - c.bottom, c.top - box.top);
      let cut = null;
      if (overX > H && hides(x)) {
        if (!drawsEllipsis(el, a)) cut = { axis: 'sideways', px: Math.round(overX) };
      } else if (overY > Math.max(4, line * 0.3) && hides(y)) {
        // a line clamp ends in an ellipsis of its own
        if (s.webkitLineClamp === 'none' || !s.webkitLineClamp) cut = { axis: 'down', px: Math.round(overY) };
      }
      if (cut && !saysWhole(el, a, text)) {
        const why = matches(el, deliberate.cut);
        const row = { kind: 'cut', text: text.slice(0, 60), where: where(el), by: where(a), px: cut.px, axis: cut.axis };
        const key = `${row.where}|${row.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          if (why) left.push({ ...row, why: why[1] });
          else found.push(row);
        }
        break;
      }
      // what this ancestor shows of the text is what the next one up may cut
      if (hides(x) || scrolls(x)) box = { ...box, left: Math.max(box.left, c.left), right: Math.min(box.right, c.right) };
      if (hides(y) || scrolls(y)) box = { ...box, top: Math.max(box.top, c.top), bottom: Math.min(box.bottom, c.bottom) };
    }
  }
  return { found: found.slice(0, 40), more: Math.max(0, found.length - 40), deliberate: left.slice(0, 40) };
}

// ---------------------------------------------------------------- the finder, held against planted cases
if (import.meta.url === `file://${process.argv[1]}`) {
  const { chromium } = await import('playwright-core');
  const CASES = [
    // [name, html, what the finder must say: 'cut' | 'scroll' | 'deliberate' | null]
    [
      'a cell cut at its card’s edge, no ellipsis',
      '<div style="width:120px;overflow:hidden;white-space:nowrap"><span>busybox:1.37 · exit 137 · ticker</span></div>',
      'cut',
    ],
    [
      'the same with an ellipsis',
      '<div style="width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">busybox:1.37 · exit 137 · ticker</div>',
      null,
    ],
    [
      'an ellipsis asked of a flex box, which draws none',
      '<div style="display:flex;width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">busybox:1.37 · exit 137 · ticker</div>',
      'cut',
    ],
    [
      'cut, with its whole text in a title',
      '<div style="width:120px;overflow:hidden;white-space:nowrap" title="busybox:1.37 · exit 137 · ticker"><span>busybox:1.37 · exit 137 · ticker</span></div>',
      null,
    ],
    [
      'an ellipsis that the card around it cuts off',
      '<div style="width:80px;overflow:hidden"><div style="width:160px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">busybox:1.37 · exit 137 · ticker</div></div>',
      'cut',
    ],
    [
      'an ellipsis inside a card with room for it',
      '<div style="width:200px;overflow:hidden"><div style="width:160px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">busybox:1.37 · exit 137 · ticker</div></div>',
      null,
    ],
    [
      'lines cut off below, no clamp',
      '<div style="width:120px;height:24px;overflow:hidden;line-height:20px">one line and then another line and a third one</div>',
      'cut',
    ],
    [
      'lines clamped',
      '<div style="width:120px;overflow:hidden;line-height:20px;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical">one line and then another line and a third one</div>',
      null,
    ],
    [
      'hidden for a screen reader only',
      '<span style="position:absolute;width:1px;height:1px;overflow:hidden;white-space:nowrap">Skip to the content of the page</span>',
      null,
    ],
    ['folded shut', '<div style="height:0;overflow:hidden"><p>Nothing of this is in view at all</p></div>', null],
    [
      'a step’s lines in a folded <details>, in a box that hides its overflow',
      '<div style="overflow:hidden;border:1px solid"><details><summary>Compose up</summary><div style="line-height:20px">Network web_default Creating</div></details></div>',
      null,
    ],
    [
      'a table that scrolls sideways, no cue',
      '<div style="width:200px;overflow:auto"><table style="width:600px"><tr><td>name</td><td>production</td><td>servers</td></tr></table></div>',
      'scroll',
    ],
    [
      'the same with the cue',
      '<div data-scroll-cue data-more-columns="right"><div style="width:200px;overflow:auto"><table style="width:600px"><tr><td>name</td><td>production</td><td>servers</td></tr></table></div></div>',
      null,
    ],
    [
      'a cue’s wrapper around a table whose columns are all in view',
      '<div data-scroll-cue><div style="width:600px;overflow:auto"><table style="width:300px"><tr><td>name</td></tr></table></div></div>',
      null,
    ],
    [
      'a log’s long line',
      '<pre style="width:200px;overflow:auto">time=2026-12-14T21:09:48.094+01:00 level=INFO msg="Vigil Core 1.0.0 on http://127.0.0.1:8491"</pre>',
      'deliberate',
    ],
    [
      'a list that scrolls down',
      '<div style="width:200px;height:40px;overflow:auto"><p>one</p><p>two</p><p>three</p><p>four</p></div>',
      null,
    ],
  ];
  const browser = await chromium.launch();
  let failed = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    for (const [name, html, want] of CASES) {
      await page.setContent(`<!doctype html><body style="font:14px/20px sans-serif;margin:20px">${html}</body>`);
      const r = await page.evaluate(findClipped, DELIBERATE);
      const said = r.found.length ? r.found[0].kind : r.deliberate.length ? 'deliberate' : null;
      const ok = said === want && r.found.length <= 1;
      console.log(ok ? 'ok  ' : 'FAIL', `${name}: ${said ?? 'nothing'}${ok ? '' : ` (wanted ${want ?? 'nothing'}; ${JSON.stringify(r)})`}`);
      if (!ok) failed++;
    }
  } finally {
    await browser.close();
  }
  console.log(
    failed ? `\nroute-clip: ${failed} FAILED` : `\nroute-clip: the finder flags exactly the faults in ${CASES.length} planted cases`,
  );
  process.exit(failed ? 1 : 0);
}

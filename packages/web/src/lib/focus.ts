/**
 * Keyboard focus survives a live refresh (docs/DESIGN_SYSTEM.md › Focus). Live lists keep their rows' nodes (React rows keyed
 * by a stable id); where a row's node is still replaced (a poll that
 * rebuilds a cell), the focus keeper puts focus back on the same control of the row with the same key.
 *
 * A row is any element with `data-key` (what useListMotion and VirtualTable rows carry). When the focused element
 * leaves the document and focus fell to <body>, the keeper finds the row with the same key in the same list (or, the
 * list gone too, anywhere on the page) and focuses the focusable at the same place in it.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface Kept {
  el: Element;
  key: string;
  list: Element | null;
  /** its place among the row's focusables (-1: the row itself) */
  at: number;
  visible: boolean;
}

export function installFocusKeeper(): () => void {
  let kept: Kept | null = null;
  const onIn = (e: FocusEvent) => {
    const el = e.target as Element;
    const row = el.closest?.('[data-key]') as HTMLElement | null;
    if (!row?.dataset.key) return void (kept = null);
    kept = {
      el,
      key: row.dataset.key,
      list: row.parentElement,
      at: row === el ? -1 : [...row.querySelectorAll(FOCUSABLE)].indexOf(el),
      visible: el.matches(':focus-visible'),
    };
  };
  const restore = () => {
    const k = kept;
    if (!k || k.el.isConnected) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement) return void (kept = null);
    const sel = `[data-key="${CSS.escape(k.key)}"]`;
    const row = ((k.list?.isConnected ? k.list.querySelector(sel) : null) ??
      document.querySelector(`.win-content ${sel}`)) as HTMLElement | null;
    if (!row) return;
    const to = (k.at < 0 ? row : row.querySelectorAll<HTMLElement>(FOCUSABLE)[k.at]) as HTMLElement | undefined;
    if (!to) return;
    to.focus({ preventScroll: true, focusVisible: k.visible } as FocusOptions);
  };
  document.addEventListener('focusin', onIn);
  // the replaced node and its successor change in one update: once it is done, put focus back
  const mo = new MutationObserver(() => kept && !kept.el.isConnected && restore());
  mo.observe(document.body, { childList: true, subtree: true });
  return () => {
    document.removeEventListener('focusin', onIn);
    mo.disconnect();
  };
}

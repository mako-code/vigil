// A change scripts/etro.mjs makes to Etro's page shell as it installs it: Vigil keeps the sidebar's width in pixels
// (under the shell's own storage key), so it stays the same across monitors, where Etro's shell keeps it as a share of
// the window. Throws when the shell's code no longer has a line it changes, so an Etro update is looked at.
export function sidebarPixels(source) {
  function replace(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw new Error('Review Etro sidebar integration at ' + anchor);
    source = source.replace(anchor, () => replacement);
  }
  replace(
    '  const shown = desktop && docked;',
    `  const shown = desktop && docked;
  const storageKey = autoSaveId ? "etro-page-shell:" + autoSaveId : null;
  const ready = React.useRef(false);
  const preferred = React.useRef(264);
  React.useLayoutEffect(() => {
    ready.current = false;
    if (!desktop || !sidebarLayout || !side.current || !storageKey) return;
    preferred.current = 264;
    try {
      const nav = JSON.parse(localStorage.getItem(storageKey) || "{}").nav;
      if (Number.isFinite(nav?.width) && nav.width >= 216 && nav.width <= 360) {
        preferred.current = nav.width;
        side.current.resize(nav.width + "px");
        if (nav.open === false) {
          side.current.collapse();
          setDocked(false);
        }
      }
    } catch { /* Storage may be disabled or stale. */ }
    ready.current = true;
    return () => { ready.current = false; };
  }, [desktop, sidebarLayout, storageKey]);
  function rememberNav(px: number) {
    setDocked(px > 0);
    if (!ready.current || !storageKey) return;
    if (px > 0) preferred.current = Math.round(px);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ nav: { width: preferred.current, open: px > 0 } }));
    } catch { /* The current session still works without storage. */ }
  }`,
  );
  replace('<SplitView autoSaveId={autoSaveId}', '<SplitView');
  replace(
    'onResize={(size) => setDocked(size.inPixels > 0)}',
    'groupResizeBehavior="preserve-pixel-size"\n            onResize={(size) => rememberNav(size.inPixels)}',
  );
  return source;
}

import { useLayoutEffect, useRef } from 'react';
import { revealPageTab } from '../components/page';

interface ShellSlot {
  host: HTMLDivElement;
  scrollTop: number;
  focused: HTMLElement | null;
}

export function makeSlot(className = ''): ShellSlot {
  const host = document.createElement('div');
  host.className = className;
  return { host, scrollTop: 0, focused: null };
}

/** Reparent the existing page and actions when Etro changes layout. Keep the current field in view when
 * the first edit brings up the draft actions and reduces the available height. */
export function PageSlotHost({ slot, dock }: { slot: ShellSlot; dock?: boolean }) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = mount.current;
    if (!el) return;
    const { host } = slot;
    el.appendChild(host);
    const scroller = el.closest<HTMLElement>('[data-slot=page-shell-scroll]');
    if (scroller) scroller.scrollTop = slot.scrollTop;
    if (!dock) revealPageTab(host);
    if (slot.focused && host.contains(slot.focused) && document.activeElement === document.body)
      slot.focused.focus({ preventScroll: true });
    slot.focused = null;
    const stop = scroller ? keepFieldVisible(scroller) : undefined;
    return () => {
      stop?.();
      const active = document.activeElement;
      slot.focused = active instanceof HTMLElement && host.contains(active) ? active : null;
      slot.scrollTop = scroller?.scrollTop ?? 0;
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [slot, dock]);
  if (dock) return <div data-draft-slot="" ref={mount} className="relative z-10 w-full shrink-0 pt-2" />;
  return <div ref={mount} className="min-h-full" />;
}

function keepFieldVisible(scroller: HTMLElement) {
  function reveal() {
    const field = document.activeElement;
    if (!(field instanceof HTMLElement) || field === scroller || !scroller.contains(field)) return;
    const area = scroller.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    if (!box.height || box.height >= area.height) return;
    const tabs = field.closest('[data-page-slot]')?.querySelector('[data-slot=page-header-bar]');
    const top =
      tabs && !tabs.contains(field) && tabs.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING
        ? area.top + tabs.getBoundingClientRect().height
        : area.top;
    if (box.bottom > area.bottom) scroller.scrollTop += box.bottom - area.bottom + 12;
    else if (box.top < top && box.height < area.bottom - top) scroller.scrollTop -= top - box.top + 12;
  }
  let frame = 0;
  const afterFocus = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reveal);
  };
  const observer = new ResizeObserver(reveal);
  observer.observe(scroller);
  scroller.addEventListener('focusin', afterFocus);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    scroller.removeEventListener('focusin', afterFocus);
  };
}

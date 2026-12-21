/** Give scrollable text a keyboard stop while it overflows. Both the text and the viewport can change in place. */
export function focusWhenScrollable(element: HTMLElement | null) {
  if (!element) return;
  const measure = () => {
    if (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) element.tabIndex = 0;
    else element.removeAttribute('tabindex');
  };
  const resized = new ResizeObserver(measure);
  const updated = new MutationObserver(measure);
  resized.observe(element);
  updated.observe(element, { childList: true, characterData: true, subtree: true });
  return () => {
    resized.disconnect();
    updated.disconnect();
    element.removeAttribute('tabindex');
  };
}

import { useEffect } from 'react';
import { t, type Locale } from '../i18n';

/**
 * Base UI uses two visually hidden buttons to keep VoiceOver inside an open dialog.
 * Keep its focus behavior intact and name the buttons when WebKit exposes them.
 */
export function useDialogFocusLabels(locale: Locale) {
  useEffect(() => {
    const label = () => {
      const dialog = document.activeElement?.closest('[role=dialog], [role=alertdialog]');
      if (!dialog) return;
      const before = dialog.previousElementSibling;
      const after = dialog.nextElementSibling;
      const guard = '[data-base-ui-focus-guard][data-type=inside][role=button]';
      if (before?.matches(guard)) before.setAttribute('aria-label', t('app.previousControl'));
      if (after?.matches(guard)) after.setAttribute('aria-label', t('app.nextControl'));
    };
    let frame = requestAnimationFrame(label);
    const entered = (event: FocusEvent) => {
      const dialog = event.target instanceof Element && event.target.closest('[role=dialog], [role=alertdialog]');
      if (!dialog || (event.relatedTarget instanceof Node && dialog.contains(event.relatedTarget))) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(label);
    };
    document.addEventListener('focusin', entered);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', entered);
    };
  }, [locale]);
}

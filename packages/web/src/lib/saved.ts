/**
 * A refused save stays with its form. Preferences that save immediately have no form, so they use a toast.
 *
 *   saveRefusal(e)          the message to show where the change was made
 *   sayNotSaved(e)          show it in a toast
 *   useSaveKey(active, fn)  Cmd/Ctrl-S runs `fn` while `active()` (the last one that is): one key for every save
 */
import { useEffect, useRef } from 'react';
import { toast } from '@/etro/ui/toast';
import { ApprovalWaits } from './api';
import { t } from '../i18n';

export function saveRefusal(e: unknown): string {
  if (e instanceof ApprovalWaits) return '';
  return (e instanceof Error ? e.message : String(e)) || t('parts.notSaved');
}

export function sayNotSaved(e: unknown) {
  const why = saveRefusal(e);
  if (why) toast.error(t('parts.notSaved'), { description: why });
}

const keys: { active: () => boolean; run: () => void }[] = [];
let listening = false;
function onKey(e: KeyboardEvent) {
  if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  const it = [...keys].reverse().find((k) => k.active());
  if (!it) return;
  // the browser's own "save the page" never: this one saves what the person changed
  e.preventDefault();
  it.run();
}

/** Cmd/Ctrl-S saves through `run` (a save bar's Save, a commit) while `active()`; the latest one made wins. */
export function useSaveKey(active: () => boolean, run: () => void) {
  // the latest functions, read when the key is pressed
  const latest = useRef({ active, run });
  latest.current = { active, run };
  useEffect(() => {
    const it = { active: () => latest.current.active(), run: () => latest.current.run() };
    keys.push(it);
    if (!listening) {
      // capture: before an editor or a field takes the key
      document.addEventListener('keydown', onKey, true);
      listening = true;
    }
    return () => {
      const i = keys.indexOf(it);
      if (i >= 0) keys.splice(i, 1);
    };
  }, []);
}

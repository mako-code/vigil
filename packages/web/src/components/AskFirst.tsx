/**
 * Ask before an action that stops or removes something (Stop on an app, a deployment, a container): `ask({…})` opens
 * Etro's AlertDialog, grown from what was pressed, and resolves true or false; draw `<Asking />` once in the page.
 *
 *   const { ask, Asking } = useAsk();
 *   <ExecButton name="StopApp" … confirm={() => ask({ title: t('…'), body: t('…'), confirm: t('…'), cancel: t('…'), danger: true })} />
 *   <Asking />
 *
 * Its buttons say what happens: `confirm` is the action's own words ("Stop rs-web"), and
 * `cancel` what staying does ("Keep it running"); Cancel only where nothing better is given. Neither button has the
 * focus when it opens: the dialog itself does, so Enter or Space right after the press that asked confirms nothing, and
 * Tab reaches the buttons.
 */
import { useCallback, useMemo, useRef } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/etro/ui/alert-dialog';
import { signal, useValue } from '../lib/signal';
import { t } from '../i18n';

export interface AskWhat {
  title: string;
  body: string;
  /** the confirming button's words: what happens ("Stop rs-web") */
  confirm: string;
  /** the other button's words: what staying does ("Keep it running"); default Cancel */
  cancel?: string;
  danger?: boolean;
}

export function useAsk() {
  // what is asked now; what it says stays while the dialog leaves (a signal: <Asking /> keeps one identity, so the
  // dialog plays its way out and gives the focus back)
  const state = useMemo(() => signal<{ open: boolean; what: AskWhat | null }>({ open: false, what: null }), []);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback(
    (o: AskWhat) =>
      new Promise<boolean>((resolve) => {
        answer.current?.(false);
        answer.current = resolve;
        state.set({ open: true, what: o });
      }),
    [state],
  );
  const Asking = useMemo(() => {
    const done = (ok: boolean) => {
      answer.current?.(ok);
      answer.current = null;
      state.set((s) => ({ ...s, open: false }));
    };
    return function Asking() {
      const { open, what } = useValue(state);
      const popup = useRef<HTMLDivElement>(null);
      return (
        <AlertDialog
          open={open}
          onOpenChange={(o) => {
            if (!o) done(false);
          }}
        >
          <AlertDialogContent ref={popup} tabIndex={-1} initialFocus={() => popup.current ?? true}>
            <AlertDialogHeader>
              <AlertDialogTitle className="[overflow-wrap:anywhere]">{what?.title}</AlertDialogTitle>
              <AlertDialogDescription>{what?.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => done(false)}>{what?.cancel ?? t('parts.cancel')}</AlertDialogCancel>
              <AlertDialogAction variant={what?.danger ? 'destructive' : 'default'} onClick={() => done(true)}>
                {what?.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      );
    };
  }, [state]);
  return { ask, Asking };
}

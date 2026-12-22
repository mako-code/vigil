/**
 * The window's two dialogs, mounted once in the shell:
 *   KeysSheet    the keyboard shortcuts (Shift+/, or "Keyboard shortcuts" in the account popover): ⌘K and the
 *                G-letter places (lib/go-keys) under Go, the theme under View, then the keys that are the same
 *                everywhere (moving through a list or a menu, closing);
 *   LeaveGuard   "Leave without saving?": the one question asked before a page change would drop an unsaved draft
 *                (lib/drafts mayLeave). Staying is the safe answer (Esc, Keep editing).
 */
import { Suspense, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Spinner } from '@/etro/ui/spinner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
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
import { Kbd } from '@/etro/ui/kbd';
import { usePlatform } from '@/etro/hooks/use-platform';
import { goChord } from '../lib/go-keys';
import { availableKeys, navigationKeys } from '../lib/navigation-keys';
import { lazyTranslated } from '../i18n/lazy';
import { asking } from '../lib/drafts';
import { useValue } from '../lib/signal';
import { t, tk } from '../i18n';
import { keysOpen } from './state';

const KeysEditor = lazyTranslated(() => import('./KeysEditor'));

export function KeysSheet() {
  const open = useValue(keysOpen);
  return (
    <Dialog open={open} onOpenChange={(o) => keysOpen.set(o)}>
      <DialogContent className="flex max-h-[calc(100dvh-3rem)] max-w-lg flex-col gap-3 overflow-y-auto p-4 sm:gap-4 sm:p-6">
        <ShortcutList />
      </DialogContent>
    </Dialog>
  );
}

function ShortcutList() {
  const mod = usePlatform().modLabel;
  const [editing, setEditing] = useState(false);
  useValue(navigationKeys.value);
  if (editing)
    return (
      <Suspense fallback={<Spinner />}>
        <KeysEditor done={() => setEditing(false)} />
      </Suspense>
    );
  const groups: { name: string; items: { label: string; keys: string }[] }[] = [
    {
      name: t('shell.groupGo'),
      items: [
        { label: t('shell.searchAndCommands'), keys: `${mod} K` },
        ...availableKeys().map((g) => ({ label: tk(g.label), keys: g.key ? goChord(g) : '' })),
      ],
    },
    {
      name: t('shell.groupView'),
      items: [
        { label: t('shell.switchDarkAndLight'), keys: `${mod} ⇧ L` },
        { label: t('shell.keyboardShortcuts'), keys: '?' },
      ],
    },
    {
      name: t('shell.keysEverywhere'),
      items: [
        { label: t('shell.keysMove'), keys: '↑ ↓' },
        { label: t('shell.keysPick'), keys: '↵' },
        { label: t('shell.keysClose'), keys: 'Esc' },
        { label: t('shell.keysNextControl'), keys: '⇥' },
      ],
    },
  ];
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>{t('shell.keyboardShortcuts')}</DialogTitle>
        <DialogDescription>{t('shell.keysLine', { mod })}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 max-h-[60dvh] gap-5 overflow-y-auto p-1">
        {groups.map((g, index) => (
          <section key={g.name} className="grid gap-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-meta font-medium text-muted-foreground">{g.name}</h3>
              {index === 0 && (
                <Button autoFocus variant="outline" size="sm" onClick={() => setEditing(true)}>
                  {t('shell.keyCustomize')}
                </Button>
              )}
            </div>
            <dl className="grid gap-1">
              {g.items.map((i) => (
                <div key={i.label} className="flex items-center justify-between gap-4 py-1 text-ui">
                  <dt>{i.label}</dt>
                  <dd className="flex gap-1">
                    {!i.keys && <span className="text-meta text-muted-foreground">{t('parts.off')}</span>}
                    {i.keys && i.keys.split(' ').map((k, n) => <Kbd key={n}>{k}</Kbd>)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </>
  );
}

export function LeaveGuard() {
  const q = useValue(asking);
  // (the words stay while the dialog closes)
  const [codes, setCodes] = useState(false);
  if (q && q.codes !== codes) setCodes(q.codes);
  return (
    <AlertDialog open={!!q} onOpenChange={(o) => !o && q?.answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{codes ? t('profile.leaveCodes') : t('parts.leaveWithoutSaving')}</AlertDialogTitle>
          <AlertDialogDescription>{codes ? t('profile.leaveCodesLine') : t('parts.whatYouChangedHereIs')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => q?.answer(false)}>{codes ? t('profile.keepCodes') : t('parts.keepEditing')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => q?.answer(true)}>
            {codes ? t('profile.leaveCodesGo') : t('parts.leaveWithoutSaving2')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

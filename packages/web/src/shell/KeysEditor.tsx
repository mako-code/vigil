import { useId, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Input } from '@/etro/ui/input';
import { Kbd } from '@/etro/ui/kbd';
import { t, tk } from '../i18n';
import { conflicts, GO_KEYS, savedBindings, validKey, type GoKey } from '../lib/go-keys';
import { availableKeys, navigationKeys } from '../lib/navigation-keys';
import { store } from '../lib/store';

export default function KeysEditor({ done }: { done: () => void }) {
  const [draft, setDraft] = useState(availableKeys);
  const [failed, setFailed] = useState(false);
  const errorId = useId();
  const formId = useId();
  const used = conflicts(draft);
  const invalid = (g: GoKey) => !validKey(g.key) || used.has(g.key);
  const problem = draft.some((g) => !validKey(g.key))
    ? t('shell.keyInvalid')
    : used.size
      ? t('shell.keyDuplicate')
      : failed
        ? t('shell.keySaveFailed')
        : undefined;

  function change(id: string, key: string) {
    setFailed(false);
    setDraft((current) => current.map((g) => (g.id === id ? { ...g, key: key.toLowerCase() } : g)));
  }

  function save() {
    const account = store.user()?.id;
    const next = savedBindings(draft);
    if (!account || !navigationKeys.save(account, Object.keys(next).length ? next : null)) {
      setFailed(true);
      return;
    }
    done();
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>{t('shell.keyEditTitle')}</DialogTitle>
        <DialogDescription>{t('shell.keyEditHint')}</DialogDescription>
      </DialogHeader>
      <form
        id={formId}
        className="grid min-h-24 gap-1 overflow-y-auto p-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.some(invalid)) save();
        }}
      >
        {draft.map((g, index) => (
          <label key={g.id} className="flex items-center justify-between gap-3 text-ui">
            {tk(g.label)}
            <span className="flex items-center gap-2">
              <Kbd>G</Kbd>
              <Input
                aria-label={tk(g.label)}
                autoFocus={index === 0}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-invalid={invalid(g)}
                aria-describedby={invalid(g) ? errorId : undefined}
                className="w-12 px-1 [&_input]:text-center [&_input]:font-mono [&_input]:uppercase"
                placeholder="–"
                maxLength={1}
                value={g.key}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
                onChange={(e) => change(g.id, e.currentTarget.value)}
              />
            </span>
          </label>
        ))}
      </form>
      {problem && (
        <p id={errorId} role="alert" className="text-ui text-destructive">
          {problem}
        </p>
      )}
      <DialogFooter className="grid shrink-0 grid-cols-2 sm:flex">
        <Button
          type="button"
          variant="ghost"
          className="col-span-2 sm:mr-auto"
          onClick={() => {
            setFailed(false);
            setDraft(GO_KEYS.filter((g) => draft.some((item) => item.id === g.id)));
          }}
        >
          {t('shell.keyReset')}
        </Button>
        <Button type="button" variant="outline" onClick={done}>
          {t('parts.cancel')}
        </Button>
        <Button form={formId} type="submit" disabled={draft.some(invalid)}>
          {t('parts.save')}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Editable pairs (environment variables, headers, labels) on Etro's items: rows of a key and a value in mono with
 * remove, an Add at the foot, and reorder by the grip (drag it, or its arrow keys) or Alt+↑/↓ anywhere in a row.
 * Pasting several KEY=value lines fills a row each; a pasted key, certificate or JSON stays one value (ValueField). A key the kind does not allow, a value with no key and a key set
 * twice are said under the row in red, with the way on ("Use MY_KEY"). With `secrets`, the eye only changes visibility.
 * Storage choices, when offered, belong to the caller. Read only: no add, remove or move; a secret can still be looked at.
 *
 *   <KeyValueEditor label={t('apps.environment')} kind="env" secrets value={pairs} onChange={setPairs} />
 *
 * A file of its own, apart from components/ConfigForm, so only the pages that edit pairs load it.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Input } from '@/etro/ui/input';
import { CloseIcon, EyeIcon, EyeOffIcon, GripVerticalIcon, PlusIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { hasSecretRef } from '@vigil/shared';
import { useValueDraft } from '../lib/drafts';
import { readEnv, unquoted, withRows, writeEnv, type EnvDoc, type EnvReader, type EnvRow } from '../lib/env-text';
import { isPairs, pastedText, severalLines } from '../lib/pasted';
import { list } from '../lib/format';
import { ValueField } from './ValueField';
import { t } from '../i18n';

export interface KVPair extends EnvRow {
  /** masked, with an eye to look at it (`secrets` on the editor) */
  secret?: boolean;
  /** create a managed secret for this value when making an app, independent of visibility */
  store?: boolean;
}
export type KVKind = 'env' | 'header' | 'label' | 'any';

let made = 0;
/** a new row's id (stable while the row is edited or moved) */
export const kvId = () => `kv${made++}`;

/** what a key may be, by kind: the rule, the words when it is broken, and the nearest key that keeps it */
const RULES: Record<Exclude<KVKind, 'any'>, { ok: RegExp; says: (key: string) => string; fix: (key: string) => string }> = {
  env: {
    ok: /^[A-Za-z_][A-Za-z0-9_]*$/,
    says: (key) => t('ui.kvMalformedEnv', { key }),
    fix: (key) =>
      key
        .trim()
        .replace(/[^A-Za-z0-9_]+/g, '_')
        .replace(/^(\d)/, '_$1'),
  },
  header: {
    ok: /^[A-Za-z0-9-]+$/,
    says: (key) => t('ui.kvMalformedHeader', { key }),
    fix: (key) => key.trim().replace(/[^A-Za-z0-9-]+/g, '-'),
  },
  label: {
    ok: /^[A-Za-z0-9]([A-Za-z0-9._/-]*[A-Za-z0-9])?$/,
    says: (key) => t('ui.kvMalformedLabel', { key }),
    fix: (key) =>
      key
        .trim()
        .replace(/[^A-Za-z0-9._/-]+/g, '-')
        .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''),
  },
};

interface Problem {
  words: string;
  /** a key that would do, offered as "Use …" */
  fix?: string;
}

/** each row's problem (by id), and whether the pairs are valid as a whole. `oneLine`: a value with a line break has no place here. */
export function problemsOf(pairs: KVPair[], kind: KVKind, oneLine = false): Map<string, Problem> {
  const out = new Map<string, Problem>();
  const rows = new Map<string, number[]>();
  pairs.forEach((x, i) => {
    const key = x.key.trim();
    if (!key) {
      // a key of spaces only is no key; a value with none at all wants one
      if (x.key) out.set(x.id, { words: t('ui.kvMalformed') });
      else if (x.value) out.set(x.id, { words: t('ui.kvMissing') });
      return;
    }
    rows.set(key, [...(rows.get(key) ?? []), i]);
    const rule = kind === 'any' ? undefined : RULES[kind];
    if (rule && !rule.ok.test(key)) {
      const fix = rule.fix(key);
      out.set(x.id, { words: rule.says(key), fix: fix && fix !== key && rule.ok.test(fix) ? fix : undefined });
    } else if (oneLine && severalLines(x.value)) out.set(x.id, { words: t('ui.kvOneLine') });
  });
  // A key set twice is flagged on each row after the first.
  for (const [key, at] of rows)
    if (at.length > 1)
      for (const i of at.slice(1))
        if (!out.has(pairs[i]!.id))
          out.set(pairs[i]!.id, {
            words: t('ui.kvDuplicate', {
              key,
              rows: list(
                at.map((n) => String(n + 1)),
                'and',
              ),
            }),
          });
  return out;
}

export function KeyValueEditor(p: {
  value: KVPair[];
  /** the rows as they are now, and whether every key is one the kind allows, none set twice */
  onChange: (pairs: KVPair[], valid: boolean) => void;
  /** what a key may be: an environment variable (default), an HTTP header, a label, or anything */
  kind?: KVKind;
  /** its accessible name */
  label: string;
  /** allow showing and hiding values on screen */
  secrets?: boolean;
  /** per-row controls below the pair, e.g. where a new app will store the value */
  rowDetail?: (pair: KVPair, update: (patch: Partial<KVPair>) => void) => ReactNode;
  /** Apply the creation form's storage defaults to newly pasted rows. */
  storePastedSecrets?: boolean;
  /**
   * the values are the text of an env file, quotes included, as this reader takes them (lib/env-text); otherwise each is
   * just what it says, and a pasted line's quotes are dropped
   */
  text?: EnvReader;
  /** each variable is one line where this goes (a swarm's env file, a sandbox): a value with a line break is refused */
  oneLine?: boolean;
  /** rows can be moved (default true) */
  reorder?: boolean;
  readOnly?: boolean;
}) {
  const id = useId();
  const kind = p.kind ?? 'env';
  const reorder = p.reorder !== false && !p.readOnly;
  const pairs = p.value;
  const problems = problemsOf(pairs, kind, p.oneLine);
  // Overrides affect only this view, never the serialized variables.
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  // what a screen reader is told after a move, a paste or a removal
  const [said, setSaid] = useState('');
  // the row a grip was pressed on (only that row drags, so text in the fields selects as it should)
  const [armed, setArmed] = useState<number | null>(null);
  const dragFrom = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);
  // the field to focus once the rows have drawn (a moved row, a new one)
  const focusNext = useRef<{ id: string; field: 'key' | 'value' | 'grip' } | null>(null);
  useLayoutEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    focusNext.current = null;
    host.current?.querySelector<HTMLElement>(`[data-kv-row="${f.id}"] [data-kv-field="${f.field}"]`)?.focus();
  });

  const rowLabel = (x: KVPair, i: number) => x.key.trim() || t('ui.kvRow', { n: i + 1 });
  const emit = (next: KVPair[]) => p.onChange(next, problemsOf(next, kind, p.oneLine).size === 0);
  const put = (i: number, patch: Partial<KVPair>) => emit(pairs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const add = () => {
    const row = { id: kvId(), key: '', value: '', secret: false };
    focusNext.current = { id: row.id, field: 'key' };
    emit([...pairs, row]);
  };
  const remove = (i: number) => {
    const gone = pairs[i]!;
    setSaid(t('ui.kvRemoved', { label: rowLabel(gone, i) }));
    const next = pairs.filter((_, j) => j !== i);
    // focus stays in the list: the row that took its place, else the one above
    const near = next[i] ?? next[i - 1];
    if (near) focusNext.current = { id: near.id, field: 'key' };
    emit(next);
  };
  const move = (from: number, to: number, field: 'key' | 'value' | 'grip') => {
    const x = pairs[from];
    if (!x) return;
    if (to < 0 || to >= pairs.length) return setSaid(t('ui.kvCantMove', { label: rowLabel(x, from) }));
    if (to === from) return;
    const next = [...pairs];
    next.splice(from, 1);
    next.splice(to, 0, x);
    focusNext.current = { id: x.id, field };
    setSaid(t('ui.kvMoved', { label: rowLabel(x, from), n: to + 1, count: pairs.length }));
    emit(next);
  };
  /** a paste of several KEY=value lines into a row: the row takes the first, a new row each for the rest */
  const paste = (i: number, text: string): boolean => {
    if (!/[\r\n]/.test(text.trim()) || !isPairs(text)) return false;
    // a line with no "=" is kept to be mended, as a value, so it never shows in a key or an error's words
    const got = readEnv(pastedText(text), p.text ?? 'compose', kvId).rows.map((r) =>
      r.source!.sep ? { key: r.key, value: p.text ? r.value : unquoted(r.value) } : { key: '', value: r.key },
    );
    const filled = got.map((g, j) => ({
      id: j === 0 ? pairs[i]!.id : kvId(),
      key: g.key,
      value: g.value,
      secret: !g.key || (j === 0 && pairs[i]?.secret) || secretLooking(g.key, g.value),
      store:
        (j === 0 ? pairs[i]?.store : undefined) ??
        (!!p.storePastedSecrets && !!g.value && !hasSecretRef(g.value) && secretLooking(g.key, g.value)),
    }));
    setHidden((h) => ({ ...h, [filled[0]!.id]: !!filled[0]!.secret }));
    setSaid(t('ui.kvFilled', { n: filled.length }));
    emit([...pairs.slice(0, i), ...filled, ...pairs.slice(i + 1)]);
    return true;
  };
  const rowKeys = (i: number, field: 'key' | 'value' | 'grip') => (e: KeyboardEvent<HTMLElement>) => {
    if (!reorder) return;
    // Alt+↑/↓ anywhere in a row moves it; on the grip, the arrows alone do
    if (!(e.altKey || field === 'grip') || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(i, e.key === 'ArrowUp' ? i - 1 : i + 1, field);
  };

  return (
    <div ref={host} role="group" aria-label={p.label} className="grid min-w-0 gap-1.5">
      {pairs.length ? (
        <div
          aria-hidden="true"
          className={cn(
            'grid items-center gap-2 px-0.5 text-meta font-medium text-muted-foreground',
            reorder ? 'grid-cols-[1.75rem_minmax(0,2fr)_minmax(0,3fr)_auto]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]',
          )}
        >
          {reorder ? <span /> : null}
          <span>{t('ui.kvKey')}</span>
          <span>{t('ui.kvValue')}</span>
          <span />
        </div>
      ) : null}
      <ul className="grid min-w-0 gap-1.5">
        {pairs.map((x, i) => {
          const label = rowLabel(x, i);
          const problem = problems.get(x.id);
          const masked = !!p.secrets && (hidden[x.id] ?? !!x.secret);
          const problemId = problem ? `${id}-error-${i}` : undefined;
          return (
            <li
              key={x.id}
              data-kv-row={x.id}
              draggable={reorder && armed === i}
              onDragStart={(e) => {
                dragFrom.current = i;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', label);
              }}
              onDragOver={(e) => {
                if (dragFrom.current === null) return;
                e.preventDefault();
                setOver(i);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragFrom.current;
                dragFrom.current = null;
                setOver(null);
                setArmed(null);
                if (from !== null) move(from, i, 'grip');
              }}
              onDragEnd={() => {
                dragFrom.current = null;
                setOver(null);
                setArmed(null);
              }}
              className={cn('grid min-w-0 gap-1 rounded-md', over === i && dragFrom.current !== i && 'bg-mark-wash')}
            >
              <div
                className={cn(
                  // (a hidden value of several lines says so under it: the row stays in line at its top)
                  'grid min-w-0 items-start gap-2',
                  reorder ? 'grid-cols-[1.75rem_minmax(0,2fr)_minmax(0,3fr)_auto]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]',
                )}
              >
                {reorder ? (
                  <button
                    type="button"
                    data-kv-field="grip"
                    aria-label={t('ui.kvReorder', { label })}
                    title={t('ui.kvReorder', { label })}
                    onPointerDown={() => setArmed(i)}
                    onPointerUp={() => setArmed(null)}
                    onKeyDown={rowKeys(i, 'grip')}
                    className="inline-flex size-7 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring active:cursor-grabbing"
                  >
                    <GripVerticalIcon aria-hidden="true" className="size-4" />
                  </button>
                ) : null}
                <Input
                  data-kv-field="key"
                  size="sm"
                  value={x.key}
                  readOnly={p.readOnly}
                  aria-label={t('apppage.envKeyOfRow', { n: i + 1 })}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={problemId}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  onChange={(e) => put(i, { key: e.currentTarget.value })}
                  onPaste={(e) => {
                    if (!p.readOnly && paste(i, e.clipboardData.getData('text'))) e.preventDefault();
                  }}
                  onKeyDown={rowKeys(i, 'key')}
                />
                <ValueField
                  hooks={{ 'data-kv-field': 'value' }}
                  size="sm"
                  secret={!!p.secrets}
                  shown={!masked}
                  value={x.value}
                  readOnly={p.readOnly}
                  placeholder={t('ui.kvValuePlaceholder')}
                  ariaLabel={t('apppage.envValueOf', { label })}
                  onInput={(v) => {
                    // a key or a certificate just pasted: never left standing in the clear
                    if (severalLines(v) && !severalLines(x.value)) setHidden((h) => ({ ...h, [x.id]: true }));
                    put(i, { value: v });
                  }}
                  onPasteText={(text) => paste(i, text)}
                  onKeyDown={rowKeys(i, 'value')}
                />
                <div className="flex items-center gap-0.5">
                  {p.secrets ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={masked ? t('ui.kvReveal', { label }) : t('ui.kvHide', { label })}
                      title={masked ? t('ui.kvReveal', { label }) : t('ui.kvHide', { label })}
                      onClick={() => setHidden((h) => ({ ...h, [x.id]: !masked }))}
                    >
                      {masked ? <EyeIcon aria-hidden="true" /> : <EyeOffIcon aria-hidden="true" />}
                    </Button>
                  ) : null}
                  {!p.readOnly ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('parts.removePath', { path: label })}
                      title={t('parts.removePath', { path: label })}
                      onClick={() => remove(i)}
                    >
                      <CloseIcon aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </div>
              {problem ? (
                <p id={problemId} className={cn('flex flex-wrap items-center gap-x-2 text-ui text-destructive-text', reorder && 'ps-9')}>
                  <span>{problem.words}</span>
                  {problem.fix && !p.readOnly ? (
                    <Button variant="link" size="xs" className="font-mono" onClick={() => put(i, { key: problem.fix! })}>
                      {t('ui.kvUseFix', { key: problem.fix })}
                    </Button>
                  ) : null}
                </p>
              ) : null}
              {p.rowDetail?.(x, (patch) => {
                if (patch.store) setHidden((h) => ({ ...h, [x.id]: true }));
                put(i, patch);
              })}
            </li>
          );
        })}
      </ul>
      {!p.readOnly ? (
        <div>
          <Button variant="ghost" size="sm" onClick={add}>
            <PlusIcon aria-hidden="true" />
            {t('ui.kvAdd')}
          </Button>
        </div>
      ) : null}
      <span role="status" aria-live="polite" className="sr-only">
        {said}
      </span>
    </div>
  );
}

/** a value that is a secret's reference, or a key that names one, starts masked */
const secretLooking = (key: string, value: string) => hasSecretRef(value) || /(secret|password|token|key)/i.test(key);

/**
 * An environment's text (an app's, a sandbox's) as a draft of rows: what nobody changed is saved as it was written
 * (lib/env-text). `hold` says what keeps the rows from being saved, as the rows themselves do.
 */
export function useEnvDraft(saved: string | undefined, reader: EnvReader) {
  const d = useValueDraft<EnvDoc<KVPair>>(
    saved ?? '',
    (s) => {
      const doc = readEnv(s, reader, kvId);
      return { ...doc, rows: doc.rows.map((r) => ({ ...r, secret: secretLooking(r.key, r.value) })) };
    },
    writeEnv,
  );
  const rows = d.value.rows;
  // (what was saved with a problem holds nothing: only a change is asked to be right)
  const problems = d.dirty ? problemsOf(rows, 'env', reader === 'lines').size : 0;
  return {
    rows,
    set: (next: KVPair[]) => d.set(withRows(d.value, next)),
    text: writeEnv(d.value),
    dirty: d.dirty,
    reset: d.reset,
    conflictBar: d.conflictBar,
    hold: problems ? t('ui.kvHold', { n: problems }) : undefined,
  };
}

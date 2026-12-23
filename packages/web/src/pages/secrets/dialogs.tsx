/**
 * The Secrets list's dialogs (Move is the kit's):
 *
 *   NewSecret       name, folder, secret or plain, a value per environment the person may write (typed, or Generate),
 *                   what it is for; closing it with something typed asks first. One CreateSecret, then one SetSecrets per further environment (a protected one waits).
 *   Import          a pasted .env text into an environment and folder: first what it would do (new, changed, the same:
 *                   Core compares digests, no value leaves), then one change.
 *   Export          the chosen names' values in an environment as .env, JSON or YAML: each secret read as the eye reads
 *                   it (after the secrets password when one is set; one RevealSecret each, recorded), plain values as
 *                   listed; then Copy or Download. What was read leaves the page when the dialog closes.
 *   NewEnvironment  a name (or one of Core's suggestions), its slug, Protected.
 */
import { focusWhenScrollable } from '../../lib/scroll-focus';
import { errorText, type WriteResult } from '../../lib/api';
import { useEffect, useId, useRef, useState } from 'react';
import { secretRef } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import { BracesIcon, CheckIcon, DownloadIcon, LockIcon, PencilIcon, PlusIcon, RefreshIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { secretsHidden, unlockSecrets } from '../../lib/secrets';
import { useValue } from '../../lib/signal';
import { useTurn } from '../../lib/turn';
import {
  BASE,
  createEnvironment,
  createSecret,
  holds,
  importSecrets,
  NAME_RE,
  normFolder,
  revealSecret,
  setValue,
  type SecretEnv,
  type StoredSecret,
} from '../../lib/secret-api';
import { TextField } from '../../components/ConfigForm';
import { ValueField } from '../../components/ValueField';
import { Why } from '../../components/why';
import { useAsk } from '../../components/AskFirst';
import { act, EnvName, pendingToast } from './kit';
import { saveEnvironments, type SecretSave } from './save-environments';
import { Msg, t } from '../../i18n';

/** a .env text (code, not language) */
const ENV_EXAMPLE = 'DB_PASSWORD=s3cret\nLOG_LEVEL=info'; // i18n-ignore: code
const done = (title: string) => toast.success(title, { timeout: 1800 });

/** true on the render a dialog opens (its fields start afresh then) */
function useOpened(open: boolean, reset: () => void) {
  const was = useRef(false);
  useEffect(() => {
    if (open && !was.current) reset();
    was.current = open;
    // reset reads the props of the render that opened it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

/** a field's label, the field, and its rule or hint under it */
function Field({
  label,
  id,
  rule,
  hint,
  children,
}: {
  label: string;
  id: string;
  rule?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {rule ? (
        <span role="alert" className="text-meta text-destructive-text">
          {rule}
        </span>
      ) : hint ? (
        <span className="text-meta text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

/** an environment to pick, by its name (a protected one says so) */
function EnvSelect({
  id,
  envs,
  value,
  disabled,
  onChange,
}: {
  id: string;
  envs: SecretEnv[];
  value: string;
  disabled?: boolean;
  onChange: (slug: string) => void;
}) {
  return (
    <Select<string>
      disabled={disabled}
      items={envs.map((e) => ({ value: e.slug, label: e.name }))}
      value={value}
      onValueChange={(v) => v !== null && onChange(v)}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {envs.map((e) => (
          <SelectItem key={e.slug} value={e.slug}>
            <EnvName env={e} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ---------------------------------------------------------------- a new secret */

/** Escape, a press outside or the X on a dialog with something typed that is not saved: asked first, as leaving a creation flow is. */
function useLeave(typed: boolean, close: () => void) {
  const { ask, Asking } = useAsk();
  const asked = useRef(false);
  const leave = async () => {
    if (asked.current) return;
    if (typed) {
      asked.current = true;
      const go = await ask({
        title: t('parts.leaveWithoutSaving'),
        body: t('parts.whatYouChangedHereIs'),
        confirm: t('parts.leaveWithoutSaving2'),
        cancel: t('parts.keepEditing'),
        danger: true,
      });
      asked.current = false;
      if (!go) return;
    }
    close();
  };
  return { leave, Asking };
}

export function NewSecret({
  open,
  folder: at,
  envs,
  onClose,
  onMade,
}: {
  open: boolean;
  folder: string;
  envs: SecretEnv[];
  onClose: () => void;
  onMade: (id: string | null) => void;
}) {
  const ids = useId();
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('/');
  const [secret, setSecret] = useState(true);
  const [description, setDescription] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [gen, setGen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState<SecretSave>();
  const [error, setError] = useState('');
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (partial || error) notice.current?.focus();
  }, [partial, error]);
  useOpened(open, () => {
    setFolder(at);
    setName('');
    setDescription('');
    setSecret(true);
  });
  const clear = () => {
    setName('');
    setFolder('/');
    setDescription('');
    setValues({});
    setGen({});
    setPartial(undefined);
    setError('');
  };
  const close = () => {
    if (busy) return;
    clear();
    // A partial save has already changed the list. Refresh it without opening the secret.
    if (partial) onMade(null);
    else onClose();
  };
  // (Cancel says itself what it does)
  const valued = Object.values(values).some(Boolean) || Object.values(gen).some(Boolean);
  // (after a partial save its name and place are saved: only a value still to be saved can be lost)
  const typed = valued || (!partial && !!(name || description || folder !== at));
  const { leave, Asking } = useLeave(typed, close);
  const writable = envs.filter((e) => holds(e.may, 'Manage'));
  const rows = partial?.rows ?? writable.map((env) => ({ env, status: 'new' as const }));
  const entered = (slug: string) => gen[slug] || !!values[slug];
  const path = normFolder(folder);
  const nameOk = NAME_RE.test(name) && name.length <= 120;
  const why = !name
    ? t('parts.aNameIsNeeded')
    : !nameOk
      ? t('secrets.nameRule')
      : !path
        ? t('secrets.folderRule')
        : rows.some((r) => r.status === 'failed' && !entered(r.env.slug))
          ? t('secrets.retryNeedsValue')
          : undefined;
  const make = async () => {
    if (why || busy || !path) return;
    const targets = writable.filter((e) => entered(e.slug));
    if (!partial && !targets.length) {
      const base = writable.find((e) => e.slug === BASE) ?? writable[0];
      if (!base) return;
      targets.push(base);
    }
    const input = (env: string) => ({ env, path, name, ...(gen[env] ? { generate: true } : { value: values[env] ?? '' }) });
    setError('');
    setBusy(true);
    let result: SecretSave;
    try {
      result = await saveEnvironments({
        targets,
        previous: partial,
        create: (env) => createSecret({ ...input(env), is_secret: secret, description }),
        set: (env) => setValue(input(env)),
        errorText,
      });
    } catch (e) {
      setError(errorText(e));
      return;
    } finally {
      setBusy(false);
    }
    const failed = result.rows.filter((r) => r.status === 'failed');
    if (failed.length) {
      setValues(Object.fromEntries(failed.map(({ env }) => [env.slug, values[env.slug] ?? ''])));
      setGen(Object.fromEntries(failed.map(({ env }) => [env.slug, !!gen[env.slug]])));
      setPartial(result);
      return;
    }
    clear();
    if (result.rows.some((r) => r.status === 'saved')) done(t('secrets.madeName', { name }));
    for (const r of result.rows) if (r.status === 'pending') pendingToast(r.env.name);
    onMade(result.id);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && void leave()}>
      <DialogContent className="min-w-0 max-w-xl grid-cols-1 wrap-anywhere max-sm:p-4" showCloseButton={!busy} data-new-secret-dialog="">
        <Asking />
        <DialogHeader>
          <DialogTitle>{secret ? t('secrets.newSecret') : t('secrets.newPlainValue')}</DialogTitle>
          <DialogDescription>
            {partial ? t('secrets.partialSaveLine') : secret ? t('secrets.secretLine') : t('secrets.plainLine')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 grid-cols-1 gap-4" aria-busy={busy}>
          {error || partial ? (
            <p ref={notice} tabIndex={-1} role="alert" className="text-ui font-medium text-destructive-text">
              {error || t('secrets.partialSave', { name })}
            </p>
          ) : null}
          {!partial ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t('secrets.name')} id={`${ids}-name`} rule={name && !nameOk ? t('secrets.nameRule') : undefined}>
                <TextField
                  id={`${ids}-name`}
                  value={name}
                  disabled={busy}
                  onInput={(v) => setName(v.replace(/\s+/g, '_'))}
                  onEnter={() => void make()}
                  mono
                  autoFocus
                  placeholder="DB_PASSWORD"
                  invalid={!!name && !nameOk}
                />
              </Field>
              <Field label={t('secrets.folder')} id={`${ids}-folder`} rule={path ? undefined : t('secrets.folderRule')}>
                <TextField id={`${ids}-folder`} value={folder} onInput={setFolder} disabled={busy} mono placeholder="/" invalid={!path} />
              </Field>
            </div>
          ) : null}
          {nameOk && path ? (
            <p className="text-meta text-muted-foreground">
              <Msg
                k="secrets.useItAs"
                values={{
                  ref: <code className="font-mono text-foreground">{secretRef(name)}</code>,
                  abs: <code className="font-mono text-foreground">{secretRef(`${path === '/' ? '' : path}/${name}`)}</code>,
                }}
              />
            </p>
          ) : null}
          {!partial ? (
            <div className="grid min-w-0 gap-1.5">
              <Label id={`${ids}-kind`}>{t('secrets.kind')}</Label>
              <SegmentedControl
                aria-labelledby={`${ids}-kind`}
                size="sm"
                value={secret ? 'secret' : 'plain'}
                disabled={busy}
                onValueChange={(v) => setSecret(v === 'secret')}
                className="w-fit max-w-full"
              >
                <SegmentedControlItem value="secret">
                  <LockIcon aria-hidden="true" />
                  {t('secrets.secret')}
                </SegmentedControlItem>
                <SegmentedControlItem value="plain">
                  <BracesIcon aria-hidden="true" />
                  {t('secrets.plain')}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}
          <div role="group" aria-labelledby={`${ids}-vals`} className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3">
            <span id={`${ids}-vals`} className="text-ui font-medium">
              {t('secrets.valuesPerEnvironment')}
            </span>
            {rows.map((row) => {
              const e = row.env;
              const saved = row.status === 'saved' || row.status === 'pending';
              return (
                <div
                  key={e.slug}
                  role="group"
                  aria-labelledby={`${ids}-env-${e.slug}`}
                  aria-describedby={row.status === 'failed' ? `${ids}-error-${e.slug}` : undefined}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 sm:grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto]"
                  data-env-value={e.slug}
                >
                  <span
                    id={`${ids}-env-${e.slug}`}
                    className="min-w-0 text-ui text-muted-foreground [&>span]:max-w-full [&_.truncate]:whitespace-normal"
                  >
                    <EnvName env={e} />
                  </span>
                  {saved ? (
                    <span
                      className={cn(
                        'text-ui max-sm:col-span-full sm:col-span-2',
                        row.status === 'pending' ? 'text-warning-text' : 'text-success-text',
                      )}
                    >
                      {row.status === 'pending' ? t('secrets.awaitingApproval') : t('parts.saved')}
                    </span>
                  ) : (
                    <>
                      <div className="min-w-0 max-sm:col-span-full max-sm:row-start-2">
                        {gen[e.slug] ? (
                          <span className="inline-flex min-h-8 items-center gap-1.5 text-ui text-muted-foreground">
                            <RefreshIcon aria-hidden="true" className="size-4 shrink-0" />
                            {t('secrets.generatedOnSave')}
                          </span>
                        ) : (
                          <ValueField
                            ariaLabel={t('secrets.valueIn', { env: e.name })}
                            value={values[e.slug] ?? ''}
                            disabled={busy}
                            onInput={(v) => setValues((x) => ({ ...x, [e.slug]: v }))}
                            secret={secret}
                            placeholder={e.slug === BASE ? t('secrets.everyEnvironment') : t('secrets.fromBaseWhenEmpty')}
                          />
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="max-sm:col-start-2 max-sm:row-start-1"
                        disabled={busy}
                        onClick={() => setGen((g) => ({ ...g, [e.slug]: !g[e.slug] }))}
                      >
                        {gen[e.slug] ? <PencilIcon aria-hidden="true" /> : <RefreshIcon aria-hidden="true" />}
                        {gen[e.slug] ? t('secrets.type') : t('secrets.generate')}
                      </Button>
                      {row.status === 'failed' ? (
                        <p id={`${ids}-error-${e.slug}`} className="col-span-full text-meta text-destructive-text">
                          {t('secrets.valueNotSaved', { error: row.error })}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>
              );
            })}
            {!partial && writable.some((e) => e.protected) ? (
              <p className="text-meta text-muted-foreground">{t('secrets.protectedWaits')}</p>
            ) : null}
          </div>
          {!partial ? (
            <Field label={t('secrets.whatItIsFor')} id={`${ids}-desc`}>
              <TextField
                id={`${ids}-desc`}
                value={description}
                disabled={busy}
                onInput={setDescription}
                onEnter={() => void make()}
                placeholder={t('secrets.descriptionExample')}
              />
            </Field>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {partial ? t('secrets.close') : t('secrets.cancel')}
          </Button>
          <Why why={why}>
            <Button working={busy} onClick={() => void make()} data-make-secret="">
              {partial ? <RefreshIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
              {partial ? t('secrets.retryFailed') : secret ? t('secrets.makeSecret') : t('secrets.makeValue')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- import */

type Preview = WriteResult<'ImportSecrets'>['changes'];

export function Import({
  open,
  folder: at,
  envs,
  onClose,
  onDone,
}: {
  open: boolean;
  folder: string;
  envs: SecretEnv[];
  onClose: () => void;
  onDone: () => void;
}) {
  const ids = useId();
  const writable = envs.filter((e) => holds(e.may, 'Manage'));
  const [env, setEnv] = useState(BASE);
  const [folder, setFolder] = useState('/');
  const [text, setText] = useState('');
  const [secret, setSecret] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  /** the lines of the text Core could not read, by number: shown from the text here (Core sends no line back) */
  const [unread, setUnread] = useState<number[]>([]);
  const [busy, setBusy] = useState<false | 'look' | 'apply'>(false);
  useOpened(open, () => {
    setFolder(at);
    setText('');
    setPreview(null);
    setBusy(false);
    setSecret(true);
    setEnv(writable.find((e) => e.slug === BASE)?.slug ?? writable[0]?.slug ?? BASE);
  });
  // a change of what would be imported asks again, also while its preview is on the way: what is imported is what was
  // previewed (and it cannot change while it is imported)
  const turn = useTurn(open, env, folder, text, secret);
  const applying = busy === 'apply';
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPreview(null);
      setBusy(false);
    };
  const path = normFolder(folder);
  const look = async () => {
    if (!path || !text.trim() || busy) return;
    const mine = turn();
    setBusy('look');
    const r = await act(() => importSecrets({ env, path, text, is_secret: secret, dry_run: true }));
    if (!mine()) return;
    setBusy(false);
    if (!r) return;
    setUnread((r as { unread?: number[] }).unread ?? []);
    setPreview(r.changes);
  };
  const lines = text.split(/\r\n?|\n/);
  const counts = {
    new: (preview ?? []).filter((x) => x.kind === 'new').length,
    changed: (preview ?? []).filter((x) => x.kind === 'changed').length,
    same: (preview ?? []).filter((x) => x.kind === 'same').length,
  };
  const apply = async () => {
    if (!path || busy || !(counts.new + counts.changed)) return;
    setBusy('apply');
    const r = await act(() => importSecrets({ env, path, text, is_secret: secret }));
    setBusy(false);
    if (!r) return;
    const e = envs.find((x) => x.slug === env);
    if (r.status === 'pending') pendingToast(e?.name ?? env);
    else done(t('secrets.importedN', { n: counts.new + counts.changed }));
    onDone();
  };
  // a pasted file is gone with the dialog: asked first, as New secret does
  const { leave, Asking } = useLeave(!!text.trim(), onClose);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !applying && void leave()}>
      <DialogContent className="max-w-2xl" data-import-dialog="">
        <Asking />
        <DialogHeader>
          <DialogTitle>{t('secrets.importEnv')}</DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('secrets.environment')} id={`${ids}-env`}>
              <EnvSelect id={`${ids}-env`} envs={writable} value={env} disabled={applying} onChange={change(setEnv)} />
            </Field>
            <Field label={t('secrets.folder')} id={`${ids}-folder`} rule={path ? undefined : t('secrets.folderRule')}>
              <TextField id={`${ids}-folder`} value={folder} onInput={change(setFolder)} disabled={applying} mono invalid={!path} />
            </Field>
          </div>
          <Field label={t('secrets.dotenvText')} id={`${ids}-text`}>
            <Textarea
              id={`${ids}-text`}
              value={text}
              disabled={applying}
              onValueChange={(v) => change(setText)(String(v))}
              minRows={6}
              maxRows={14}
              spellCheck={false}
              autoComplete="off"
              placeholder={ENV_EXAMPLE}
              className="font-mono text-meta"
            />
          </Field>
          <div className="flex items-start gap-3">
            <Switch id={`${ids}-secret`} checked={secret} disabled={applying} onCheckedChange={change(setSecret)} className="mt-0.5" />
            <div className="grid gap-0.5">
              <Label htmlFor={`${ids}-secret`}>{t('secrets.importAsSecrets')}</Label>
              <span className="text-meta text-muted-foreground">{t('secrets.importSecretLine')}</span>
            </div>
          </div>
          {preview ? (
            <div role="group" aria-labelledby={`${ids}-preview`} className="grid gap-2 rounded-lg border border-border p-3" data-preview="">
              <span id={`${ids}-preview`} className="text-ui font-medium">
                {t('secrets.previewCounts', { n: counts.new, c: counts.changed, s: counts.same })}
              </span>
              <ul className="grid max-h-60 gap-1 overflow-y-auto" role="list">
                {preview.map((x) => {
                  const Mark = x.kind === 'new' ? PlusIcon : x.kind === 'changed' ? PencilIcon : CheckIcon;
                  return (
                    <li key={x.key} className="flex min-w-0 items-center gap-2 text-ui" data-kind={x.kind}>
                      <Mark
                        aria-hidden="true"
                        className={cn('size-3.5 shrink-0', x.kind === 'new' ? 'text-success-text' : 'text-muted-foreground')}
                      />
                      <code className="min-w-0 truncate font-mono font-medium">{x.key}</code>
                      <span className="text-muted-foreground">
                        {x.made_secret
                          ? t('secrets.lineBecomesSecret')
                          : x.kind === 'new'
                            ? t('secrets.lineNew')
                            : x.kind === 'changed'
                              ? t('secrets.lineChanged')
                              : t('secrets.lineSame')}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {preview.some((x) => x.made_secret) ? (
                <p className="border-t border-border pt-2 text-meta text-warning-text" data-import-made-secret="">
                  {t('secrets.importMakesSecrets')}
                </p>
              ) : null}
              {unread.length ? (
                <div className="grid gap-1 border-t border-border pt-2" data-import-unread="">
                  <span className="text-ui font-medium text-warning-text">{t('secrets.linesNotRead', { n: unread.length })}</span>
                  <ul className="grid max-h-40 gap-1 overflow-y-auto" role="list">
                    {unread.map((n) => (
                      <li key={n} className="flex min-w-0 gap-2 text-meta">
                        <span className="shrink-0 text-muted-foreground tabular-nums">{t('secrets.lineN', { n })}</span>
                        <code className="min-w-0 truncate font-mono">{lines[n - 1]}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={applying}>
            {t('secrets.cancel')}
          </Button>
          {preview ? (
            <Why why={counts.new + counts.changed ? undefined : t('secrets.importN', { n: 0 })}>
              <Button working={applying} onClick={() => void apply()} data-import-apply="">
                {t('secrets.importN', { n: counts.new + counts.changed })}
              </Button>
            </Why>
          ) : (
            <Why why={!path ? t('secrets.folderRule') : !text.trim() ? t('secrets.pasteEnvFirst') : undefined}>
              <Button working={!!busy} onClick={() => void look()} data-import-preview="">
                {t('secrets.preview')}
              </Button>
            </Why>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- export */

type Format = 'dotenv' | 'json' | 'yaml';
/** the formats' names (code, not language) */
const FORMATS: { value: Format; label: string }[] = [
  { value: 'dotenv', label: '.env' }, // i18n-ignore: a file format's name
  { value: 'json', label: 'JSON' }, // i18n-ignore: a file format's name
  { value: 'yaml', label: 'YAML' }, // i18n-ignore: a file format's name
];
const quote = (v: string) =>
  /^[A-Za-z0-9_@%+=:,./-]*$/.test(v) ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\$/g, '\\$')}"`;
/** plain only where every YAML reader takes it for these very characters: it starts as a word and is none of YAML's own */
const yamlValue = (v: string) =>
  /^[A-Za-z][\w./-]*$/.test(v) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(v) ? v : JSON.stringify(v);
function writeValues(values: [string, string][], f: Format): string {
  if (f === 'json') return `${JSON.stringify(Object.fromEntries(values), null, 2)}\n`;
  if (f === 'yaml') return values.map(([k, v]) => `${k}: ${yamlValue(v)}\n`).join('');
  return values.map(([k, v]) => `${k}=${quote(v)}\n`).join('');
}

export function Export({ open, items, envs, onClose }: { open: boolean; items: StoredSecret[]; envs: SecretEnv[]; onClose: () => void }) {
  const ids = useId();
  const [env, setEnv] = useState(BASE);
  const [format, setFormat] = useState<Format>('dotenv');
  const [text, setText] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const exportBtn = useRef<HTMLButtonElement>(null);
  useOpened(open, () => {
    setText(null);
    setSkipped([]);
  });
  // what was read leaves the page with the dialog, and with the session
  const hidden = useValue(secretsHidden);
  useEffect(() => {
    setText(null);
    setBusy(false);
  }, [open, hidden]);
  // values read for one environment or format are never shown, named or downloaded as another's
  const turn = useTurn(open, hidden, env, format);
  const choose =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setText(null);
      setBusy(false);
    };
  const make = async () => {
    if (busy) return;
    const e = env;
    const mine = turn();
    // a secret's value is read as the eye reads it: after the secrets password, one at a time, each recorded
    if (items.some((s) => s.is_secret && s.values[e]) && !(await unlockSecrets(() => exportBtn.current ?? undefined))) return;
    if (!mine()) return;
    setBusy(true);
    const out: [string, string][] = [];
    const left: string[] = [];
    for (const s of items) {
      const v = s.values[e];
      if (!v) {
        left.push(s.name);
        continue;
      }
      if (!s.is_secret) {
        out.push([s.name, v.value ?? '']);
        continue;
      }
      if (!s.access[e]?.reveal) {
        left.push(s.name);
        continue;
      }
      const value = await act(() => revealSecret({ id: s.id, env: e }));
      if (!mine()) return;
      if (typeof value === 'string') out.push([s.name, value]);
      else left.push(s.name);
    }
    setBusy(false);
    setSkipped(left);
    setText(writeValues(out, format));
  };
  const download = () => {
    const blob = new Blob([text ?? ''], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = format === 'dotenv' ? `${env}.env` : `${env}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl" data-export-dialog="">
        <DialogHeader>
          <DialogTitle>{t('secrets.exportN', { n: items.length })}</DialogTitle>
          {text === null ? <DialogDescription>{t('secrets.exportLine')}</DialogDescription> : null}
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('secrets.environment')} id={`${ids}-env`}>
              <EnvSelect id={`${ids}-env`} envs={envs} value={env} onChange={choose(setEnv)} />
            </Field>
            <div className="grid gap-1.5">
              <Label id={`${ids}-format`}>{t('secrets.format')}</Label>
              <SegmentedControl
                aria-labelledby={`${ids}-format`}
                value={format}
                onValueChange={(v) => choose(setFormat)(v as Format)}
                className="w-fit"
              >
                {FORMATS.map((f) => (
                  <SegmentedControlItem key={f.value} value={f.value}>
                    {f.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          </div>
          {text !== null ? (
            <>
              <pre
                ref={focusWhenScrollable}
                aria-label={t('secrets.exported')}
                className="focus-visible:focus-ring-inset max-h-72 overflow-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-meta whitespace-pre-wrap break-all"
                data-exported=""
              >
                {text}
              </pre>
              {skipped.length ? (
                <p className="text-meta text-muted-foreground">
                  {t('secrets.exportSkipped', { names: skipped.join(', '), n: skipped.length })}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
        <DialogFooter>
          {text !== null ? (
            <>
              <Button variant="ghost" onClick={onClose}>
                {t('secrets.close')}
              </Button>
              <CopyButton value={text} variant="outline" copiedLabel={t('secrets.copied')}>
                {t('secrets.copy')}
              </CopyButton>
              <Button onClick={download} data-export-download="">
                <DownloadIcon aria-hidden="true" />
                {t('secrets.download')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                {t('secrets.cancel')}
              </Button>
              <Button ref={exportBtn} working={busy} onClick={() => void make()} data-export-make="">
                {t('secrets.export')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- a new environment */

const slugOf = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40);

export function NewEnvironment({
  open,
  suggested,
  onClose,
  onMade,
}: {
  open: boolean;
  suggested: string[];
  onClose: () => void;
  onMade: (slug: string) => void;
}) {
  const ids = useId();
  const [name, setName] = useState('');
  const [guarded, setGuarded] = useState(false);
  const [busy, setBusy] = useState(false);
  useOpened(open, () => {
    setName('');
    setGuarded(false);
  });
  const slug = slugOf(name);
  const make = async () => {
    if (!slug || busy) return;
    setBusy(true);
    const r = await act(
      () => createEnvironment({ name: name.trim(), slug, protected: guarded }),
      t('secrets.madeEnv', { name: name.trim() }),
    );
    setBusy(false);
    if (r) onMade(r.slug);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-new-env-dialog="">
        <DialogHeader>
          <DialogTitle>{t('secrets.newEnvironment')}</DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <Field label={t('secrets.name')} id={`${ids}-name`} hint={slug ? t('secrets.slugIs', { slug }) : undefined}>
            <TextField
              id={`${ids}-name`}
              value={name}
              onInput={setName}
              onEnter={() => void make()}
              autoFocus
              placeholder={suggested[suggested.length - 1] ?? ''}
            />
          </Field>
          {suggested.length ? (
            <div className="flex flex-wrap gap-1.5">
              {suggested.map((s) => (
                <Button
                  key={s}
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setName(s);
                    setGuarded(s === 'Production');
                  }}
                >
                  {s}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex items-start gap-3">
            <Switch id={`${ids}-protected`} checked={guarded} onCheckedChange={setGuarded} className="mt-0.5" />
            <div className="grid gap-0.5">
              <Label htmlFor={`${ids}-protected`}>{t('secrets.protected')}</Label>
              <span className="text-meta text-muted-foreground">{t('secrets.protectedLine')}</span>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('secrets.cancel')}
          </Button>
          <Why why={slug ? undefined : t('parts.aNameIsNeeded')}>
            <Button working={busy} onClick={() => void make()} data-make-env="">
              {t('secrets.makeEnvironment')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

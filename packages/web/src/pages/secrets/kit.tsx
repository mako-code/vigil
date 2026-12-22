/**
 * The pieces the Secrets place's pages share: a value as a cell shows it (masked, with its eye; a plain value as typed),
 * the reference to copy, an environment's name with its lock, a change's lines (names and digests, never values),
 * `act` (a write said by a toast when it lands, and in Core's words when it is refused), and Move (to another folder).
 *
 * A secret's value is read one at a time: the eye asks for the secrets password when one is set and this session has
 * no grant (lib/secrets.ts, the dialog SecretsUnlock that a page mounts), then RevealSecret reads that one value (Core
 * records who read which). It resolves out of its mask (Etro's DecryptText; Reduce motion: at once), stays for 20
 * seconds with Copy beside it, then is masked again. Nothing a value holds is kept once it is masked.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { DecryptText } from '@/etro/ui/decrypt-text';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { EyeIcon, EyeOffIcon, LockIcon, MinusIcon, PencilIcon, PlusIcon } from '@/etro/ui/icons';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { ApiError, ApprovalWaits } from '../../lib/api';
import { failed, succeeded } from '../../lib/outcome';
import { secretsHidden, unlockSecrets } from '../../lib/secrets';
import { useValue } from '../../lib/signal';
import { useTurn } from '../../lib/turn';
import {
  moveSecret,
  NAME_RE,
  normFolder,
  revealSecret,
  type Change,
  type ChangeLine,
  type ChangeNote,
  type Generator,
  type SecretEnv,
  type StoredSecret,
  type Target,
} from '../../lib/secret-api';
import { dateTime } from '../../lib/format';
import { TextField } from '../../components/ConfigForm';
import { Why } from '../../components/why';
import { t, tk } from '../../i18n';

/** a write, said when it lands (`done`), and refused in Core's words; undefined when it did not go through */
export async function act<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    succeeded('secrets');
    if (done) toast.success(done, { timeout: 1800 });
    return r;
  } catch (e) {
    // nothing failed: the change waits for someone else's approval (unprotecting an environment), said once by lib/approvals
    if (e instanceof ApprovalWaits) return undefined;
    failed('secrets', { title: t('secrets.thatDidNotGoThrough'), body: e instanceof ApiError ? e.message : String(e) });
    return undefined;
  }
}

/** what a change that waits is said as, once it was asked for */
export const pendingToast = (env: string) =>
  toast.info(t('secrets.waitsInEnv', { env }), { description: t('secrets.waitsLine'), timeout: 4200 });

/** An environment's name, with its lock when it is protected. */
export function EnvName({ env }: { env: Pick<SecretEnv, 'name' | 'protected'> | undefined }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1">
      <span className="truncate" title={env?.name}>
        {env?.name ?? ''}
      </span>
      {env?.protected ? (
        <span className="inline-flex shrink-0 text-muted-foreground" title={t('secrets.protectedLine')}>
          <LockIcon size={14} aria-hidden="true" />
          <span className="sr-only">{t('secrets.protected')}</span>
        </span>
      ) : null}
    </span>
  );
}

/** `${{ secrets.NAME }}` (or `${{ secrets['/folder/NAME'] }}`) with a button that copies it */
export function Reference({ text }: { text: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <code className="truncate font-mono text-meta">{text}</code>
      <CopyButton
        value={text}
        variant="ghost"
        size="icon-sm"
        aria-label={t('secrets.copyRef', { ref: text })}
        title={t('secrets.copyRef', { ref: text })}
        copiedLabel={t('secrets.copied')}
      />
    </span>
  );
}

const MASK_LENGTH = 8;
const SHOWN_FOR_MS = 20_000;

/**
 * One value in one place: a secret masked with its eye (only for who may reveal it there), a plain value as typed.
 * `id` and `env` (and `target`, `version`) say which value the eye reads.
 */
export function Value(p: { id: string; env: string; is_secret: boolean; plain?: string; reveal?: boolean; target?: Target; name: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const eye = useRef<HTMLButtonElement>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hide.current), []);
  const hidden = useValue(secretsHidden);
  // a different value (another environment or target) starts masked, and so does each once secrets are locked again or the
  // session is over
  useEffect(() => {
    clearTimeout(hide.current);
    setRevealed(false);
    setShown(null);
    setBusy(false);
  }, [p.id, p.env, p.target?.type, p.target?.id, hidden]);
  const turn = useTurn(p.id, p.env, p.target?.type, p.target?.id, hidden);
  const mask = () => {
    clearTimeout(hide.current);
    setRevealed(false);
  };
  const reveal = async () => {
    if (busy) return;
    if (revealed) return mask();
    const mine = turn();
    if (!(await unlockSecrets(() => eye.current ?? undefined)) || !mine()) return;
    setBusy(true);
    const v = await act(() => revealSecret({ id: p.id, env: p.env, ...(p.target ? { target: p.target } : {}) }));
    if (!mine()) return;
    setBusy(false);
    if (typeof v !== 'string') return;
    setShown(v);
    setRevealed(true);
    clearTimeout(hide.current);
    hide.current = setTimeout(mask, SHOWN_FOR_MS);
  };
  if (!p.is_secret)
    return (
      <code className="min-w-0 truncate font-mono text-meta" title={p.plain}>
        {p.plain || t('secrets.emptyValue')}
      </code>
    );
  const label = revealed ? t('secrets.hideName', { name: p.name }) : t('secrets.revealName', { name: p.name });
  return (
    <span className="inline-flex min-w-0 items-center gap-1" data-shown={revealed ? '' : undefined}>
      <DecryptText
        value={shown}
        revealed={revealed}
        length={MASK_LENGTH}
        // the value leaves the page once it is masked again
        onSettle={(open) => {
          if (!open) setShown(null);
        }}
        aria-label={revealed ? undefined : t('secrets.masked')}
        title={revealed && shown ? shown : undefined}
        className="min-w-0 truncate font-mono text-meta"
      />
      {revealed && shown === '' ? <span className="text-meta text-muted-foreground">{t('secrets.emptyValue')}</span> : null}
      {p.reveal ? (
        <>
          <Button
            ref={eye}
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
            data-reveal=""
            aria-disabled={busy || undefined}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              void reveal();
            }}
          >
            {revealed ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          </Button>
          {revealed && shown !== null ? (
            <CopyButton
              value={shown}
              variant="ghost"
              size="icon-sm"
              aria-label={t('secrets.copyValue')}
              title={t('secrets.copyValue')}
              copiedLabel={t('secrets.valueCopied', { name: p.name })}
              onClick={(e) => e.stopPropagation()}
            />
          ) : null}
        </>
      ) : null}
    </span>
  );
}

/** a change's lines: each name, set or removed, from which version to which, its digest (never a value) */
export function ChangeLines({ items, pending }: { items: ChangeLine[]; pending?: boolean }) {
  return (
    <ul className="grid gap-1" role="list">
      {items.map((i, n) => {
        const Mark = i.kind === 'remove' ? MinusIcon : i.prev_version ? PencilIcon : PlusIcon;
        return (
          <li key={`${i.key}-${i.target_name ?? ''}-${n}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
            <Mark
              size={14}
              aria-hidden="true"
              className={cn(
                'shrink-0',
                i.kind === 'remove' ? 'text-destructive-text' : i.prev_version ? 'text-muted-foreground' : 'text-success-text',
              )}
            />
            <code className="font-mono font-medium">{i.key}</code>
            {i.target_name ? <span className="text-muted-foreground">{t('secrets.onTarget', { name: i.target_name })}</span> : null}
            <span className="text-muted-foreground">
              {i.kind === 'remove' ? t('secrets.lineRemoved') : i.prev_version ? t('secrets.lineChanged') : t('secrets.lineNew')}
            </span>
            {/* a new secret has no version to come from: its first one shows once it is applied */}
            {i.prev_version || (!pending && i.version) ? (
              <span className="text-meta tabular-nums text-muted-foreground">
                {i.prev_version
                  ? `v${i.prev_version} → ${pending || !i.version ? t('secrets.newVersion') : `v${i.version}`}`
                  : `v${i.version}`}
              </span>
            ) : null}
            {i.digest && i.kind !== 'remove' ? (
              <code className="font-mono text-meta text-muted-foreground" title={t('secrets.digestLine')}>
                {i.digest}
              </code>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** what Core's own change does, in the reader's language (Core passes it as a code) */
function noteWords(n: ChangeNote | undefined): string {
  if (!n) return '';
  if (n.code === 'rollback') return t('secrets.rolledBack', { v: n.version });
  if (n.code === 'revert') return t('secrets.noteRevert', { when: dateTime(n.of) });
  if (n.snapshot) return t('secrets.noteRestoreSnapshot', { snapshot: n.snapshot });
  return n.at ? t('secrets.noteRestoreAt', { when: dateTime(n.at) }) : '';
}

/** the environment a change was in, by its name, or said to be gone */
export const envNameOf = (c: Change) => c.env_name || t('secrets.aDeletedEnvironment');

/**
 * A change named by what it says: the person's comment when there is one, else what Core's own change does (a
 * rollback, a revert, a restore), else the names it touches (Core's summary is English, for the log).
 */
export const changeTitle = (c: Change) => c.comment || noteWords(c.note) || c.items.map((i) => i.key).join(', ') || envNameOf(c);

/** a quiet empty cell with the words a screen reader says */
export function Dash({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground" aria-label={label} title={label}>
      —
    </span>
  );
}

/** how a value is generated, in words ("a password of 32 letters and digits"). i18n-dynamic: secrets.gen. */
export const genWords = (g?: Generator) =>
  !g?.kind
    ? t('secrets.gen.password', { n: 32 })
    : g.kind === 'uuid'
      ? t('secrets.genUuid')
      : tk(`secrets.gen.${g.kind}`, { n: g.length ?? (g.kind === 'words' ? 6 : 32) });

/**
 * Move one secret (to another folder, and a new name if wanted) or several (to another folder). A reference names a
 * secret by its path, so the dialog says what moving breaks.
 */
export function Move({ open, items, onClose, onDone }: { open: boolean; items: StoredSecret[]; onClose: () => void; onDone: () => void }) {
  const [folder, setFolder] = useState('/');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // a fresh draft each time it opens
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setFolder(items[0]?.path ?? '/');
      setName(items[0]?.name ?? '');
    }
    wasOpen.current = open;
  }, [open, items]);
  const one = items.length === 1;
  const path = normFolder(folder);
  const nameOk = !one || NAME_RE.test(name);
  const why = !path ? t('secrets.folderRule') : !nameOk ? t('secrets.nameRule') : undefined;
  const move = async () => {
    if (why || busy || !path) return;
    setBusy(true);
    let n = 0;
    for (const s of items) if (await act(() => moveSecret(s.id, path, one ? name : undefined))) n++;
    setBusy(false);
    if (n) toast.success(t('secrets.movedN', { n, folder: path }));
    onDone();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{one ? t('secrets.moveName', { name: items[0]?.name ?? '' }) : t('secrets.moveN', { n: items.length })}</DialogTitle>
          <DialogDescription>{t('secrets.moveLine')}</DialogDescription>
        </DialogHeader>
        <label className="grid gap-1.5">
          <span className="text-ui font-medium">{t('secrets.toFolder')}</span>
          <TextField value={folder} onInput={setFolder} onEnter={() => void move()} mono autoFocus invalid={!path} />
          {!path ? (
            <span role="alert" className="text-meta text-destructive-text">
              {t('secrets.folderRule')}
            </span>
          ) : null}
        </label>
        {one ? (
          <label className="grid gap-1.5">
            <span className="text-ui font-medium">{t('secrets.name')}</span>
            <TextField value={name} onInput={(v) => setName(v.replace(/\s+/g, '_'))} onEnter={() => void move()} mono invalid={!nameOk} />
            {!nameOk ? (
              <span role="alert" className="text-meta text-destructive-text">
                {t('secrets.nameRule')}
              </span>
            ) : null}
          </label>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('secrets.cancel')}
          </Button>
          <Why why={why}>
            <Button working={busy} onClick={() => void move()}>
              {t('secrets.move')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

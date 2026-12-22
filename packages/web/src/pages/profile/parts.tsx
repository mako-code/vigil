/**
 * What Your account's tabs share beyond Settings' kit (pages/settings/kit.tsx: `act`, `Tile`, `Chip`) and its people
 * (pages/settings/people.tsx: `RoleChip`, `loginLabel`, `UserAvatar`): a quiet row of facts (`Dots`), the dialog that
 * asks for the password or a code before a change to how the account signs in (`Reauth`), a value changed in place
 * (`InlineEdit`), the rows that say how something works (`HowRows`), and a row of a list in a section (`Row`).
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { CheckIcon, CloseIcon, FingerprintIcon, PencilIcon } from '@/etro/ui/icons';
import { Input } from '@/etro/ui/input';
import { PasswordInput } from '@/etro/ui/password-input';
import { cn } from '@/etro/lib/utils';
import { toast } from '@/etro/ui/toast';
import { ApiError, type ReadResult } from '../../lib/api';
import { proveWithKey } from '../../lib/key-proof';
import { signInAgain } from '../../lib/sign-in-again';
import type { Icon } from '../../lib/icons';
import { Tile } from '../settings/kit';
import { t } from '../../i18n';
import { PASSWORD_WORDS } from '../../lib/sign-in-info';

/** Core's words for a refusal, or what the browser said */
export const words = (e: unknown) => (e instanceof ApiError ? e.message : String((e as Error)?.message ?? e));

export type Me = ReadResult<'GetUser'>;

/** Whether changing how the account signs in asks for a password: a local one, or a directory user's directory password. */
export const asksPassword = (u: Me) => !!u.has_password || !!u.linked_logins?.Ldap;
export const passwordWord = (u: Me) => (u.linked_logins?.Ldap ? t('profile.yourDirectoryPassword') : t('profile.yourPassword'));

/** What a field still wants, under it (a form's button always acts and says this instead of waiting disabled) */
export function Wants({ words }: { words?: string }) {
  return words ? (
    <p role="alert" className="text-meta text-destructive-text">
      {words}
    </p>
  ) : null;
}

/** what a proof dialog asks for when neither field holds anything: the password, a code, or either */
export const proofWords = (password: boolean, code: boolean) =>
  t('profile.proofFirst', { ask: password && code ? 'either' : password ? 'password' : 'code' });

/** the first field of a form that says it wants something, once its words are drawn */
export const focusWanting = (form: HTMLFormElement) =>
  requestAnimationFrame(() => form.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus());

/**
 * A quiet row of facts: "added 2 days ago · used 1 hour ago". It wraps as a sentence does: each dot stays with the fact
 * before it, so a line never starts with one.
 */
export function Dots({ items }: { items: ReactNode[] }) {
  const shown = items.filter((x) => x !== undefined && x !== null && x !== false && x !== '');
  return (
    <span className="min-w-0 text-ui break-words text-muted-foreground">
      {shown.map((x, i) => (
        <Fragment key={i}>
          {x}
          {i < shown.length - 1 ? (
            <>
              <span aria-hidden="true">{'\u00a0·'}</span>{' '}
            </>
          ) : null}
        </Fragment>
      ))}
    </span>
  );
}

/** A row of a list in a section: its tile, its headline and the line under it, what sits beside it, and its actions. */
export function Row({
  icon,
  on,
  headline,
  beside,
  line,
  actions,
  className,
  ...rest
}: {
  icon: Icon;
  on?: boolean;
  headline: ReactNode;
  beside?: ReactNode;
  line?: ReactNode;
  actions?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <li className={cn('flex min-w-0 items-start gap-3 px-5 py-3', className)} {...rest}>
      <Tile icon={icon} tone={on ? 'mark' : undefined} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-2 text-ui font-medium">
          {headline}
          {beside}
        </span>
        {line ? <span className="min-w-0 text-ui text-muted-foreground">{line}</span> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </li>
  );
}

/** How something works: a quiet row for each part, its icon, what it is and a line on it. */
export function HowRows({ rows }: { rows: { icon: Icon; headline: string; line?: string }[] }) {
  return (
    <ul className="grid gap-3">
      {rows.map((r) => (
        <li key={r.headline} className="flex items-start gap-3">
          <Tile icon={r.icon} />
          <div className="grid min-w-0 gap-0.5">
            <span className="text-ui font-medium">{r.headline}</span>
            {r.line ? <span className="text-ui text-muted-foreground">{r.line}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** What proves it is still the account's person: the password, a code, or a touch of one of their passkeys or security keys. */
export type Proof = { password?: string; code?: string; assertion?: unknown };

/** Whether the account has a passkey or a security key to prove itself with. */
export const hasKey = (u: { passkeys?: unknown[] } | null | undefined) => !!u?.passkeys?.length;

/**
 * Asks for the password (or a code from the authenticator, or a recovery code) before changing how the account signs
 * in; an account with a passkey or a security key (`hasKey`) may touch it instead, and one that has nothing to type
 * and a key is asked for the touch by the confirm button itself. `onConfirm` answers whether it went through; the
 * dialog closes only then, so a wrong password can be typed again.
 */
export function Reauth({
  open,
  title,
  body,
  confirm,
  cancel,
  hasPassword,
  passwordLabel,
  hasTotp,
  hasKey: withKey = false,
  danger,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  confirm: string;
  /** the word on the button that leaves things as they are (Cancel unless given) */
  cancel?: string;
  hasPassword: boolean;
  passwordLabel?: string;
  hasTotp: boolean;
  /** the account has a passkey or a security key: a touch of it is a proof too */
  hasKey?: boolean;
  danger?: boolean;
  onClose: () => void;
  onConfirm: (proof: Proof) => Promise<boolean>;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const wanted = (hasPassword || hasTotp) && !password && !code;
  // the confirm button always acts: pressed with nothing typed, the dialog says what it wants
  const [tried, setTried] = useState(false);
  const missing = tried && wanted;
  const close = () => {
    setPassword('');
    setCode('');
    setTried(false);
    onClose();
  };
  const done = (ok: boolean) => {
    setWorking(false);
    // done, or Core wants a fresh sign-in first: that is asked in its own dialog, in place of this one
    if (ok || signInAgain()) close();
  };
  /** the proof is a touch: the browser asks for the key, then the change goes with its answer */
  const touch = async () => {
    if (working) return;
    setWorking(true);
    let assertion: unknown;
    try {
      assertion = await proveWithKey();
    } catch (e) {
      setWorking(false);
      // cancelled or timed out says so; Core's own refusal (too many wrong tries) is said in its words
      toast.error(t('profile.theKeyDidNotConfirm'), {
        description:
          e instanceof ApiError ? e.message : (e as Error).name === 'NotAllowedError' ? t('profile.itWasCancelledOrTook') : words(e),
      });
      return;
    }
    done(await onConfirm({ assertion }));
  };
  const go = async (form: HTMLFormElement) => {
    if (working) return;
    // nothing to type, and a key: the confirm button asks for the touch
    if (!hasPassword && !hasTotp && withKey) return touch();
    if (wanted) {
      setTried(true);
      focusWanting(form);
      return;
    }
    setWorking(true);
    done(await onConfirm({ password: password || undefined, code: code.replace(/\s+/g, '') || undefined }));
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent showCloseButton={false} data-reauth="">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void go(e.currentTarget);
          }}
        >
          {hasPassword ? (
            <Field name="password" invalid={missing}>
              <FieldLabel>{passwordLabel ?? t('profile.yourPassword')}</FieldLabel>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.currentTarget.value)}
                autoComplete="current-password"
                aria-invalid={missing || undefined}
                autoFocus
                messages={PASSWORD_WORDS()}
              />
            </Field>
          ) : null}
          {hasTotp ? (
            <Field name="code" invalid={missing}>
              <FieldLabel>{hasPassword ? t('profile.orACodeFromYour') : t('profile.aCodeFromYourAuthenticator')}</FieldLabel>
              <Input
                value={code}
                onChange={(e) => setCode(e.currentTarget.value)}
                aria-invalid={missing || undefined}
                autoComplete="one-time-code"
                autoFocus={!hasPassword}
                placeholder={t('profile.rARecovery')}
                className="font-mono"
              />
            </Field>
          ) : null}
          <Wants words={missing ? proofWords(hasPassword, hasTotp) : undefined} />
          {withKey && (hasPassword || hasTotp) ? (
            <div className="grid gap-2">
              <p className="text-ui text-muted-foreground">{t('profile.orUseAKeyToConfirm')}</p>
              <div>
                <Button type="button" variant="outline" size="sm" onClick={() => void touch()} data-proof="key">
                  <FingerprintIcon aria-hidden="true" />
                  {t('profile.useAKeyToConfirm')}
                </Button>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {cancel ?? t('profile.cancel')}
            </Button>
            <Button type="submit" variant={danger ? 'destructive' : 'default'} working={working}>
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A value changed in place: drawn as itself with a pencil beside it; pressed, a field with Save and Cancel (Enter saves,
 * Escape puts it back). `validate` answers what is wrong with a value, `onCommit` whether the change went through.
 */
export function InlineEdit({
  label,
  value,
  size = 'default',
  validate,
  onCommit,
}: {
  label: string;
  value: string;
  size?: 'default' | 'lg';
  validate?: (v: string) => string | undefined;
  onCommit: (v: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [working, setWorking] = useState(false);
  const wrong = editing ? validate?.(draft.trim()) : undefined;
  const begin = () => {
    setDraft(value);
    setEditing(true);
  };
  const save = async () => {
    const v = draft.trim();
    if (working || wrong) return;
    if (v === value || !v) return setEditing(false);
    setWorking(true);
    const ok = await onCommit(v);
    setWorking(false);
    if (ok) setEditing(false);
  };
  if (!editing)
    return (
      <button
        type="button"
        onClick={begin}
        data-inline-edit=""
        className={cn(
          'group/edit -ms-2 inline-flex max-w-full min-w-0 items-center gap-2 rounded-md px-2 py-0.5 text-start hover:bg-accent focus-visible:focus-ring',
          size === 'lg' ? 'text-heading font-semibold' : 'text-ui font-medium',
        )}
      >
        <span className="sr-only">{label}: </span>
        <span className="min-w-0 truncate">{value}</span>
        <PencilIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--etro-dur-fast) group-hover/edit:opacity-100 group-focus-visible/edit:opacity-100 pointer-coarse:opacity-100"
        />
      </button>
    );
  return (
    <form
      className="grid w-full max-w-md gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Input
          aria-label={label}
          value={draft}
          autoFocus
          size={size === 'lg' ? 'lg' : 'default'}
          aria-invalid={wrong ? true : undefined}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }
          }}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="icon" variant="ghost" aria-label={t('profile.save')} working={working}>
          <CheckIcon aria-hidden="true" />
        </Button>
        <Button type="button" size="icon" variant="ghost" aria-label={t('profile.cancel')} onClick={() => setEditing(false)}>
          <CloseIcon aria-hidden="true" />
        </Button>
      </div>
      {wrong ? (
        <p role="alert" className="text-meta text-destructive-text">
          {wrong}
        </p>
      ) : null}
    </form>
  );
}

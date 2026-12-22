/**
 * Signing in, or creating the first account: the first thing anyone sees. Core's brand at the head of one column, then
 * a flat card (no card on a phone): the step's name and its line, the fields, the one filled button across the card,
 * then the quieter ways (create an account, a passkey, the sign-in providers that are on). The button carries the
 * attempt as every button of the app does (its edge laps while Core answers; a user that comes back seals it with
 * "Welcome" for a moment before the app opens; a refusal is said once above the button, and the button is ready
 * again). A step change (the second factor, a recovery code, the passkey, back to the start) shows the next step in
 * place.
 *
 * A passkey also signs in on its own: from its button, or from the username field's autofill where the browser offers
 * passkeys there. A sign-in through a provider comes back here with a reason when it fails, with the second step to
 * take, or to say the new account waits for an admin.
 *
 * With password sign-in turned off (Settings › Sign-in) the column holds the providers alone, the first as its filled
 * button; with exactly one it goes there by itself after a moment, with a way to stay.
 *
 * Over an open page whose session ended (`over`, components/SignInOver) a provider opens in a window of its own and the
 * page stays; nothing goes there by itself, and a browser that blocks the window is told before the page is left.
 *
 * An invitation's link (`/invite/<token>`) opens the same column as its own step: who invited you and the account's
 * name, a password to choose (or the provider to come in with), and one button that creates the account and signs it
 * in. A link that was used, withdrawn or ran out says so and leaves the plain sign-in.
 *
 * `useSignIn` holds the steps and what each submits; the components below draw one part of the column each.
 */
import { lazyTranslated } from '../i18n/lazy';
import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { EtroLocaleProvider } from '@/etro/lib/etro-locale';
import { useValue } from '../lib/signal';
import type { PublicSignInProvider, User } from '@vigil/shared';
import {
  type PublicKeyCredentialRequestOptionsJSON,
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import { Alert, AlertDescription } from '@/etro/ui/alert';
import { Button } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { CopyButton } from '@/etro/ui/copy-button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { AlertCircleIcon, FingerprintIcon, HourglassIcon, InfoIcon, KeyRoundIcon } from '@/etro/ui/icons';
import { Input } from '@/etro/ui/input';
import { InputOTP } from '@/etro/ui/input-otp';
import { Label } from '@/etro/ui/label';
import { PasswordInput } from '@/etro/ui/password-input';
import { useSeal, useSleight, type Sleight } from '@/etro/hooks/use-sleight';
import { cn } from '@/etro/lib/utils';
import { auth, ApiError } from '../lib/api';
import { location as address } from '../lib/router';
import { openSignIn } from '../lib/sign-in-window';
import { type AuthInfo, passwordHint, PASSWORD_WORDS } from '../lib/sign-in-info';
import { locale, Msg, t, tk } from '../i18n';
import { ProviderIcon, ProviderLink, SignInFrame, useBrandTitle } from './sign-in-frame';

type Mode = 'in' | 'up' | 'otp' | 'recovery' | 'passkey' | 'new' | 'invite' | 'waiting' | 'leaving';
/** the passkey as a second step is rare: its ceremony comes when that step opens, not with every first load */
const PasskeyCeremony = lazyTranslated(() => import('@/etro/ui/passkey-ceremony').then((m) => ({ default: m.PasskeyCeremony })));
/** set at sign-out (shell): the sign-in page then stays, instead of going straight back to the one provider */
const STAY_KEY = 'vigil:stay-on-sign-in';
/** how long the page says where it is going before it goes */
const LEAVE_MS = 1400;
/** how long the check is held on the button before the app opens */
const WELCOME_MS = 500;
/** where the published image keeps Core's data (Dockerfile VIGIL_DATA_DIR): its first password is read in the container */
const IMAGE_DATA_DIR = '/var/lib/vigil/';
const PRODUCT = 'Vigil'; // i18n-ignore: the product's name

interface InviteInfo {
  username: string;
  invited_by: string;
  expires_at: number;
  local: boolean;
  password_min_length: number;
  /** the sign-in providers that are on: coming in through one accepts the invitation too */
  providers: PublicSignInProvider[];
}
/** what the column says above its button: Core's refusal, or a word about what happens next */
type Note = { text: string; kind: 'refusal' | 'info' } | null;
const refusal = (text: string): Note => ({ text, kind: 'refusal' });

const refusalWords = (err: unknown) => {
  if (err instanceof ApiError) return err.message;
  const e = err as Error;
  if (e?.name === 'NotAllowedError') return t('login.thePasskeyWasCancelledOr');
  return String(e?.message ?? err);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** the address without its query, for the app and its router alike (a link's error, a spent invitation) */
const settle = (pathname: string) => {
  history.replaceState(history.state, '', pathname);
  address.set({ pathname, search: '', hash: '' });
};
/** the token of an invitation's link, when the page was opened by one */
const invitationToken = () =>
  window.location.pathname.startsWith('/invite/')
    ? decodeURIComponent(window.location.pathname.slice('/invite/'.length).split('/')[0] ?? '')
    : '';
/** to a provider, and back to the page that was asked for */
const startUrl = (id: string) => {
  const l = window.location;
  const here = `${l.pathname}${l.search.replace(/[?&](login_error|login_code|login_params|waiting|second_factor|stay)=[^&]*/g, '').replace(/^&/, '?')}${l.hash}`;
  return `/auth/sso/${encodeURIComponent(id)}/start${here && here !== '/' ? `?next=${encodeURIComponent(here)}` : ''}`;
};
/** coming in through a provider accepts the invitation too: the same links, carrying it */
const withInvite = (id: string, token: string) => `/auth/sso/${encodeURIComponent(id)}/start?invite=${encodeURIComponent(token)}`;

/** how to read the first password on Core's host: in the published image's container, or the file where it is */
// i18n-ignore: commands, as they are typed
const firstPasswordCommand = (file?: string) =>
  !file ? '' : file.startsWith(IMAGE_DATA_DIR) ? `docker compose exec vigil cat ${file}` : `cat ${file}`;

/**
 * Where the page starts, read once from the address: a provider's refusal or second step, an account that waits, an
 * invitation's link, or the one provider it goes to by itself (unless the person just signed out, or asked to stay).
 */
function readStart(info: AuthInfo, over: boolean) {
  // over a page the address is that page's own
  const q = new URLSearchParams(over ? '' : window.location.search);
  const err = q.get('login_error');
  const second = q.get('second_factor');
  const waiting = q.get('waiting');
  const first = !!info?.first_run;
  const token = over ? '' : invitationToken();
  const providers = (first ? [] : info?.providers) ?? [];
  let note: Note = null;
  if (err) {
    // Core's refusal in the person's language when it gave its code
    let params: Record<string, unknown> | undefined;
    try {
      params = JSON.parse(q.get('login_params') ?? 'null') ?? undefined;
    } catch {}
    const code = q.get('login_code');
    note = refusal(code ? tk(code, params, err) : err);
  }
  let stayed = over || q.has('stay');
  try {
    stayed ||= sessionStorage.getItem(STAY_KEY) === '1';
  } catch {}
  let mode: Mode = first ? 'up' : token ? 'invite' : 'in';
  let methods: string[] = [];
  let waitingAt = '';
  if (second) {
    methods = second.split(',');
    mode = methods.includes('totp') ? 'otp' : 'passkey';
  } else if (mode !== 'invite' && waiting) {
    waitingAt = providers.find((x) => x.id === waiting)?.name ?? '';
    mode = 'waiting';
  } else if (mode !== 'invite' && info?.local === false && providers.length === 1 && !err && !stayed) mode = 'leaving';
  return { token, note, mode, methods, waitingAt, clean: !!(err || second || waiting) };
}

/** What one step submits: the user it signs in, or null when the column goes on to another step (or says why it waits). */
async function submitStep(
  m: Mode,
  x: {
    token: string;
    username: string;
    password: string;
    code: string;
    recovery: string;
    ticket: string;
    setNote: (n: Note) => void;
    secondStep: (methods: string[], ticket: string) => void;
    newPassword: (ticket: string) => void;
  },
): Promise<User | null> {
  if (m === 'new') {
    const r = await auth.post<{ user?: User; second_factor?: string[]; ticket?: string }>('initial-password', {
      ticket: x.ticket,
      password: x.password,
    });
    if (r.second_factor?.length) {
      x.secondStep(r.second_factor, r.ticket ?? '');
      return null;
    }
    return r.user ?? null;
  }
  if (m === 'otp' || m === 'recovery') {
    const r = await auth.post<{ user: User }>('mfa/totp', { ticket: x.ticket, code: m === 'otp' ? x.code : x.recovery });
    return r.user ?? null;
  }
  if (m === 'invite') {
    const r = await auth.post<{ user: User }>(`invite/${encodeURIComponent(x.token)}`, { password: x.password });
    // the link is spent: the app opens at its own address
    settle('/');
    return r.user ?? null;
  }
  if (m === 'up') {
    const r = await auth.signup(x.username, x.password);
    if (r.pending) {
      x.setNote({ text: t('login.yourAccountWaitsForAn'), kind: 'info' });
      return null;
    }
    return r.user ?? null;
  }
  const r = await auth.login(x.username, x.password);
  if (r.change_password) {
    x.newPassword(r.ticket ?? '');
    return null;
  }
  if (r.second_factor?.length) {
    x.secondStep(r.second_factor, r.ticket ?? '');
    return null;
  }
  return r.user ?? null;
}

/** how long an authenticator's code is */
const CODE_DIGITS = 6;
/** a field the step cannot do without */
type Asked = 'username' | 'password' | 'code' | 'recovery';
/** The first field a step was submitted without: nothing goes to Core then (it would count as a wrong try). */
function firstEmpty(m: Mode, x: Record<Asked, string>): Asked | null {
  const needs: Asked[] =
    m === 'in' || m === 'up'
      ? ['username', 'password']
      : m === 'new' || m === 'invite'
        ? ['password']
        : m === 'recovery'
          ? ['recovery']
          : m === 'otp'
            ? ['code']
            : [];
  // a password may be spaces; a name or a code may not
  // (nor may a code from an authenticator be short of its six digits)
  return needs.find((k) => (k === 'password' ? !x[k] : k === 'code' ? x[k].trim().length < CODE_DIGITS : !x[k].trim())) ?? null;
}

/** the column's state: the step, the fields, the note, the attempts, and what each step submits */
function useSignIn(info: AuthInfo, onIn: (user: User) => void | Promise<void>, over: boolean) {
  const first = !!info?.first_run;
  /** a fresh install's admin, created by Core: where its password is (until a new one is chosen) */
  const initial = info?.initial_admin;
  /** signing in with a username and a password; off: the providers are the only way in */
  const local = info?.local !== false;
  const ssoProviders = (first ? [] : info?.providers) ?? [];
  // a passkey alone is Vigil's own sign-in: it goes with the password (as a second step it stays)
  const [passkeys] = useState(() => browserSupportsWebAuthn() && local);
  const [start] = useState(() => readStart(info, over));
  const [mode, setMode] = useState<Mode>(start.mode);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  // a fresh install's admin is the one account there is: its name is filled in, the password is what is asked for
  const [username, setUsername] = useState<string>(initial?.username ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [ticket, setTicket] = useState('');
  const [methods, setMethods] = useState<string[]>(start.methods);
  const [note, setNote] = useState<Note>(start.note);
  /** the field the last submit found empty: said under it until it is typed in */
  const [missing, setMissing] = useState<Asked | null>(null);
  /** the provider whose window the browser blocked */
  const [blocked, setBlocked] = useState<PublicSignInProvider | null>(null);
  const [workingLabel, setWorkingLabel] = useState('');
  /** the filled button's attempt, and the passkey's own (one at a time) */
  const go = useSleight({ pace: 900, failure: 'unwind' }, { name: 'sign-in' });
  const key = useSleight({ pace: 1400, failure: 'unwind' }, { name: 'sign-in-passkey' });
  const busy = useRef(false);

  /** a step change: the attempts start the new step as themselves */
  const to = (m: Mode) => {
    go.reset();
    key.reset();
    setMissing(null);
    setMode(m);
  };

  useEffect(() => {
    if (start.clean) settle(window.location.pathname);
    try {
      sessionStorage.removeItem(STAY_KEY);
    } catch {}
    // a passkey ceremony never outlives the page
    return () => WebAuthnAbortService.cancelCeremony();
  }, [start]);

  // what an invitation's link is for; a link that is over says so and leaves the plain sign-in (at the app's own address)
  useEffect(() => {
    if (start.mode !== 'invite') return;
    let live = true;
    auth.get<InviteInfo>(`invite/${encodeURIComponent(start.token)}`).then(
      (it) => live && setInvite(it),
      (e) => {
        if (!live) return;
        settle('/');
        to('in');
        setNote(refusal(e instanceof ApiError && e.message ? e.message : t('security.invitationOver')));
      },
    );
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  // the one provider there is, with password sign-in off: there by itself after a moment, unless the person stays
  const only = ssoProviders[0];
  useEffect(() => {
    if (mode !== 'leaving' || !only) return;
    const leaving = setTimeout(() => (window.location.href = startUrl(only.id)), LEAVE_MS);
    return () => clearTimeout(leaving);
  }, [mode, only]);

  // the browser's passkey autofill on the username field, while the plain sign-in shows
  const plain = mode === 'in';
  useEffect(() => {
    if (!plain || !passkeys || first) return;
    let live = true;
    void (async () => {
      if (!(await browserSupportsWebAuthnAutofill().catch(() => false)) || !live) return;
      try {
        const options = await auth.post<PublicKeyCredentialRequestOptionsJSON>('passkey/options', {});
        if (!live) return;
        const response = await startAuthentication({ optionsJSON: options, useBrowserAutofill: true });
        const r = await auth.post<{ user: User }>('passkey/login', { response });
        if (live) void onIn(r.user);
      } catch (err) {
        // cancelled when another ceremony starts, or the person chose a password: nothing to say
        if (live && err instanceof ApiError) setNote(refusal(err.message));
      }
    })();
    return () => {
      live = false;
      WebAuthnAbortService.cancelCeremony();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plain, passkeys, first]);

  const secondStep = (m: string[], it: string) => {
    setMethods(m);
    setTicket(it);
    setCode('');
    setRecovery('');
    to(m.includes('totp') ? 'otp' : 'passkey');
  };

  /**
   * One try, on one of the column's buttons. It keeps its width and says it is working; a user that comes back is held
   * with a check for a moment, then the app opens; a refusal is the note's, and the button is ready again at once.
   */
  const attempt = async (s: Sleight, working: string, work: () => Promise<User | null>) => {
    if (busy.current) return;
    busy.current = true;
    setBlocked(null);
    setNote(null);
    setWorkingLabel(working);
    try {
      const r = await s.run(work);
      if (!r.ok) {
        if (!r.superseded) setNote(refusal(refusalWords(r.error)));
        return;
      }
      // the column went on to another step, or said why it waits
      if (!r.value) return s.reset();
      await sleep(WELCOME_MS);
      void onIn(r.value);
    } finally {
      busy.current = false;
    }
  };

  /** the step's submit; a code that just completed is handed in, before its state has been drawn */
  const submit = (e?: FormEvent, typed = code) => {
    e?.preventDefault();
    const m = mode;
    if (m === 'waiting' || m === 'leaving' || m === 'passkey' || (m === 'in' && !local) || (m === 'invite' && invite?.local === false))
      return;
    const empty = firstEmpty(m, { username, password, code: typed, recovery });
    setMissing(empty);
    if (empty) {
      setNote(null);
      document.querySelector<HTMLInputElement>(`[data-sign-in] [data-asked=${empty}] input`)?.focus();
      return;
    }
    void attempt(
      go,
      m === 'up' || m === 'invite'
        ? t('work.creating')
        : m === 'in'
          ? t('login.signingIn')
          : m === 'new'
            ? t('work.saving')
            : t('work.checking'),
      () =>
        submitStep(m, {
          token: start.token,
          username,
          password,
          code: typed,
          recovery,
          ticket,
          setNote,
          secondStep,
          newPassword: (it) => {
            // the password Core created: a new one before anything else
            setTicket(it);
            setPassword('');
            to('new');
          },
        }),
    );
  };

  /** a passkey alone: no username, no password */
  const passkeySignIn = () =>
    void attempt(key, t('login.waitingForYourPasskey'), async () => {
      const options = await auth.post<PublicKeyCredentialRequestOptionsJSON>('passkey/options', {});
      const response = await startAuthentication({ optionsJSON: options });
      const r = await auth.post<{ user: User }>('passkey/login', { response });
      return r.user ?? null;
    });

  /** a field's change: its value, and a refusal said about the last value goes */
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    setNote(null);
    setMissing(null);
    if (go.status === 'failed') go.reset();
  };

  /** over a page: the provider beside it, in a window of its own */
  const openProvider = (p: PublicSignInProvider) => {
    const open = openSignIn(startUrl(p.id));
    setBlocked(open ? null : p);
    setNote(open ? { text: t('login.providerWindow', { name: p.name }), kind: 'info' } : refusal(t('login.providerBlocked')));
  };

  const second = mode === 'otp' || mode === 'recovery' || mode === 'passkey' || mode === 'new';
  return {
    info,
    first,
    initial,
    token: start.token,
    invite,
    mode,
    to,
    username,
    password,
    code,
    recovery,
    edit,
    setUsername,
    setPassword,
    setCode,
    setRecovery,
    ticket,
    methods,
    note,
    setNote,
    missing,
    go,
    key,
    workingLabel,
    local,
    ssoProviders,
    passkeys,
    waitingAt: start.waitingAt,
    stay: () => to('in'),
    submit,
    passkeySignIn,
    blocked,
    openProvider: over ? openProvider : undefined,
    startOver: () => {
      to('in');
      setTicket('');
      setMethods([]);
      setNote(null);
    },
    leaveInvite: () => {
      settle('/');
      setNote(null);
      to('in');
    },
    second,
    onIn,
    // Vigil's address is https (VIGIL_PUBLIC_URL), so its session cookie is https-only, and this page is plain http on
    // another machine: a browser keeps no sign-in made here (localhost is the exception browsers make). Said before trying
    plainHttp:
      !!info?.secure_cookie &&
      window.location.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname),
    /** the column says something and asks for nothing: the account waits, or the page is on its way to the provider */
    still: mode === 'waiting' || mode === 'leaving',
    /** password sign-in is off: the column holds the providers alone */
    only: !local && mode === 'in' && !first,
    // until the password Core created is changed there is one account, with no passkey and no other way in yet
    providers: !first && !initial && mode === 'in' && local && (passkeys || ssoProviders.length > 0),
    inviteProviders: mode === 'invite' && invite ? invite.providers : [],
  };
}
type SignIn = ReturnType<typeof useSignIn>;

export function Login({ info, onIn, over = false }: { info: AuthInfo; onIn: (user: User) => void | Promise<void>; over?: boolean }) {
  const s = useSignIn(info, onIn, over);
  // the tab says which Vigil this is before anyone signs in
  useBrandTitle(info?.title, s.first ? t('login.setUp') : t('login.signIn'));
  return (
    <SignInFrame info={info}>
      {/* a flat card from a tablet's width up; on a phone the column stands on the ground itself */}
      <Card
        render={<form onSubmit={s.submit} noValidate data-sign-in={s.mode} />}
        className="gap-0 py-0 max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent sm:p-8"
      >
        {/* each step anew: its first field takes the keys as it opens */}
        <div key={s.mode} className="grid grid-cols-1 gap-6">
          <Heading s={s} />
          <div className="grid grid-cols-1 gap-4">
            {s.plainHttp ? (
              <Alert variant="warning" statusLabel={t('alerts.warning')} data-note="plain-http">
                <AlertDescription>{t('login.plainHttpUnderHttps')}</AlertDescription>
              </Alert>
            ) : null}
            <Fields s={s} />
            <NoteLine note={s.note} />
            {s.blocked && s.note?.kind === 'refusal' ? (
              <Button
                variant="outline"
                className="h-auto min-h-9 w-full py-1.5 whitespace-normal"
                nativeButton={false}
                render={<a href={startUrl(s.blocked.id)} data-leave-to-provider="" />}
              >
                {t('login.leaveToProvider', { name: s.blocked.name })}
              </Button>
            ) : null}
            <Actions s={s} />
            <SecondWays s={s} />
          </div>
          <OtherWays s={s} />
          {s.mode === 'in' && !s.first && !s.initial ? <SignInHelp s={s} /> : null}
        </div>
      </Card>
    </SignInFrame>
  );
}

/** Only installation-wide methods. Opening help never looks up an account or submits the form. */
function SignInHelp({ s }: { s: SignIn }) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        type="button"
        className="mx-auto flex min-h-9 items-center gap-1.5 rounded-md px-2 text-ui font-medium hover:bg-muted focus-visible:focus-ring"
      >
        {t('login.needHelp')}
        <CollapsibleIcon />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-2 pt-2 text-ui text-muted-foreground">
          {s.passkeys ? <p>{t('login.helpPasskey')}</p> : null}
          {s.ssoProviders.length ? <p>{t('login.helpProvider')}</p> : null}
          {s.local && s.info?.ldap ? <p>{t('login.helpDirectory')}</p> : null}
          <p>{s.local ? t('login.helpPassword') : t('login.helpProviderAdmin')}</p>
          <p>
            {t('login.helpLockedOut')}{' '}
            <a
              className="rounded-sm text-foreground underline underline-offset-2 focus-visible:focus-ring"
              href="/docs/security/users#locked-out"
              target="_blank"
              rel="noopener"
            >
              {t('login.helpHost')}
            </a>
          </p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The step's name, what it asks, and on a fresh install how to read the first password. */
function Heading({ s }: { s: SignIn }) {
  const m = s.mode;
  const title = s.first
    ? t('login.makeTheFirstAccount')
    : m === 'waiting'
      ? t('login.waitingTitle')
      : m === 'invite'
        ? t('security.youAreInvited')
        : m === 'otp'
          ? t('login.twoStepSignIn')
          : m === 'recovery'
            ? t('login.aRecoveryCode')
            : m === 'passkey'
              ? t('login.yourPasskey')
              : m === 'new'
                ? t('login.chooseYourPassword')
                : m === 'up'
                  ? t('login.makeAnAccount')
                  : t('login.signIn');
  const bold = (inner: ReactNode) => <b className="font-semibold text-foreground">{inner}</b>;
  const line = s.first ? (
    t('login.aNewWatchMakeThe')
  ) : m === 'waiting' ? (
    t('login.waitingLine')
  ) : m === 'leaving' ? (
    t('login.leavingLine', { name: s.ssoProviders[0]?.name ?? '' })
  ) : s.only ? (
    s.ssoProviders.length ? (
      t('login.onlyProvidersLine')
    ) : (
      t('login.noWayInLine')
    )
  ) : m === 'invite' ? (
    s.invite ? (
      <Msg k="security.invitedLine" values={{ by: s.invite.invited_by || t('security.anAdmin'), username: s.invite.username, b: bold }} />
    ) : (
      t('security.readingTheInvitation')
    )
  ) : m === 'otp' ? (
    t('login.enterTheSixDigitsFrom')
  ) : m === 'recovery' ? (
    t('login.enterOneOfYourRecovery')
  ) : m === 'passkey' ? (
    // the policy asks this person for their key (Core then offers the key and a recovery code, never the code field)
    s.methods.includes('recovery_code') ? (
      t('login.yourPolicyAsksForYourKey')
    ) : (
      t('login.confirmWithYourPasskeyTo')
    )
  ) : m === 'new' ? (
    t('login.thePasswordCoreMadeWorks')
  ) : m === 'up' ? (
    t('login.makeAnAccountAnAdmin')
  ) : s.initial ? (
    <Msg k="login.aNewWatchSignIn" values={{ username: s.initial.username, b: bold }} />
  ) : (
    t('login.signInToKeepWatch')
  );
  // a fresh install: how to read the first password, as it is typed on Core's host (in the image's container)
  const cmd = m === 'in' ? firstPasswordCommand(s.initial?.file) : '';
  return (
    <div className="grid grid-cols-1 gap-1.5">
      <h1 className="text-display text-2xl text-balance break-words hyphens-auto">{title}</h1>
      <p className="text-body text-pretty text-muted-foreground">{line}</p>
      {cmd ? (
        <div
          className="mt-2.5 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted py-1 ps-3 pe-1"
          data-first-password=""
        >
          <code className="min-w-0 flex-1 font-mono text-ui break-words">{cmd}</code>
          <CopyButton
            value={cmd}
            aria-label={t('settings.copyTheCommand')}
            copiedLabel={t('parts.copied')}
            failedLabel={t('login.copyFailed')}
          />
        </div>
      ) : null}
    </div>
  );
}

/** What a step that asks for nothing says, after its mark. */
function Hint({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2.5 text-ui text-muted-foreground" role="status">
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center [&_svg]:size-4">
        {mark}
      </span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Under a field the step was submitted without: what to enter. */
function Missing({ s, of, children }: { s: SignIn; of: Asked; children: string }) {
  return s.missing === of ? <FieldError match>{children}</FieldError> : null;
}

/** What the step asks for: its fields, or what it says while it asks for nothing. */
function Fields({ s }: { s: SignIn }) {
  const check = { value: s.go.value, status: s.go.status };
  const hint = passwordHint(s.info?.password_min_length);
  const otpRef = useRef<HTMLDivElement>(null);
  const firstCell = () => otpRef.current?.querySelector<HTMLInputElement>('[data-slot=input-otp-slot]')?.focus();
  // the code's first cell takes the keys as the step opens
  useEffect(() => {
    if (s.mode === 'otp') firstCell();
  }, [s.mode]);
  // and again once a code was refused: it goes, so the next one is typed at once
  const refused = s.mode === 'otp' && s.go.status === 'failed';
  useEffect(() => {
    if (!refused) return;
    s.setCode('');
    firstCell();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused]);

  switch (s.mode) {
    case 'waiting':
      return <Hint mark={<HourglassIcon />}>{s.waitingAt ? t('login.waitingHintAt', { name: s.waitingAt }) : t('login.waitingHint')}</Hint>;
    case 'leaving':
      return (
        <Hint mark={s.ssoProviders[0] ? <ProviderIcon provider={s.ssoProviders[0]} /> : <KeyRoundIcon />}>
          {t('login.leavingHint', { name: s.ssoProviders[0]?.name ?? '' })}
        </Hint>
      );
    case 'otp':
      return (
        <div className="grid gap-1.5" ref={otpRef} data-asked="code">
          <Label htmlFor="sign-in-code">{t('login.authenticationCode')}</Label>
          <InputOTP
            id="sign-in-code"
            length={CODE_DIGITS}
            value={s.code}
            onValueChange={s.edit(s.setCode)}
            onValueComplete={(v) => s.submit(undefined, v)}
            sleight={check}
            messages={{ checking: t('login.checkingTheCode'), accepted: t('login.codeAccepted'), refused: t('login.codeRefused') }}
          />
          {s.missing === 'code' ? (
            <p role="alert" className="text-meta text-destructive-text">
              {t('login.enterTheSixDigitsFrom')}
            </p>
          ) : null}
        </div>
      );
    case 'recovery':
      return (
        <Field name="recovery" invalid={s.missing === 'recovery'} data-asked="recovery">
          <FieldLabel>{t('login.recoveryCode')}</FieldLabel>
          <Input
            value={s.recovery}
            onChange={(e) => s.edit(s.setRecovery)(e.currentTarget.value)}
            placeholder="abcde-12345" // i18n-ignore: the shape of a code
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            className="font-mono pointer-coarse:text-base"
          />
          <Missing s={s} of="recovery">
            {t('login.enterARecoveryCode')}
          </Missing>
        </Field>
      );
    case 'new':
      return (
        <Field name="new-password" invalid={s.missing === 'password'} data-asked="password">
          <FieldLabel>{t('login.newPassword')}</FieldLabel>
          <PasswordInput
            value={s.password}
            onChange={(e) => s.edit(s.setPassword)(e.currentTarget.value)}
            autoComplete="new-password"
            autoFocus
            messages={PASSWORD_WORDS()}
          />
          <Missing s={s} of="password">
            {t('login.chooseAPassword')}
          </Missing>
          {hint ? <FieldDescription>{hint}</FieldDescription> : null}
        </Field>
      );
    case 'invite':
      if (s.invite?.local === false) return <p className="text-ui text-muted-foreground">{t('security.invitedSsoOnly')}</p>;
      return (
        <Field name="new-password" invalid={s.missing === 'password'} data-asked="password">
          <FieldLabel>{t('security.chooseAPassword')}</FieldLabel>
          <PasswordInput
            value={s.password}
            onChange={(e) => s.edit(s.setPassword)(e.currentTarget.value)}
            autoComplete="new-password"
            autoFocus
            messages={PASSWORD_WORDS()}
          />
          <Missing s={s} of="password">
            {t('login.chooseAPassword')}
          </Missing>
          {s.invite ? <FieldDescription>{passwordHint(s.invite.password_min_length)}</FieldDescription> : null}
        </Field>
      );
    case 'passkey':
      return <PasskeyStep s={s} />;
  }
  if (s.only)
    return (
      <div className="grid gap-2" role="group" aria-label={t('login.signIn')}>
        {s.ssoProviders.map((sp, i) => (
          <ProviderLink
            key={sp.id}
            provider={sp}
            href={startUrl(sp.id)}
            primary={i === 0}
            onOpen={s.openProvider && (() => s.openProvider!(sp))}
          />
        ))}
      </div>
    );
  return (
    <>
      <Field name="username" invalid={s.missing === 'username'} data-asked="username">
        <FieldLabel>{t('login.username')}</FieldLabel>
        <Input
          value={s.username}
          onChange={(e) => s.edit(s.setUsername)(e.currentTarget.value)}
          // the username offers passkeys while signing in
          autoComplete={s.mode === 'up' ? 'username' : 'username webauthn'}
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={!s.initial}
          className="pointer-coarse:text-base"
        />
        <Missing s={s} of="username">
          {t('login.enterYourUsername')}
        </Missing>
      </Field>
      <Field name="password" invalid={s.missing === 'password'} data-asked="password">
        <FieldLabel>{t('login.password')}</FieldLabel>
        <PasswordInput
          value={s.password}
          onChange={(e) => s.edit(s.setPassword)(e.currentTarget.value)}
          autoComplete={s.mode === 'up' ? 'new-password' : 'current-password'}
          autoFocus={!!s.initial && s.mode === 'in'}
          messages={PASSWORD_WORDS()}
        />
        <Missing s={s} of="password">
          {s.mode === 'up' ? t('login.chooseAPassword') : t('login.enterYourPassword')}
        </Missing>
        {s.mode === 'up' && hint ? <FieldDescription>{hint}</FieldDescription> : null}
      </Field>
    </>
  );
}

/**
 * The second step with a passkey or a security key: the ceremony drawn, from the challenge Core sends to the signature
 * it checks. Etro's item speaks of a passkey only and has no prop for its words; here the second step may as well be
 * a security key, so the three lines that name the passkey are given through Etro's own locale provider (`messages`,
 * by the item's name), in the page's language. Nothing under src/etro is touched.
 */
function PasskeyStep({ s }: { s: SignIn }) {
  const user = useRef<User | null>(null);
  const lang = useValue(locale);
  const words = useMemo(
    () => ({
      'passkey-ceremony': {
        'Use passkey': t('login.useYourKey'),
        'Use the passkey on this device.': t('login.useYourKeyLine'),
        'Signed in with your passkey.': t('login.signedInWithYourKey'),
      },
    }),
    // (the words are the page's language's: made again when it changes)
    [lang],
  );
  return (
    <Suspense fallback={<div className="min-h-48" aria-busy="true" />}>
      <EtroLocaleProvider messages={words}>
        <PasskeyCeremony
          site={s.info?.title || PRODUCT}
          run={async (ctx) => {
            s.setNote(null);
            try {
              const options = await auth.post<PublicKeyCredentialRequestOptionsJSON>('mfa/passkey/options', { ticket: s.ticket });
              ctx.phase('verify', { challenge: options?.challenge });
              const response = await startAuthentication({ optionsJSON: options });
              ctx.phase('check');
              const r = await auth.post<{ user: User }>('mfa/passkey', { ticket: s.ticket, response });
              user.current = r.user;
            } catch (err) {
              s.setNote(refusal(refusalWords(err)));
              throw err;
            }
          }}
          onDone={() => void sleep(WELCOME_MS).then(() => user.current && s.onIn(user.current))}
        />
      </EtroLocaleProvider>
    </Suspense>
  );
}

/** What the column says above its button: a refusal once, or what happens next. */
function NoteLine({ note }: { note: Note }) {
  if (!note) return null;
  const refused = note.kind === 'refusal';
  return (
    <p
      role={refused ? 'alert' : 'status'}
      data-note={note.kind}
      className={cn('flex items-start gap-2 text-ui', refused ? 'text-destructive-text' : 'text-muted-foreground')}
    >
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center [&_svg]:size-3.5">
        {refused ? <AlertCircleIcon /> : <InfoIcon />}
      </span>
      <span className="min-w-0">{note.text}</span>
    </p>
  );
}

/** The step's buttons: the one filled button across the column, the quieter ways under it. */
function Actions({ s }: { s: SignIn }) {
  const status = s.go.status;
  const seal = useSeal(status, 1100);
  if (s.still)
    return s.mode === 'leaving' ? (
      <Button type="button" variant="outline" className="w-full" onClick={s.stay}>
        {t('login.stayHere')}
      </Button>
    ) : (
      <Button
        type="button"
        className="w-full"
        onClick={() => {
          s.setNote(null);
          s.to('in');
        }}
      >
        {t('login.backToSignIn')}
      </Button>
    );
  if (s.only) return null;
  const idle =
    s.mode === 'invite'
      ? t('security.makeMyAccount')
      : s.mode === 'up'
        ? s.first
          ? t('login.createTheAdminAccount')
          : t('login.createAccount')
        : s.mode === 'new'
          ? t('login.saveAndSignIn')
          : s.second
            ? t('login.verify')
            : t('login.signIn');
  const label = status === 'working' ? s.workingLabel : status === 'done' ? t('login.welcome') : idle;
  // an invitation while password sign-in is off is accepted through a provider: nothing to submit here
  const submits = s.mode !== 'passkey' && !(s.mode === 'invite' && s.invite?.local === false);
  // "Create an account" only while the security policy takes sign-ups (off on a fresh install)
  const signUp = !s.first && !s.initial && !!s.info?.registration && !s.second && s.mode !== 'invite';
  const alt = s.second || s.mode === 'invite' || signUp;
  return (
    <div className="grid gap-2">
      {submits ? (
        <Button type="submit" className="w-full" working={status === 'working'} seal={seal} data-sign-in-go="">
          {label}
        </Button>
      ) : null}
      {alt ? (
        <div className="flex flex-wrap justify-center gap-1 [&>button]:h-auto [&>button]:min-h-7 [&>button]:py-1 [&>button]:whitespace-normal">
          {s.second ? (
            <Button type="button" variant="ghost" size="sm" onClick={s.startOver}>
              {t('login.startOver')}
            </Button>
          ) : null}
          {s.mode === 'invite' ? (
            <Button type="button" variant="ghost" size="sm" onClick={s.leaveInvite}>
              {t('login.signInInstead')}
            </Button>
          ) : null}
          {signUp ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                s.setNote(null);
                s.to(s.mode === 'in' ? 'up' : 'in');
              }}
            >
              {s.mode === 'in' ? t('login.makeAnAccount') : t('login.signInInstead')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A second step's other ways: a recovery code, the authenticator, a passkey. Only the ways Core said it will take for
 * this sign-in (`methods`): nobody is offered a field whose answer would be refused.
 */
function SecondWays({ s }: { s: SignIn }) {
  if (!s.second) return null;
  const way = (m: Mode) => () => {
    s.to(m);
    s.setNote(null);
  };
  const ways = [
    s.mode === 'otp' ? (
      <Button key="recovery" type="button" variant="ghost" size="sm" onClick={way('recovery')}>
        {t('login.lostYourAuthenticatorUseA')}
      </Button>
    ) : null,
    // where the security policy asks for the key, a code from the app is not offered (Core would refuse it): the way
    // back for someone who lost the key is a recovery code
    s.mode === 'passkey' && s.methods.includes('recovery_code') ? (
      <Button key="recovery" type="button" variant="ghost" size="sm" onClick={way('recovery')} data-second-way="recovery">
        {t('login.lostYourKeyUseA')}
      </Button>
    ) : null,
    s.mode !== 'otp' && s.methods.includes('totp') ? (
      <Button key="otp" type="button" variant="ghost" size="sm" onClick={way('otp')}>
        {t('login.useYourAuthenticatorInstead')}
      </Button>
    ) : null,
    s.mode !== 'passkey' && s.methods.includes('passkey') && s.passkeys ? (
      <Button key="passkey" type="button" variant="ghost" size="sm" onClick={way('passkey')}>
        {t('login.useAPasskeyInstead')}
      </Button>
    ) : null,
  ].filter(Boolean);
  if (!ways.length) return null;
  return (
    <div className="grid grid-cols-1 justify-items-center gap-0.5 [&>button]:h-auto [&>button]:min-h-7 [&>button]:max-w-full [&>button]:py-1 [&>button]:text-center [&>button]:whitespace-normal">
      {ways}
    </div>
  );
}

/** A line with "or" in it, between the column's own way in and the others. */
function Or() {
  return (
    <div className="flex items-center gap-3 text-meta text-muted-foreground">
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      {t('login.or')}
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The other ways in: an invitation's providers, or a passkey and the providers that are on. */
function OtherWays({ s }: { s: SignIn }) {
  const status = s.key.status;
  const seal = useSeal(status, 1100);
  if (s.inviteProviders.length)
    return (
      <div className="grid gap-4">
        {s.invite?.local ? <Or /> : null}
        <div className="grid gap-2" role="group" aria-label={t('security.comeInWith')}>
          {s.inviteProviders.map((sp, i) => (
            <ProviderLink key={sp.id} provider={sp} href={withInvite(sp.id, s.token)} primary={!s.invite?.local && i === 0} />
          ))}
        </div>
      </div>
    );
  if (!s.providers) return null;
  return (
    <div className="grid gap-4">
      <Or />
      <div className="grid gap-2" role="group" aria-label={t('login.otherWaysToSignIn')}>
        {s.passkeys ? (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            working={status === 'working'}
            seal={seal}
            onClick={s.passkeySignIn}
            data-sign-in-passkey=""
          >
            <FingerprintIcon aria-hidden="true" />
            {status === 'working' ? s.workingLabel : status === 'done' ? t('login.welcome') : t('login.signInWithAPasskey')}
          </Button>
        ) : null}
        {s.ssoProviders.map((sp) => (
          <ProviderLink key={sp.id} provider={sp} href={startUrl(sp.id)} onOpen={s.openProvider && (() => s.openProvider!(sp))} />
        ))}
      </div>
    </div>
  );
}

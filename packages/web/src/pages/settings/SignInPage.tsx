/**
 * Settings › Sign-in (admins; Core: sign-in.ts, modules/sign-in.ts, sso-routes.ts): what the last test sign-in saw (when
 * the page is come back to from one), the sign-in providers (each a row: its icon and name, on or off, tested or not,
 * what a first sign-in does; its switch applies at once, Test, Edit, Remove asks first; the presets when there is none),
 * Directory sign-in (a row that opens its page), then password sign-in with the two things that must hold before it can
 * be turned off and the way back from Core's host. Beside them: how sign-in works and the latest changes. A provider is
 * added or changed in a dialog: a preset fills the fields, the redirect address is there to copy, the client secret is
 * typed and never shown again.
 *
 * A provider only says who someone is. Nothing here maps a provider's groups or roles: the one choice is which Vigil
 * groups a new account joins.
 */
// i18n-dynamic: err.sso.noTestedProvider err.sso.linkYourAccountFirst settings.siFirst. settings.siFirstLine. settings.siIcon.
import { useEffect, useId, useMemo, useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button, buttonVariants } from '@/etro/ui/button';
import { CommandSnippet } from '@/etro/ui/command-snippet';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Toggle } from '@/etro/ui/toggle';
import { toast } from '@/etro/ui/toast';
import {
  AlertCircleIcon,
  BookOpenIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  CircleIcon,
  CloseIcon,
  IdCardIcon,
  KeyRoundIcon,
  LinkIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  ShieldCheckIcon,
  SitemapIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import {
  FIRST_SIGN_IN,
  SIGN_IN_ICONS,
  SIGN_IN_PRESETS,
  type FirstSignIn,
  type SignInIcon,
  type SignInPreset,
  type SignInProvider,
  type SignInProviderKind,
} from '@vigil/shared';
import { ApiError, auth, read, write } from '../../lib/api';
import { ago } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A, query, setQuery } from '../../lib/router';
import { Facts, Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { RowTile } from '../../components/SidePanels';
import { FaultNotice } from '../../components/FaultNotice';
import { TextField } from '../../components/ConfigForm';
import { useAsk } from '../../components/AskFirst';
import { Why } from '../../components/why';
import { refreshFacts } from '../../shell/settings-pages';
import { ProviderIcon } from '../sign-in-frame';
import { act, AdminOnly, LatestChanges, SettingsPage } from './kit';
import { type Group } from './people';
import { CopyValue, DialogField, Row, RowList, dots } from './rows';
import { Msg, t, tk } from '../../i18n';

type Provider = SignInProvider & {
  test: { ok: boolean; at: number; by: string; subject?: string; username?: string; email?: string; name?: string; error?: string } | null;
};
interface Settings {
  password_sign_in: boolean;
  password_off_blocked: string | null;
  my_providers: string[];
  public_url: string;
}
const OPS = [
  'CreateSignInProvider',
  'UpdateSignInProvider',
  'DeleteSignInProvider',
  'SetPasswordSignIn',
  'EnablePasswordSignInFromShell',
  'ApproveUser',
  'DenyUser',
  'LinkLogin',
  'UnlinkLogin',
];
const firstWord = (f: FirstSignIn) => tk(`settings.siFirst.${f}`);
const firstLine = (f: FirstSignIn) => tk(`settings.siFirstLine.${f}`);
/** the two protocols by their names (the same in every language) */
const KIND_WORD: Record<SignInProviderKind, string> = { oidc: 'OpenID Connect', oauth2: 'OAuth 2.0' }; // i18n-ignore: protocols' names
/** the way back from Core's host, in the published image's container (a command, as it is typed) */
const RECOVER = 'docker exec -it vigil vigil enable-password-sign-in'; // i18n-ignore: a command
const hostOf = (p: Provider) => {
  try {
    return new URL(p.kind === 'oidc' ? p.issuer : p.authorize_url).host;
  } catch {
    return '';
  }
};
/** a provider's icon on a row's tile */
const ProviderTile = ({ p, on }: { p: { id: string; name: string; icon: SignInIcon; kind: SignInProviderKind }; on?: boolean }) => (
  <span
    aria-hidden="true"
    className={cn(
      'grid size-9 shrink-0 place-items-center rounded-md [&_svg]:size-4.5',
      on ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground',
    )}
  >
    <ProviderIcon provider={p} />
  </span>
);

export function SignInPage() {
  return (
    <AdminOnly title={t('settings.siTitle')}>
      <SignIn />
    </AdminOnly>
  );
}

function SignIn() {
  const providers = useRead(() => read('ListSignInProviders'), []);
  const settings = useRead(() => read('GetSignInSettings'), []);
  const groups = useRead(() => read('ListUserGroups', {}), []);
  const directory = useRead(() => read('GetLdapSettings'), []);
  const { ask, Asking } = useAsk();
  const reload = () => {
    providers.refetch();
    settings.refetch();
    refreshFacts(true);
  };
  const list = providers.value ?? [];
  const on = list.filter((p) => p.enabled);

  // back from a test sign-in: the provider it was for, kept on the page until closed
  const [tested, setTested] = useState<string | null>(null);
  useEffect(() => {
    const id = query().get('tested');
    if (id) {
      setTested(id);
      setQuery({ tested: null });
    }
  }, []);
  const testedProvider = list.find((p) => p.id === tested);
  const [editing, setEditing] = useState<Provider | true | null>(null);
  const [preset, setPreset] = useState<SignInPreset | null>(null);
  const [testing, setTesting] = useState('');

  const add = (ps: SignInPreset | null) => {
    setPreset(ps);
    setEditing(true);
  };
  const toggle = async (p: Provider, enabled: boolean) => {
    await act(
      () => write('UpdateSignInProvider', { provider: p.id, enabled }),
      enabled ? t('settings.siTurnedOn', { name: p.name }) : t('settings.siTurnedOff', { name: p.name }),
    );
    reload();
  };
  const remove = async (p: Provider) => {
    const yes = await ask({
      title: t('settings.siRemoveName', { name: p.name }),
      body: t('settings.siRemoveBody', { n: p.identities }),
      confirm: t('settings.remove'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DeleteSignInProvider', { provider: p.id }), t('settings.siRemoved', { name: p.name }));
    reload();
  };
  /** the whole round trip in this tab: Core answers the provider's address, and the provider sends the browser back here */
  const test = async (p: Provider) => {
    setTesting(p.id);
    try {
      const r = await auth.post<{ url?: string; failed?: boolean }>('sso/test', { provider: p.id });
      if (r.url) {
        window.location.href = r.url;
        return;
      }
      setTested(p.id);
      reload();
    } catch (e) {
      toast.error(t('settings.siTestDidNotStart'), { description: e instanceof ApiError ? e.message : String(e) });
    }
    setTesting('');
  };

  const sub =
    providers.value && settings.value
      ? `${on.length ? t('settings.siProvidersOn', { n: on.length }) : t('settings.siNoProviderOn')} · ${settings.value.password_sign_in ? t('settings.siPasswordOn') : t('settings.siPasswordOff')}`
      : t('settings.readingTheSettings');

  return (
    <SettingsPage
      title={t('settings.siTitle')}
      description={sub}
      actions={
        list.length ? (
          <Button variant="outline" onClick={() => add(null)}>
            <PlusIcon aria-hidden="true" />
            {t('settings.siAddProvider')}
          </Button>
        ) : undefined
      }
      side={
        <>
          <HowItWorks />
          <LatestChanges title={t('settings.latestChangesHere')} match={{ ops: OPS }} n={6} />
        </>
      }
    >
      {testedProvider?.test ? (
        <TestResult
          provider={testedProvider}
          linked={!!settings.value?.my_providers.includes(testedProvider.id)}
          onClose={() => setTested(null)}
          onTurnOn={() => void toggle(testedProvider, true)}
        />
      ) : null}

      {providers.fault ? <FaultNotice of={providers} /> : null}
      {!providers.value ? null : list.length ? (
        <Section title={t('settings.siProviders')} description={t('settings.siProvidersFacts', { n: list.length, on: on.length })} flush>
          <RowList label={t('settings.siProviders')}>
            {list.map((p) => (
              <Row
                key={p.id}
                data-row={p.id}
                lead={<ProviderTile p={p} on={p.enabled} />}
                title={
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{p.name}</span>
                    <Badge variant={p.enabled ? 'secondary' : 'outline'}>{p.enabled ? t('settings.on') : t('settings.off')}</Badge>
                    {!p.tested_at ? (
                      <Badge variant={p.test && !p.test.ok ? 'destructive' : 'warning'}>
                        {p.test && !p.test.ok ? t('settings.siTestFailed') : t('settings.siNotTested')}
                      </Badge>
                    ) : null}
                  </span>
                }
                line={dots([
                  KIND_WORD[p.kind],
                  hostOf(p),
                  t('settings.siFirstIs', { what: firstWord(p.first_sign_in) }),
                  t('settings.siIdentities', { n: p.identities }),
                  p.tested_at ? t('settings.siTestedAgo', { ago: ago(p.tested_at) }) : undefined,
                ])}
                end={
                  <>
                    <Button variant={p.tested_at ? 'ghost' : 'outline'} size="sm" working={testing === p.id} onClick={() => void test(p)}>
                      <PlayIcon aria-hidden="true" />
                      {testing === p.id ? t('settings.testing') : t('settings.siTest')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('settings.siEditName', { name: p.name })}
                      title={t('settings.siEditName', { name: p.name })}
                      onClick={() => {
                        setPreset(null);
                        setEditing(p);
                      }}
                    >
                      <PencilIcon aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('settings.siRemoveName', { name: p.name })}
                      title={t('settings.siRemoveName', { name: p.name })}
                      onClick={() => void remove(p)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                    <Switch
                      aria-label={t('settings.siTurnName', { name: p.name })}
                      checked={p.enabled}
                      onCheckedChange={(v) => void toggle(p, v)}
                    />
                  </>
                }
              />
            ))}
          </RowList>
        </Section>
      ) : (
        <Section title={t('settings.siAddFirst')} description={t('settings.siAddFirstLine')}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-2" data-presets="">
            {SIGN_IN_PRESETS.map((ps) => (
              <button
                key={ps.id}
                type="button"
                onClick={() => add(ps)}
                className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-card p-3 text-left text-ui hover:border-border-strong hover:bg-accent focus-visible:focus-ring"
              >
                <ProviderTile p={ps} />
                <span className="grid min-w-0">
                  <span className="truncate font-medium text-foreground">{ps.name}</span>
                  <span className="truncate text-meta text-muted-foreground">{KIND_WORD[ps.kind]}</span>
                </span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => add(null)}
              className="flex min-w-0 items-center gap-3 rounded-lg border border-dashed border-border p-3 text-left text-ui hover:border-border-strong hover:bg-accent focus-visible:focus-ring"
            >
              <RowTile icon={PlusIcon} />
              <span className="grid min-w-0">
                <span className="truncate font-medium text-foreground">{t('settings.siAnother')}</span>
                <span className="line-clamp-2 text-meta text-muted-foreground">{t('settings.siAnotherLine')}</span>
              </span>
            </button>
          </div>
        </Section>
      )}

      {directory.value ? (
        <Section title={t('settings.siDirectory')} flush>
          <A
            href="/settings/sign-in/directory"
            morph={false}
            className="flex min-w-0 items-center gap-3 px-5 py-3 text-ui hover:bg-accent focus-visible:focus-ring"
            data-directory-row=""
          >
            <RowTile icon={SitemapIcon} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex flex-wrap items-center gap-1.5 text-foreground">
                {t('settings.siDirectoryRow')}
                <Badge variant={directory.value.enabled ? 'secondary' : 'outline'}>
                  {directory.value.enabled ? t('settings.on') : t('settings.off')}
                </Badge>
              </span>
              <span className="text-meta text-muted-foreground">
                {directory.value.enabled
                  ? dots([
                      t('count.server', { n: directory.value.urls.length }),
                      t('count.groupMapping', { n: directory.value.group_map.length }),
                    ])
                  : t('settings.siDirectoryLine')}
              </span>
            </span>
            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </A>
        </Section>
      ) : directory.fault ? (
        <FaultNotice of={directory} />
      ) : null}

      {settings.fault ? <FaultNotice of={settings} /> : null}
      {settings.value ? <PasswordCard settings={settings.value} providers={list} onChanged={reload} /> : null}

      <ProviderDialog
        editing={editing}
        preset={preset}
        groups={(groups.value ?? []).filter((g) => !g.everyone)}
        publicUrl={settings.value?.public_url ?? window.location.origin}
        taken={list.map((p) => p.id)}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

/** How sign-in works: what a provider says, how an account is found, two-step sign-in, the docs. */
function HowItWorks() {
  return (
    <Section title={t('settings.siHow')} flush>
      <RowList label={t('settings.siHow')}>
        <Row lead={<RowTile icon={ShieldCheckIcon} />} title={t('settings.siHowAuthOnly')} line={t('settings.siHowAuthOnlyLine')} />
        <Row lead={<RowTile icon={IdCardIcon} />} title={t('settings.siHowIdentity')} line={t('settings.siHowIdentityLine')} />
        <Row lead={<RowTile icon={KeyRoundIcon} />} title={t('settings.siHowTwoStep')} line={t('settings.siHowTwoStepLine')} />
        <li>
          <a
            href="/docs/security/sso"
            className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
          >
            <RowTile icon={BookOpenIcon} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-foreground">{t('settings.siHowDocs')}</span>
              <span className="text-meta text-muted-foreground">{t('settings.siHowDocsLine')}</span>
            </span>
          </a>
        </li>
      </RowList>
    </Section>
  );
}

/** What the last test sign-in saw: who the provider said it was, or why it did not work. */
function TestResult({
  provider: p,
  linked,
  onClose,
  onTurnOn,
}: {
  provider: Provider;
  linked: boolean;
  onClose: () => void;
  onTurnOn: () => void;
}) {
  const res = p.test!;
  return (
    <Section
      title={res.ok ? t('settings.siTestWorked', { name: p.name }) : t('settings.siTestFailedFor', { name: p.name })}
      description={res.ok ? t('settings.siTestWorkedLine') : undefined}
      actions={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('settings.siCloseResult')}
          title={t('settings.siCloseResult')}
          onClick={onClose}
        >
          <CloseIcon aria-hidden="true" />
        </Button>
      }
    >
      <div role="region" aria-label={t('settings.siTestResult')} className="grid gap-4" data-test-result={res.ok ? 'ok' : 'failed'}>
        {res.ok ? (
          <>
            <Facts
              rows={[
                [t('settings.siSawSubject'), <code className="font-mono">{res.subject}</code>],
                ...(res.username ? ([[t('settings.username'), res.username]] as [string, string][]) : []),
                ...(res.email ? ([[t('settings.email'), res.email]] as [string, string][]) : []),
                ...(res.name ? ([[t('settings.siSawName'), res.name]] as [string, string][]) : []),
              ]}
            />
            <div className="flex flex-wrap gap-2">
              {!p.enabled ? (
                <Button onClick={onTurnOn}>
                  <CheckCircleIcon aria-hidden="true" />
                  {t('settings.siTurnOnNow', { name: p.name })}
                </Button>
              ) : null}
              {!linked && p.enabled ? (
                <A href="/profile?section=sign-in" morph={false} className={buttonVariants({ variant: 'outline' })}>
                  <LinkIcon aria-hidden="true" />
                  {t('settings.siLinkYours')}
                </A>
              ) : null}
            </div>
          </>
        ) : (
          <Notice tone="fail" icon={AlertCircleIcon}>
            <span className="font-medium">{t('settings.siTestWhy')}</span> {res.error}
          </Notice>
        )}
      </div>
    </Section>
  );
}

/** Password sign-in: its switch (turning it off asks first), the two things that must hold before it goes off, and the way back. */
function PasswordCard({ settings: s, providers, onChanged }: { settings: Settings; providers: Provider[]; onChanged: () => void }) {
  const { ask, Asking } = useAsk();
  const hasTested = providers.some((x) => x.enabled && x.tested_at);
  const linked = providers.some((x) => x.enabled && x.tested_at && s.my_providers.includes(x.id));
  const blocked = s.password_sign_in && !!s.password_off_blocked;
  const set = async (enabled: boolean) => {
    if (!enabled) {
      const yes = await ask({
        title: t('settings.siPasswordAskTitle'),
        body: t('settings.siPasswordAskBody'),
        confirm: t('settings.siPasswordAskConfirm'),
      });
      if (!yes) return;
    }
    await act(
      () => write('SetPasswordSignIn', { enabled }),
      enabled ? t('settings.siPasswordTurnedOn') : t('settings.siPasswordTurnedOff'),
    );
    onChanged();
  };
  const guard = (ok: boolean, words: string) => (
    <li className="flex items-center gap-2 text-ui" data-guard={ok ? 'ok' : 'open'}>
      {ok ? (
        <CheckCircleIcon aria-hidden="true" className="size-4 text-success-text" />
      ) : (
        <CircleIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      )}
      <span className="text-foreground">{words}</span>
      <span className="sr-only">{ok ? t('settings.yes') : t('settings.no')}</span>
    </li>
  );
  return (
    <Section title={t('settings.siPasswordTitle')} description={t('settings.siPasswordLine')} flush>
      <RowList label={t('settings.siPasswordTitle')}>
        <Row
          lead={<RowTile icon={KeyRoundIcon} />}
          title={t('settings.siPasswordSwitch')}
          line={s.password_sign_in ? t('settings.siPasswordOnLine') : t('settings.siPasswordOffLine')}
          end={
            blocked ? (
              <Why why={tk(s.password_off_blocked!, undefined, '')} mode="readOnly">
                <Switch
                  aria-label={t('settings.siPasswordSwitch')}
                  checked
                  readOnly
                  aria-disabled
                  className="cursor-not-allowed opacity-50"
                />
              </Why>
            ) : (
              <Switch aria-label={t('settings.siPasswordSwitch')} checked={s.password_sign_in} onCheckedChange={(v) => void set(v)} />
            )
          }
        />
      </RowList>
      {s.password_sign_in ? (
        <div className="grid gap-2 border-t border-border px-5 py-3">
          <p className="text-ui font-medium text-foreground">{t('settings.siGuardsTitle')}</p>
          <ul className="grid gap-1.5">
            {guard(hasTested, t('settings.siGuardTested'))}
            <li className="flex flex-wrap items-center gap-2 text-ui" data-guard={linked ? 'ok' : 'open'}>
              {linked ? (
                <CheckCircleIcon aria-hidden="true" className="size-4 text-success-text" />
              ) : (
                <CircleIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              )}
              <span className="text-foreground">{t('settings.siGuardLinked')}</span>
              <span className="sr-only">{linked ? t('settings.yes') : t('settings.no')}</span>
              {hasTested && !linked ? (
                <A href="/profile?section=sign-in" morph={false} className={buttonVariants({ variant: 'outline', size: 'xs' })}>
                  <LinkIcon aria-hidden="true" />
                  {t('settings.siLinkYours')}
                </A>
              ) : null}
            </li>
          </ul>
        </div>
      ) : null}
      <div className="grid gap-2 border-t border-border px-5 py-3">
        <CommandSnippet commands={{ recover: RECOVER }} label={t('settings.siRecover')} prompt="$" />
        <p className="text-ui text-muted-foreground">
          <Msg
            k="settings.siRecoverMore"
            values={{
              a: (inner) => (
                <a href="/docs/security/sso#locked-out" target="_blank" rel="noopener" className="text-mark underline underline-offset-4">
                  {inner}
                </a>
              ),
            }}
          />
        </p>
      </div>
      <Asking />
    </Section>
  );
}

interface Draft {
  id: string;
  name: string;
  icon: SignInIcon;
  kind: SignInProviderKind;
  client_id: string;
  client_secret: string;
  scopes: string;
  issuer: string;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  field_id: string;
  field_username: string;
  field_email: string;
  field_name: string;
  first_sign_in: FirstSignIn;
  groups: string[];
  link_provisioned: boolean;
}
const EMPTY: Draft = {
  id: '',
  name: '',
  icon: 'key',
  kind: 'oidc',
  client_id: '',
  client_secret: '',
  scopes: 'openid email profile',
  issuer: '',
  authorize_url: '',
  token_url: '',
  userinfo_url: '',
  field_id: 'id',
  field_username: 'username',
  field_email: 'email',
  field_name: 'name',
  first_sign_in: 'pending',
  groups: [],
  link_provisioned: false,
};
const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
type Option = { value: string; label: string };

function ProviderDialog(p: {
  editing: Provider | true | null;
  preset: SignInPreset | null;
  groups: Group[];
  publicUrl: string;
  taken: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const uid = useId();
  const [d, setD] = useState<Draft>(EMPTY);
  const [presetId, setPresetId] = useState('');
  const [idTyped, setIdTyped] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const isNew = p.editing === true;
  const prev = p.editing && p.editing !== true ? p.editing : undefined;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setErr('');
    setD((x) => ({ ...x, [k]: v }));
  };
  const applyPreset = (ps: SignInPreset | null) => {
    setPresetId(ps?.id ?? '');
    setIdTyped(false);
    setD(ps ? { ...EMPTY, ...ps, id: ps.id, first_sign_in: 'pending', groups: [], client_id: '', client_secret: '' } : { ...EMPTY });
  };
  // each opening starts from the provider it is for, or from the preset it was opened with
  useEffect(() => {
    setErr('');
    if (!p.editing) return;
    if (p.editing === true) return applyPreset(p.preset);
    setPresetId('');
    setIdTyped(true);
    setD({ ...EMPTY, ...p.editing, client_secret: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.editing]);
  const id = isNew && !idTyped ? slug(d.name) : d.id;
  const redirect = `${p.publicUrl.replace(/\/+$/, '')}/auth/sso/${id || '…'}/callback`;
  const idClash = isNew && !!id && p.taken.includes(id);
  const ready =
    !!d.name.trim() &&
    !!id &&
    !idClash &&
    !!d.client_id.trim() &&
    (d.kind === 'oidc'
      ? !!d.issuer.trim()
      : !!d.authorize_url.trim() && !!d.token_url.trim() && !!d.userinfo_url.trim() && !!d.field_id.trim());
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setErr('');
    const body = { ...d, client_secret: d.client_secret || undefined, groups: d.first_sign_in === 'groups' ? d.groups : [] };
    try {
      if (isNew) await write('CreateSignInProvider', { ...body, id });
      else await write('UpdateSignInProvider', { ...body, provider: id });
      toast.success(isNew ? t('settings.siAdded', { name: d.name }) : t('settings.siSaved', { name: d.name }));
      p.onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const icons = SIGN_IN_ICONS.map((i) => ({ value: i, label: tk(`settings.siIcon.${i}`) }));
  const firsts = FIRST_SIGN_IN.map((f) => ({ value: f, label: firstWord(f) }));
  const groupOptions = useMemo<Option[]>(() => p.groups.map((g) => ({ value: g.id, label: g.name })), [p.groups]);
  const pickedGroups = groupOptions.filter((o) => d.groups.includes(o.value));
  const text = (k: keyof Draft, label: string, o: { line?: string; placeholder?: string; mono?: boolean; type?: 'password' } = {}) => (
    <DialogField label={label} id={`${uid}-${k}`} line={o.line}>
      <TextField
        id={`${uid}-${k}`}
        value={String(d[k] ?? '')}
        onInput={(v) => set(k, v as never)}
        placeholder={o.placeholder}
        mono={o.mono}
        type={o.type}
        autoComplete={o.type === 'password' ? 'new-password' : undefined}
      />
    </DialogField>
  );
  return (
    <Dialog open={!!p.editing} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" data-dialog="provider">
        <DialogHeader>
          <DialogTitle>{isNew ? t('settings.siAddProvider') : t('settings.siEditName', { name: prev?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('settings.siDialogLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {isNew ? (
            <DialogField label={t('settings.siStartFrom')}>
              <span role="group" aria-label={t('settings.siStartFrom')} className="flex flex-wrap gap-1">
                {SIGN_IN_PRESETS.map((ps) => (
                  <Toggle
                    key={ps.id}
                    size="sm"
                    variant="outline"
                    pressed={presetId === ps.id}
                    onPressedChange={() => applyPreset(presetId === ps.id ? null : ps)}
                  >
                    {ps.name}
                  </Toggle>
                ))}
              </span>
            </DialogField>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            {text('name', t('settings.siName'), { line: t('settings.siNameLine'), placeholder: t('settings.siNamePlaceholder') })}
            <DialogField label={t('settings.siIconLabel')} id={`${uid}-icon`}>
              <Select<SignInIcon> items={icons} value={d.icon} onValueChange={(v) => v && set('icon', v)}>
                <SelectTrigger id={`${uid}-icon`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {icons.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DialogField>
          </div>
          <SegmentedControl<SignInProviderKind>
            aria-label={t('settings.kind')}
            value={d.kind}
            onValueChange={(k) =>
              setD((x) => ({ ...x, kind: k, scopes: k === 'oidc' && !/\bopenid\b/.test(x.scopes) ? 'openid email profile' : x.scopes }))
            }
            className="w-full"
          >
            <SegmentedControlItem value="oidc">{KIND_WORD.oidc}</SegmentedControlItem>
            <SegmentedControlItem value="oauth2">{KIND_WORD.oauth2}</SegmentedControlItem>
          </SegmentedControl>
          <DialogField
            label={t('settings.siRedirect')}
            line={
              <>
                {t('settings.siRedirectLine')}
                {idClash ? <span className="mt-1 block text-destructive-text">{t('settings.siIdTaken', { id })}</span> : null}
              </>
            }
          >
            <CopyValue value={redirect} label={t('settings.siCopyRedirect')} />
          </DialogField>
          {d.kind === 'oidc' ? (
            text('issuer', t('settings.siIssuer'), {
              mono: true,
              placeholder: 'https://authentik.example.com/application/o/vigil/',
              line: t('settings.siIssuerLine'),
            })
          ) : (
            <>
              {text('authorize_url', t('settings.siAuthorizeUrl'), { mono: true, placeholder: 'https://github.com/login/oauth/authorize' })}
              {text('token_url', t('settings.siTokenUrl'), { mono: true, placeholder: 'https://github.com/login/oauth/access_token' })}
              {text('userinfo_url', t('settings.siUserinfoUrl'), { mono: true, placeholder: 'https://api.github.com/user' })}
              <div className="grid gap-4 sm:grid-cols-2">
                {text('field_id', t('settings.siFieldId'), { mono: true, line: t('settings.siFieldIdLine') })}
                {text('field_username', t('settings.siFieldUsername'), { mono: true })}
                {text('field_email', t('settings.siFieldEmail'), { mono: true })}
                {text('field_name', t('settings.siFieldName'), { mono: true })}
              </div>
            </>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {text('client_id', t('settings.siClientId'), { mono: true })}
            {text('client_secret', t('settings.siClientSecret'), {
              mono: true,
              type: 'password',
              placeholder: prev?.has_client_secret ? '••••••••' : '',
              line: prev?.has_client_secret ? t('settings.siSecretSaved') : t('settings.siSecretLine'),
            })}
          </div>
          {text('scopes', t('settings.siScopes'), { mono: true, line: t('settings.siScopesLine') })}
          <DialogField label={t('settings.siFirstLabel')} id={`${uid}-first`} line={firstLine(d.first_sign_in)}>
            <Select<FirstSignIn> items={firsts} value={d.first_sign_in} onValueChange={(v) => v && set('first_sign_in', v)}>
              <SelectTrigger id={`${uid}-first`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {firsts.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </DialogField>
          {d.first_sign_in === 'groups' ? (
            <DialogField label={t('settings.siGroups')} line={groupOptions.length ? t('settings.siGroupsLine') : t('settings.siNoGroups')}>
              <MultiSelect<Option>
                items={groupOptions}
                value={pickedGroups}
                onValueChange={(v) =>
                  set(
                    'groups',
                    v.map((o) => o.value),
                  )
                }
                itemToStringLabel={(o: Option) => o.label}
                isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
              >
                <SelectionInput label={t('settings.siGroups')} />
                <MultiSelectContent>
                  <MultiSelectList>
                    {(o: Option) => (
                      <MultiSelectItem key={o.value} value={o}>
                        {o.label}
                      </MultiSelectItem>
                    )}
                  </MultiSelectList>
                </MultiSelectContent>
              </MultiSelect>
            </DialogField>
          ) : null}
          {/* the directory that provisions accounts here (SCIM) is an OpenID Connect provider: an admin says which */}
          {d.kind === 'oidc' ? (
            <label className="flex items-start justify-between gap-3 text-ui">
              <span className="grid gap-0.5">
                <span className="font-medium text-foreground">{t('settings.siLinkProvisioned')}</span>
                <span className="text-meta text-muted-foreground">{t('settings.siLinkProvisionedLine')}</span>
              </span>
              <Switch
                aria-label={t('settings.siLinkProvisioned')}
                checked={d.link_provisioned}
                onCheckedChange={(v) => set('link_provisioned', v)}
              />
            </label>
          ) : null}
          {err ? (
            <Notice tone="fail" icon={AlertCircleIcon}>
              <span className="font-medium">{t('settings.siNotSaved')}</span> {err}
            </Notice>
          ) : null}
          {isNew ? <p className="text-meta text-muted-foreground">{t('settings.siNewNote')}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!ready} working={saving} onClick={() => void save()}>
            {isNew ? t('settings.siAddProvider') : t('parts.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

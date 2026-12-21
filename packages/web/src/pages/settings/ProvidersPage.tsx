/**
 * Settings › Git and registry accounts: the tokens Vigil clones private repositories with, and pulls and pushes images
 * with, as two tables in cards one under the other. An account has no page: a press opens it under its row (its domain
 * and token, whether a git account clones over HTTPS, how a config names it and the configs that use it; Replace the
 * token and Remove at its end, for admins). A token goes in once and never comes back to the browser: it can be
 * replaced, not read. Then the accounts Core's config file brings beyond those (when it brings any), and the latest
 * changes to accounts.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import { BoxIcon, BranchIcon, KeyRoundIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write, ApiError } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { Section } from '../../components/page';
import { useAsk } from '../../components/AskFirst';
import { Why } from '../../components/why';
import {
  act,
  ItemTable,
  LatestChanges,
  NameCell,
  SettingsPage,
  Tile,
  useAdmin,
  useChoice,
  useConfigs,
  UsesChips,
  useSettingsFact,
  type Opened,
} from './kit';
import { SwitchRow } from './switch-row';
import { t } from '../../i18n';

type Kind = 'GitAccount' | 'RegistryAccount';
type Account = ReadResult<'GetRegistryAccount'> | ReadResult<'GetGitAccount'>;
type FromConfig = ReadResult<'ListGitAccountsFromConfig'>[number];
const usesHttps = (account: Account) => 'https' in account && !!account.https;
const keyOf = (kind: Kind, a: Account) => `${kind === 'GitAccount' ? 'git' : 'reg'}:${a.id}`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function ProvidersPage() {
  const admin = useAdmin();
  const git = useRead(() => read('ListGitAccounts'), [], { fallback: [] });
  const regs = useRead(() => read('ListRegistryAccounts'), [], { fallback: [] });
  // what Core's own config file brings (read only here)
  const fromGit = useRead(() => read('ListGitAccountsFromConfig'), [], { fallback: [] });
  const fromRegs = useRead(() => read('ListRegistryAccountsFromConfig'), [], { fallback: [] });
  useSettingsFact('accounts', git.fault || regs.fault || !git.value || !regs.value ? undefined : git.value.length + regs.value.length);
  const choice = useChoice();
  const configs = useConfigs(!!choice.open);
  const { ask, Asking } = useAsk();
  const [adding, setAdding] = useState<Kind | null>(null);
  const [replacing, setReplacing] = useState<{ kind: Kind; a: Account } | null>(null);
  const refetch = (k: Kind) => (k === 'GitAccount' ? git.refetch() : regs.refetch());

  const setHttps = async (a: Account, https: boolean) => {
    git.mutate((l) => l?.map((x) => (x.id === a.id ? { ...x, https: Number(https) } : x)));
    if ((await act(() => write('UpdateGitAccount', { id: a.id, account: { https } }))) === undefined) git.refetch();
  };
  const remove = async (kind: Kind, a: Account) => {
    const ok = await ask({
      title: t('settings.removeUsernameOnDomain', { username: a.username, domain: a.domain }),
      body: t('settings.whateverUsesItCanNo'),
      confirm: t('settings.remove'),
      cancel: t('settings.keepTheAccount'),
      danger: true,
    });
    if (!ok) return;
    choice.choose(null);
    await act(() => write(`Delete${kind}`, { id: a.id }), t('settings.removedUsername', { username: a.username }));
    refetch(kind);
  };

  /** what an account shows under its row */
  const opened =
    (kind: Kind) =>
    (a: Account): Opened => {
      const isGit = kind === 'GitAccount';
      const uses = configs.where((b) =>
        isGit
          ? new RegExp(`git_account\\s*=\\s*"${esc(a.username)}"`).test(b.body) &&
            (a.domain === 'github.com' || b.body.includes(`"${a.domain}"`))
          : new RegExp(`(image_)?registry_account\\s*=\\s*"${esc(a.username)}"`).test(b.body),
      );
      return {
        label: t('settings.usernameOnDomain', { username: a.username, domain: a.domain }),
        facts: [
          [t('settings.domain'), <code className="font-mono">{a.domain}</code>],
          [t('settings.token'), a.token ? t('settings.keptInCoreItCan') : t('settings.none')],
          ...(isGit
            ? ([
                [
                  t('settings.clonesOverHttps'),
                  admin ? (
                    <Switch
                      aria-label={t('settings.cloneDomainOverHttps', { domain: a.domain })}
                      checked={usesHttps(a)}
                      onCheckedChange={(v) => void setHttps(a, v)}
                    />
                  ) : usesHttps(a) ? (
                    t('settings.on')
                  ) : (
                    t('settings.off')
                  ),
                ],
              ] as [string, ReactNode][])
            : []),
          [
            t('settings.inAConfig'),
            <code className="font-mono break-all">
              {isGit
                ? t('settings.gitProviderDomainGitAccount', { domain: a.domain, username: a.username })
                : t('settings.registryProviderDomainRegistryAccount', { domain: a.domain, username: a.username })}
            </code>,
          ],
          [
            t('settings.usedBy'),
            configs.read.fault ? (
              <span className="text-destructive-text">{configs.read.fault.message}</span>
            ) : (
              <UsesChips uses={uses} empty={isGit ? t('settings.noConfigYouCanRead') : t('settings.noConfigYouCanRead2')} />
            ),
          ],
        ],
        actions: admin ? (
          <>
            <Button variant="outline" size="sm" onClick={() => setReplacing({ kind, a })}>
              <KeyRoundIcon aria-hidden="true" />
              {t('settings.replaceTheToken')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void remove(kind, a)}>
              <TrashIcon aria-hidden="true" />
              {t('settings.remove')}
            </Button>
          </>
        ) : undefined,
      };
    };

  const section = (kind: Kind) => {
    const isGit = kind === 'GitAccount';
    const r = isGit ? git : regs;
    const list = r.value ?? [];
    return (
      <ItemTable<Account>
        label={isGit ? t('settings.gitAccounts') : t('settings.registryAccounts')}
        title={isGit ? t('settings.git') : t('settings.imageRegistries')}
        facts={
          r.value && !r.fault
            ? list.length
              ? t('count.account', { n: list.length })
              : isGit
                ? t('settings.nonePublicRepositoriesNeedNone')
                : t('settings.nonePublicImagesNeedNone')
            : undefined
        }
        actions={
          admin ? (
            <Button variant="ghost" size="xs" onClick={() => setAdding(kind)}>
              <PlusIcon aria-hidden="true" />
              {t('settings.newAccount')}
            </Button>
          ) : undefined
        }
        columns={[{ label: t('settings.colAccount') }, { label: t('settings.domain') }, { label: t('settings.token'), wide: true }]}
        rows={list}
        keyOf={(a) => keyOf(kind, a)}
        of={r}
        choice={choice}
        opened={opened(kind)}
        empty={r.loading && !r.value ? t('settings.readingAccounts') : undefined}
        cells={(a, open) => [
          <NameCell
            lead={<Tile icon={isGit ? BranchIcon : BoxIcon} tone={isGit ? 'mark' : undefined} />}
            name={a.username}
            open={open}
            onOpen={() => choice.toggle(keyOf(kind, a))}
          />,
          <span className="min-w-0">
            <code className="font-mono text-foreground">{a.domain}</code>
            {isGit && !usesHttps(a) ? <span> · {t('settings.overPlainHttp')}</span> : null}
          </span>,
          a.token ? t('settings.tokenKeptInCore') : t('settings.noToken'),
        ]}
      />
    );
  };

  // what Core's config file brings beyond the accounts above (the reads list those too: said once)
  const extra = (x: FromConfig, list: Account[] | undefined) => ({
    ...x,
    accounts: x.accounts.filter((a) => !(list ?? []).some((k) => k.domain === x.domain && k.username === a.username)),
  });
  const fromConfig = [
    ...(fromGit.value ?? []).map((x) => ({ x: extra(x, git.value), git: true })),
    ...(fromRegs.value ?? []).map((x) => ({ x: extra(x, regs.value), git: false })),
  ].filter((p) => p.x.accounts.length);

  return (
    <SettingsPage title={t('settings.gitAndRegistryAccounts')} description={t('settings.aTokenGoesInOnce')}>
      {section('GitAccount')}
      {section('RegistryAccount')}
      {fromConfig.length ? (
        <Section
          title={t('settings.fromCoreSConfigFile')}
          description={t('settings.tReadOnly', { t: t('count.provider', { n: fromConfig.length }) })}
          flush
        >
          <ul className="divide-y divide-border">
            {fromConfig.map((p) => (
              <li key={`${p.git ? 'git' : 'reg'}:${p.x.domain}`} className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui">
                <Tile icon={p.git ? BranchIcon : BoxIcon} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate font-mono text-foreground">{p.x.domain}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {p.x.accounts.map((a) => a.username).join(', ') || t('settings.noAccounts')}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <LatestChanges title={t('settings.latestChangesToAccounts')} match={{ has: ['GitAccount', 'RegistryAccount'] }} />
      <AddAccount kind={adding} onClose={() => setAdding(null)} onAdded={(k) => (setAdding(null), refetch(k))} />
      <ReplaceToken
        what={replacing}
        onClose={() => setReplacing(null)}
        onReplaced={(k) => {
          setReplacing(null);
          refetch(k);
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

/** A new account: its kind (opened for one), domain, username, token, and for git whether it clones over HTTPS. */
function AddAccount({ kind: opened, onClose, onAdded }: { kind: Kind | null; onClose: () => void; onAdded: (k: Kind) => void }) {
  const [kind, setKind] = useState<Kind>('GitAccount');
  const [domain, setDomain] = useState('github.com');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [https, setHttps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // opened for one kind: the form starts as that kind
  const [was, setWas] = useState<Kind | null>(null);
  const pick = (k: Kind) => {
    setKind(k);
    setDomain(k === 'GitAccount' ? 'github.com' : 'docker.io');
    setError('');
  };
  if (opened !== was) {
    setWas(opened);
    if (opened) pick(opened);
  }
  const missing = !domain.trim() ? t('settings.accountNeedsADomain') : !username.trim() ? t('settings.accountNeedsAUsername') : '';
  const add = async () => {
    if (missing || busy) return;
    setBusy(true);
    setError('');
    try {
      await write(`Create${kind}`, { account: { domain: domain.trim(), username: username.trim(), token, https } });
      toast.success(t('settings.addedUsername', { username: username.trim() }), { timeout: 1600 });
      setUsername('');
      setToken('');
      onAdded(kind);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!opened} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.newAccount')}</DialogTitle>
          <DialogDescription>{t('settings.theTokenIsStoredIn')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field>
            <FieldLabel>{t('settings.kind')}</FieldLabel>
            <SegmentedControl<Kind> value={kind} onValueChange={pick} aria-label={t('settings.kind')}>
              <SegmentedControlItem value="GitAccount">{t('settings.git')}</SegmentedControlItem>
              <SegmentedControlItem value="RegistryAccount">{t('settings.imageRegistry')}</SegmentedControlItem>
            </SegmentedControl>
          </Field>
          <Field>
            <FieldLabel>{t('settings.domain')}</FieldLabel>
            <Input
              value={domain}
              onValueChange={(v) => setDomain(String(v))}
              placeholder={kind === 'GitAccount' ? 'github.com' : 'ghcr.io'} // i18n-ignore: an address as typed
              className="font-mono"
              spellCheck={false}
            />
          </Field>
          <Field>
            <FieldLabel>{t('settings.username')}</FieldLabel>
            <Input value={username} onValueChange={(v) => setUsername(String(v))} autoComplete="off" spellCheck={false} autoFocus />
          </Field>
          <Field invalid={!!error}>
            <FieldLabel>{t('settings.token')}</FieldLabel>
            <Input type="password" value={token} onValueChange={(v) => setToken(String(v))} autoComplete="off" className="font-mono" />
            <FieldDescription>
              {kind === 'GitAccount' ? t('settings.aPersonalAccessTokenThat') : t('settings.aTokenOrPasswordThat')}
            </FieldDescription>
            {error ? <FieldError match>{error}</FieldError> : null}
          </Field>
          {kind === 'GitAccount' ? (
            <SwitchRow label={t('parts.cloneOverHttps')} line={t('settings.turnOffOnlyForA')} checked={https} onChange={setHttps} />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('settings.cancel')}
            </Button>
            <Why why={missing || undefined}>
              <Button type="submit" working={busy}>
                {t('settings.addAccount')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A new token for an account: the old one stops being used at once. */
function ReplaceToken({
  what,
  onClose,
  onReplaced,
}: {
  what: { kind: Kind; a: Account } | null;
  onClose: () => void;
  onReplaced: (k: Kind) => void;
}) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => {
    setToken('');
    setError('');
    onClose();
  };
  const replace = async () => {
    if (!what || !token || busy) return;
    setBusy(true);
    setError('');
    try {
      await write(`Update${what.kind}`, { id: what.a.id, account: { token } });
      setToken('');
      onReplaced(what.kind);
      toast.success(t('settings.tokenReplaced'), { timeout: 1600 });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!what} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.replaceTheTokenForUsername', { username: what?.a.username ?? '' })}</DialogTitle>
          <DialogDescription>{t('settings.onDomainTheOldToken', { domain: what?.a.domain ?? '' })}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void replace();
          }}
        >
          <Field invalid={!!error}>
            <FieldLabel>{t('settings.newToken')}</FieldLabel>
            <Input
              type="password"
              value={token}
              onValueChange={(v) => setToken(String(v))}
              autoComplete="off"
              className="font-mono"
              autoFocus
            />
            {error ? <FieldError match>{error}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {t('settings.cancel')}
            </Button>
            <Why why={token ? undefined : t('settings.typeTheNewToken')}>
              <Button type="submit" working={busy}>
                {t('settings.replace')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

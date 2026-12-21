/**
 * Settings › GitHub App: Vigil's GitHub App. With none yet, create it in one step (GitHub's manifest flow, for your
 * account or an organisation) or enter an app you already have; beside that, what it will ask for and the addresses
 * GitHub is given. With one, the work comes first (its installations, their repositories, what a push runs, what GitHub
 * sent lately and what each delivery ran), beside what it is (the app, what it asks for, removing it). When Core's
 * public URL is one GitHub cannot reach, or any GitHub account can install the app, the page says so first; with an
 * app, it offers Check for new commits instead (SetGithubAppPolling), and says so while that is on. Admins only, as
 * every call it makes. The app's key and secrets never come here: Core keeps them sealed.
 */
// i18n-dynamic: gh. hook.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ResourceType } from '@vigil/shared';
import { deliverySaid } from '@vigil/shared/i18n/said';
import { Avatar, AvatarFallback, AvatarImage, initialsOf, toneFor } from '@/etro/ui/avatar';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Label } from '@/etro/ui/label';
import { PasswordInput } from '@/etro/ui/password-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import {
  BranchIcon,
  CheckCircleIcon,
  ExternalIcon,
  FileTextIcon,
  InfoIcon,
  LockIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  TagIcon,
  TrashIcon,
  UploadIcon,
  WebhookIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, auth, read, write, errorText } from '../../lib/api';
import { ago, dateTime, opWords } from '../../lib/format';
import { hrefOf } from '../../lib/paths';
import { A, query, setQuery } from '../../lib/router';
import { useRead, type Read } from '../../lib/reads';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { Facts, Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { HookAddresses } from '../../components/WebhookUrls';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import { act, AdminOnly, Chip, DetailNotice, ItemTable, LinkChips, NameCell, SettingsPage, Tile } from './kit';
import { describeIn, type Kind } from '../../components/DeploySafety';
import { Msg, t, tk } from '../../i18n';

// ---------------------------------------------------------------- what Core answers
type GhApp = NonNullable<Status['app']>;
type Status = ReadResult<'GetGithubApp'>;
type Installation = ReadResult<'ListGithubAppInstallations'>[number];
type Delivery = ReadResult<'ListGithubAppDeliveries'>[number];
type AppRepo = ReadResult<'ListGithubAppRepos'>[number];
/** an app, build, repo or blueprint on a repository the app covers, and what the app's push does to it */
type PushTarget = ReadResult<'ListGithubAppPushTargets'>[number];

/** the repositories shown as chips before the rest are left to Deploy an app */
const REPO_CHIPS = 18;
/** deliveries arrive from GitHub at any time: they are read again this often while the page is in view */
const DELIVERIES_EVERY_MS = 8000;

/** what each permission is called, and why the app asks for it, in the person's language (Core says why in English) */
const PERMISSION: Record<string, { name: () => string; why: () => string; icon: Icon }> = {
  contents: { name: () => t('settings.ghPermNameContents'), why: () => t('settings.ghPermContents'), icon: FileTextIcon },
  metadata: { name: () => t('settings.ghPermNameMetadata'), why: () => t('settings.ghPermMetadata'), icon: InfoIcon },
  statuses: { name: () => t('settings.commitStatuses'), why: () => t('settings.ghPermStatuses'), icon: CheckCircleIcon },
};

const KIND_OF: Record<string, Kind> = { App: 'app', Build: 'build', Blueprint: 'blueprint', Workflow: 'workflow' };
/** what a push from the app does to it, in the reader's language: why it does not run, else its triggers in a sentence */
function targetWords(it: PushTarget): ReactNode {
  if ('say' in it && it.say) return tk(it.say.code, it.say.params, it.summary);
  if ('triggers' in it && it.triggers) return describeIn(it.triggers, KIND_OF[it.type] ?? 'app', { name: it.name });
  // neither: Core's English summary, marked so
  return <span lang="en">{it.summary}</span>;
}
/** a delivery's own sentence (Core keeps it in English) in the reader's language; any other text as Core kept it */
function outcomeWords(outcome: string): ReactNode {
  const c = deliverySaid(outcome);
  return c ? tk(c.code, c.params, outcome) : <span lang="en">{outcome}</span>;
}
/** why a delivery ran nothing: each app's, build's or blueprint's reason by its code, else the delivery's sentence */
function notRunWords(d: Delivery): ReactNode {
  const said = d.triggered.flatMap((x) => (x.say ? [tk(x.say.code, x.say.params)] : []));
  return said.length && said.length === d.triggered.length ? said.join(' · ') : outcomeWords(d.outcome);
}
/** a link that leaves Vigil (GitHub's pages): a new tab */
const away = { target: '_blank', rel: 'noreferrer' } as const;

export function GithubAppPage() {
  return (
    <AdminOnly title={t('settings.githubApp')}>
      <GithubApp />
    </AdminOnly>
  );
}

function GithubApp() {
  const status = useRead(() => read('GetGithubApp'), []);
  useFlash();
  const s = status.value;
  const app = s?.app ?? null;
  const main = !s ? (
    status.fault ? (
      <FaultNotice of={status} />
    ) : (
      <p role="status" className="text-ui text-muted-foreground">
        {t('settings.reading')}
      </p>
    )
  ) : app ? (
    <AppWork onChanged={status.refetch} />
  ) : (
    <CreateApp status={s} onDone={status.refetch} />
  );
  return (
    <SettingsPage
      title={t('settings.githubApp')}
      chips={
        s ? (
          app ? (
            <>
              <Chip>{app.name}</Chip>
              <Chip tone="quiet">{t('count.installation', { n: s.installations })}</Chip>
            </>
          ) : (
            <Chip tone="quiet">{t('settings.noAppYet')}</Chip>
          )
        ) : undefined
      }
      description={
        status.fault && !s
          ? t('settings.githubAppUnread')
          : app
            ? [
                t('settings.ownerFact', { owner_type: app.owner_type, owner: app.owner }),
                t('settings.madeAgoByCreatedBy', { ago: ago(app.created_at), created_by: app.created_by }),
                t('settings.pushesAndReleasesRunWhat'),
              ].join(' · ')
            : t('settings.oneAppGivesVigilThe')
      }
      actions={app ? <AppActions app={app} /> : undefined}
      side={s ? app ? <AppSide status={s} app={app} onChanged={status.refetch} /> : <Asks status={s} /> : undefined}
    >
      {s && !s.reachable ? (
        <DetailNotice
          title={app && s.poll ? t('settings.githubCannotReachChecking') : t('settings.githubCannotReachThisVigil')}
          tone={app && s.poll ? 'info' : 'warn'}
          icon={app && s.poll ? InfoIcon : undefined}
          detail={
            <span className="grid gap-2">
              <Msg
                k="settings.publicUrlUnreachable"
                values={{
                  url: s.public_url,
                  local: s.unreachable_reason ? 'yes' : 'no',
                  mono: (inner) => <code className="font-mono">{inner}</code>,
                }}
              />
              {app ? <span>{t('settings.pollInsteadDetail')}</span> : null}
            </span>
          }
          action={app ? <PollSwitch on={!!s.poll} onChanged={status.refetch} /> : undefined}
        />
      ) : app && s?.poll ? (
        <DetailNotice
          tone="info"
          icon={InfoIcon}
          title={t('settings.appChecksForNewCommits')}
          detail={t('settings.pollInsteadDetail')}
          action={<PollSwitch on onChanged={status.refetch} />}
        />
      ) : null}
      {app?.public ? (
        <DetailNotice
          title={t('settings.nameIsPublic', { name: app.name })}
          detail={
            <Msg
              k="settings.anyGithubAccountCanInstall"
              values={{
                link: (inner) => (
                  <a href={`${app.settings_url}/advanced`} {...away} className="text-mark underline-offset-2 hover:underline">
                    {inner}
                  </a>
                ),
              }}
            />
          }
        />
      ) : null}
      {main}
    </SettingsPage>
  );
}

/** Check for new commits instead of waiting for deliveries, for everything that takes the app's pushes: on or off. */
function PollSwitch({ on, onChanged }: { on: boolean; onChanged: () => void }) {
  const w = useWork();
  const flip = () =>
    void w.run(async () => {
      const r = await act(() => write('SetGithubAppPolling', { on: !on }), on ? t('settings.pollTurnedOff') : t('settings.pollTurnedOn'));
      if (!r) throw new Error('SetGithubAppPolling');
      onChanged();
    });
  return (
    <Button variant="outline" size="sm" working={w.working} seal={w.seal} onClick={flip}>
      <RefreshIcon aria-hidden="true" />
      {on ? t('settings.stopCheckingForCommits') : t('settings.checkForNewCommitsInstead')}
    </Button>
  );
}

/**
 * What GitHub's redirects came back with: Core keeps it as a one-time note for this browser and the address carries
 * only its id, so a link someone made up shows nothing. Said once, as a toast; the address is clean again.
 */
function useFlash() {
  useEffect(() => {
    const q = query();
    const flash = q.get('flash');
    if (flash || q.get('created') || q.get('installed') || q.get('error') || q.get('requested'))
      setQuery({ flash: null, created: null, installed: null, error: null, requested: null });
    if (!flash) return;
    void auth
      .get<Record<string, string | undefined>>(`github-app/flash?f=${encodeURIComponent(flash)}`)
      .then((said) => {
        if (said.created)
          toast.success(t('settings.createdIsMade', { created: said.created }), { description: t('settings.installItOnAnAccount') });
        if (said.installed)
          toast.success(t('settings.installedOnInstalled', { installed: said.installed }), {
            description: t('settings.itsRepositoriesAreReadyTo'),
          });
        if (said.requested) toast.info(t('settings.askedFor'), { description: t('settings.anOwnerOfThatOrganisation') });
        // an error stays until it is closed: it wants the person
        if (said.error) toast.error(t('settings.githubDidNotFinish'), { description: said.error, timeout: 0 });
      })
      // best-effort: the note was said once already (another tab), or it ran out; the page shows the app as it is
      .catch(() => {});
  }, []);
}

/** Core's answer to a start: GitHub's page to go to. A refusal is said in Core's words, and the button seals failed. */
async function goTo(name: 'StartGithubAppInstall' | 'StartGithubAppManifest', params: object) {
  const r = await act(() => write(name, params));
  if (!r) throw new Error(name);
  window.location.assign(r.url);
}

// ---------------------------------------------------------------- no app yet

function CreateApp({ status, onDone }: { status: Status; onDone: () => void }) {
  const [owner, setOwner] = useState<'user' | 'org'>('user');
  const [org, setOrg] = useState('');
  const [name, setName] = useState(status.suggested_name);
  const [enterprise, setEnterprise] = useState(false);
  const [server, setServer] = useState('');
  const [manual, setManual] = useState(false);
  const w = useWork();
  const ownedBy = useId();
  const ghes = useId();
  // why it cannot be created yet: the first thing missing
  const why = !name.trim()
    ? t('settings.ghAppNeedsAName')
    : owner === 'org' && !org.trim()
      ? t('settings.ghOrgNeedsItsLogin')
      : enterprise && !/^https?:\/\/\S+$/.test(server.trim())
        ? t('settings.ghServerNeedsAnAddress')
        : undefined;
  const create = () =>
    void w.run(() =>
      // Core's own page posts the manifest to GitHub; GitHub brings the browser back here
      goTo('StartGithubAppManifest', {
        name: name.trim(),
        org: owner === 'org' ? org.trim() : undefined,
        server_url: enterprise ? server.trim() : undefined,
      }),
    );
  return (
    <>
      <Section title={t('settings.createTheGithubApp')} description={t('settings.oneStepOnGithub')}>
        <div className="grid max-w-xl gap-5">
          <p className="text-ui text-muted-foreground">{t('settings.githubMakesTheAppIn')}</p>
          <div className="grid gap-2">
            <span id={ownedBy} className="text-ui font-medium text-foreground">
              {t('settings.ownedBy')}
            </span>
            <SegmentedControl<'user' | 'org'>
              aria-labelledby={ownedBy}
              value={owner}
              onValueChange={setOwner}
              className="justify-self-start"
            >
              <SegmentedControlItem value="user">{t('settings.myAccount')}</SegmentedControlItem>
              <SegmentedControlItem value="org">{t('settings.anOrganisation')}</SegmentedControlItem>
            </SegmentedControl>
          </div>
          {owner === 'org' ? (
            <Field>
              <FieldLabel>{t('settings.organisation')}</FieldLabel>
              <Input
                value={org}
                onValueChange={(v) => setOrg(String(v))}
                placeholder={t('settings.acme')}
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
              <FieldDescription>{t('settings.itsLoginOnGithubYou')}</FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel>{t('settings.name')}</FieldLabel>
            <Input value={name} onValueChange={(v) => setName(String(v))} maxLength={34} autoComplete="off" />
            <FieldDescription>{t('settings.uniqueOnGithubUpTo')}</FieldDescription>
          </Field>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor={ghes}>{t('settings.onGithubEnterpriseServer')}</Label>
            <Switch id={ghes} checked={enterprise} onCheckedChange={setEnterprise} />
          </div>
          {enterprise ? (
            <Field>
              <FieldLabel>{t('settings.serverAddress')}</FieldLabel>
              <Input
                value={server}
                onValueChange={(v) => setServer(String(v))}
                placeholder="https://github.example.com" // i18n-ignore: an address
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
              <FieldDescription>{t('settings.itsApiIsReadAt')}</FieldDescription>
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Why why={w.working ? undefined : why}>
              <Button working={w.working} seal={w.seal} onClick={why ? undefined : create}>
                <PlugIcon aria-hidden="true" />
                {w.working ? t('settings.openingGithub') : t('settings.createTheGithubApp')}
              </Button>
            </Why>
            <span className="text-ui text-muted-foreground">{t('settings.youConfirmItOnGithub')}</span>
          </div>
        </div>
      </Section>

      <Section title={t('settings.anAppYouAlreadyHave')}>
        <div className="flex flex-wrap items-center gap-3">
          <Tile icon={PlugIcon} />
          <span className="grid min-w-0 flex-1 basis-64 gap-0.5">
            <span className="text-ui font-medium text-foreground">{t('settings.enterItByHand')}</span>
            <span className="text-meta text-muted-foreground">{t('settings.itsAppIdItsPrivate')}</span>
          </span>
          <Button variant="outline" size="sm" onClick={() => setManual(true)}>
            {t('settings.enterAnExistingApp')}
          </Button>
        </div>
      </Section>
      <Section title={t('settings.addressesGithubIsGiven')}>
        <HookAddresses
          rows={[
            { what: t('app.webhook'), url: status.webhook_url },
            { what: t('settings.afterAnInstall'), url: status.setup_url },
            { what: t('settings.afterItIsMade'), url: status.redirect_url },
          ]}
        />
      </Section>
      <ManualApp
        open={manual}
        onClose={() => setManual(false)}
        onDone={() => {
          setManual(false);
          onDone();
        }}
      />
    </>
  );
}

/** What the app asks GitHub for: each permission with its level and why, then the events it listens for. */
function Asks({ status }: { status: Status }) {
  return (
    <Section title={t('settings.whatItAsksFor')} description={t('settings.nothingThatWritesCode')} flush>
      <ul className="divide-y divide-border">
        {status.permissions.map((x) => {
          const p = PERMISSION[x.name];
          return (
            <AskRow
              key={x.name}
              icon={p?.icon ?? LockIcon}
              name={p?.name() ?? x.name}
              level={x.level === 'write' ? t('settings.readAndWrite') : t('settings.read')}
              // a permission Vigil has no words for yet says Core's reason, in English
              why={p ? p.why() : <span lang="en">{x.why.replace(/^(Read|Write): /, '')}</span>}
            />
          );
        })}
        <AskRow
          icon={WebhookIcon}
          name={t('settings.events')}
          why={t('settings.joinTheyRunWhatEach', { join: status.events.join(', ') })}
        />
      </ul>
    </Section>
  );
}

function AskRow({ icon, name, level, why }: { icon: Icon; name: string; level?: string; why: ReactNode }) {
  return (
    <li className="flex items-start gap-3 px-5 py-3">
      <Tile icon={icon} tone="mark" size="sm" />
      <span className="grid min-w-0 gap-0.5">
        <span className="flex flex-wrap items-center gap-1.5 text-ui font-medium text-foreground">
          {name}
          {level ? <Chip tone="quiet">{level}</Chip> : null}
        </span>
        <span className="text-meta text-muted-foreground">{why}</span>
      </span>
    </li>
  );
}

/** An app made on GitHub before: its id, its key and its webhook secret, checked with GitHub before Core keeps them. */
function ManualApp({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [id, setId] = useState('');
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const why = !id.trim() || !key.trim() || !secret ? t('settings.ghManualNeedsAll') : undefined;
  const save = async () => {
    if (why || busy) return;
    setBusy(true);
    setError('');
    try {
      await write('RegisterGithubApp', {
        app_id: id.trim(),
        private_key: key,
        webhook_secret: secret,
        server_url: server.trim() || undefined,
      });
      setKey('');
      setSecret('');
      toast.success(t('settings.theGithubAppIsKept'), { description: t('settings.githubAcceptedItsKey'), timeout: 1800 });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.enterAnExistingApp')}</DialogTitle>
          <DialogDescription>{t('settings.vigilAsksGithubWithThis')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel>{t('settings.appId')}</FieldLabel>
            <Input
              value={id}
              onValueChange={(v) => setId(String(v))}
              placeholder="123456" // i18n-ignore: a number
              inputMode="numeric"
              className="font-mono"
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel>{t('settings.privateKey')}</FieldLabel>
            <Textarea
              value={key}
              onValueChange={(v) => setKey(String(v))}
              placeholder={t('settings.beginRsaPrivateKey')}
              minRows={3}
              maxRows={8}
              className="font-mono"
              spellCheck={false}
            />
          </Field>
          <Field>
            <FieldLabel>{t('settings.webhookSecret')}</FieldLabel>
            <PasswordInput
              value={secret}
              onChange={(e) => setSecret(e.currentTarget.value)}
              autoComplete="off"
              className="font-mono"
              messages={{ shown: t('login.passwordShown'), hidden: t('login.passwordHidden'), capsLock: t('login.capsLockIsOn') }}
            />
          </Field>
          <Field>
            <FieldLabel>{t('settings.githubEnterpriseServer')}</FieldLabel>
            <Input
              value={server}
              onValueChange={(v) => setServer(String(v))}
              placeholder={t('settings.leaveEmptyForGithubCom')}
              className="font-mono"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          {error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Why why={busy ? undefined : why}>
            <Button working={busy} onClick={() => void save()}>
              {busy ? t('settings.checkingWithGithub') : t('settings.keepThisApp')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- the app

/** The header's actions: the app on GitHub, and installing it on an account (GitHub's page, then back here). */
function AppActions({ app }: { app: GhApp }) {
  const w = useWork();
  return (
    <>
      <a href={app.html_url} {...away} className={buttonVariants({ variant: 'outline' })}>
        <ExternalIcon aria-hidden="true" />
        {t('settings.openOnGithub')}
      </a>
      <Button working={w.working} seal={w.seal} onClick={() => void w.run(() => goTo('StartGithubAppInstall', {}))}>
        <PlusIcon aria-hidden="true" />
        {w.working ? t('settings.openingGithub') : t('settings.installOnAnAccount')}
      </Button>
    </>
  );
}

/** The work: where it is installed, the repositories it covers, what a push runs, and what GitHub sent lately. */
function AppWork({ onChanged }: { onChanged: () => void }) {
  const installs = useRead(() => read('ListGithubAppInstallations'), [], { fallback: [] });
  const repos = useRead(() => read('ListGithubAppRepos'), [], { fallback: [] });
  const deliveries = useRead(() => read('ListGithubAppDeliveries', { limit: 30 }), [], { fallback: [] });
  const targets = useRead(() => read('ListGithubAppPushTargets'), [], { fallback: [] });
  const { refetch: again } = deliveries;
  // deliveries arrive from GitHub at any time: look again every few seconds while the page is in view
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') again();
    }, DELIVERIES_EVERY_MS);
    return () => clearInterval(timer);
  }, [again]);
  const readAgain = () => {
    installs.refetch();
    repos.refetch();
    onChanged();
  };
  // an installation changed on GitHub: the installations, their repositories and the header's count are read again
  const seen = useRef('');
  const list = deliveries.value;
  useEffect(() => {
    if (!list) return;
    const first = list[0]?.id ?? '';
    if (seen.current && first !== seen.current) {
      const fresh = list.slice(
        0,
        Math.max(
          0,
          list.findIndex((d) => d.id === seen.current),
        ),
      );
      if (fresh.some((d) => d.event.startsWith('installation'))) readAgain();
    }
    seen.current = first;
  }, [list]);
  return (
    <>
      <Installations installs={installs} repos={repos.value ?? []} onRefreshed={readAgain} />
      <Repositories repos={repos.value ?? []} />
      <PushTargets targets={targets} />
      <Deliveries deliveries={deliveries} />
    </>
  );
}

function Installations({ installs, repos, onRefreshed }: { installs: Read<Installation[]>; repos: AppRepo[]; onRefreshed: () => void }) {
  const w = useWork();
  const refresh = () =>
    void w.run(async () => {
      const r = await act(() => write('RefreshGithubAppInstallations', {}));
      if (!r) throw new Error('RefreshGithubAppInstallations');
      onRefreshed();
    });
  const rows = installs.value ?? [];
  // what each installation covers: all its repositories (with how many Core read), or the ones chosen
  const covers = (i: Installation) => {
    if (i.selection === 'all') {
      const n = repos.filter((r) => r.installation === i.account).length;
      return t('settings.allRepositoriesV', { v: n ? ` (${n})` : '' });
    }
    const more = i.repos.length > 3 ? ` ${t('settings.andNMore', { n: i.repos.length - 3 })}` : '';
    return `${t('count.repository', { n: i.repo_count ?? i.repos.length })}: ${i.repos.slice(0, 3).join(', ')}${more}`;
  };
  return (
    <ItemTable
      label={t('settings.installations')}
      title={t('settings.installations')}
      facts={installs.value && !installs.fault ? t('count.installation', { n: rows.length }) : undefined}
      actions={
        <Button variant="ghost" size="xs" working={w.working} seal={w.seal} onClick={refresh}>
          <RefreshIcon aria-hidden="true" />
          {w.status === 'working'
            ? t('settings.askingGithub')
            : w.status === 'done'
              ? t('parts.upToDate')
              : w.status === 'failed'
                ? t('parts.tryAgain')
                : t('settings.refresh')}
        </Button>
      }
      columns={[{ label: t('settings.colAccount') }, { label: t('settings.repositories'), wide: true }, { label: '' }]}
      rows={rows}
      keyOf={(i) => String(i.id)}
      of={installs}
      empty={
        installs.loading && !installs.value ? (
          t('settings.readingInstallations')
        ) : (
          <EmptyLines title={t('settings.notInstalledAnywhereYet')} line={t('settings.installItOnYourAccount')} />
        )
      }
      cells={(i) => [
        <NameCell
          lead={
            <Avatar size="default">
              {/* GitHub's own avatars only: an address Core was handed is never fetched otherwise */}
              {i.avatar_url?.startsWith('https://') ? <AvatarImage src={i.avatar_url} alt="" /> : null}
              <AvatarFallback tone={toneFor(i.account)}>{initialsOf(i.account)}</AvatarFallback>
            </Avatar>
          }
          name={i.account}
          beside={i.suspended ? <Chip tone="warn">{t('settings.suspended')}</Chip> : null}
          sub={
            // on a phone the repositories' column goes: what it covers comes under its name, whole
            <span className="whitespace-normal">
              {i.account_type === 'Organization' ? t('settings.organisation') : t('parts.account')}
              <span className="sm:hidden"> · {covers(i)}</span>
            </span>
          }
        />,
        covers(i),
        <a
          href={i.manage_url}
          {...away}
          title={t('settings.configureOnGithub')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
        >
          <ExternalIcon aria-hidden="true" />
          {/* on a phone the icon alone, named for a screen reader */}
          <span className="max-sm:sr-only">{t('settings.configureOnGithub')}</span>
        </a>,
      ]}
    />
  );
}

/** The repositories the installations cover: a press starts Deploy an app on one. */
function Repositories({ repos }: { repos: AppRepo[] }) {
  if (!repos.length) return null;
  const more = repos.length - REPO_CHIPS;
  return (
    <Section title={t('settings.repositories')} description={t('settings.reposPressDeploys', { n: repos.length })}>
      <LinkChips
        label={t('settings.repositories')}
        items={[
          ...repos.slice(0, REPO_CHIPS).map((r) => ({
            key: r.repo,
            href: `/apps/new?from=git&repo=${encodeURIComponent(r.repo)}&provider=${encodeURIComponent(r.provider)}`,
            icon: r.private ? LockIcon : BranchIcon,
            name: r.repo,
          })),
          ...(more > 0 ? [{ key: '', href: '/apps/new?from=git', name: t('settings.nMoreInDeployA', { n: more }) }] : []),
        ]}
      />
    </Section>
  );
}

const runsChip = (it: PushTarget) =>
  it.runs ? <Chip>{t('settings.runsOnPush')}</Chip> : <Chip tone="quiet">{t('settings.itsOwnWebhookOnly')}</Chip>;

function PushTargets({ targets }: { targets: Read<PushTarget[]> }) {
  const rows = targets.value ?? [];
  const some = rows.some((it) => !it.runs);
  return (
    <div className="grid gap-2">
      <ItemTable<PushTarget>
        label={t('settings.whatAPushRuns')}
        title={t('settings.whatAPushRuns')}
        facts={t('settings.runningcountOfTOnIts', {
          runningCount: rows.filter((it) => it.runs).length,
          t: t('count.resource', { n: rows.length }),
        })}
        columns={[{ label: t('parts.name') }, { label: t('settings.colState'), wide: true }]}
        rows={rows}
        keyOf={(it) => `${it.type}:${it.id}`}
        of={targets}
        empty={
          targets.loading && !targets.value ? (
            t('settings.reading')
          ) : (
            <EmptyLines title={t('settings.nothingDeploysFromTheseRepositories')} line={t('settings.deployAnAppFromOne')} />
          )
        }
        cells={(it) => [
          <NameCell
            lead={<Tile icon={TYPE_ICON[it.type as ResourceType] ?? BranchIcon} />}
            name={
              <A href={hrefOf(it.type, it.id)} className="rounded-sm hover:underline focus-visible:focus-ring">
                {it.name}
              </A>
            }
            // on a phone the state's column goes: its chip comes beside the name
            beside={<span className="sm:hidden">{runsChip(it)}</span>}
            sub={
              // what it does is the point of the row: it wraps rather than being cut off
              <span className="whitespace-normal">
                {it.repo} · {targetWords(it)}
              </span>
            }
          />,
          runsChip(it),
        ]}
      />
      {some ? (
        <p className="flex items-start gap-2 px-1 text-meta text-muted-foreground">
          <InfoIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {t('settings.aPushRunsOnlyWhat')}
        </p>
      ) : null}
    </div>
  );
}

const deliveryIcon = (event: string): Icon => (event.startsWith('installation') ? PlugIcon : event === 'release' ? TagIcon : UploadIcon);

function Deliveries({ deliveries }: { deliveries: Read<Delivery[]> }) {
  return (
    <ItemTable
      label={t('settings.deliveries')}
      title={t('settings.recentDeliveries')}
      facts={t('settings.whatGithubSentAndWhat')}
      columns={[{ label: t('parts.what') }, { label: t('settings.events'), wide: true }, { label: t('parts.when'), num: true }]}
      rows={deliveries.value ?? []}
      keyOf={(d) => d.id}
      of={deliveries}
      empty={
        deliveries.loading && !deliveries.value ? (
          t('settings.readingDeliveries')
        ) : (
          <EmptyLines title={t('settings.nothingYet')} line={t('settings.githubSendsOneForEach')} />
        )
      }
      cells={(d) => {
        const runs = d.triggered.filter((it) => it.run_id);
        const event = `${d.event}${d.action ? `.${d.action}` : ''}`;
        return [
          <NameCell
            lead={<Tile icon={deliveryIcon(d.event)} tone={d.ok ? undefined : 'fail'} />}
            name={d.repo || <span className="whitespace-normal">{outcomeWords(d.outcome)}</span>}
            beside={d.repo && d.ref ? <span className="text-meta text-muted-foreground">{d.ref}</span> : null}
            sub={
              d.repo ? (
                <span className={cn('whitespace-normal', !d.ok && 'text-destructive-text')}>
                  {runs.length
                    ? runs.map((it, n) => (
                        <span key={it.run_id}>
                          {n ? ' · ' : ''}
                          <A href={`/activity/${it.run_id}`} morph={false} className="text-mark hover:underline focus-visible:focus-ring">
                            {t(it.queued ? 'settings.opwordsOnNameQueued' : 'settings.opwordsOnName', {
                              opWords: opWords(it.operation ?? ''),
                              name: it.name,
                            })}
                          </A>
                        </span>
                      ))
                    : notRunWords(d)}
                </span>
              ) : undefined
            }
          />,
          <code className="font-mono text-meta" title={event}>
            {event}
          </code>,
          <span title={dateTime(d.ts)}>{ago(d.ts)}</span>,
        ];
      }}
    />
  );
}

/** An empty list's two lines: what is not there yet, and what fills it. */
function EmptyLines({ title, line }: { title: string; line: string }) {
  return (
    <span className="grid gap-0.5">
      <span className="font-medium text-foreground">{title}</span>
      <span>{line}</span>
    </span>
  );
}

/** What it is: the app and its webhook, what it asks for, and removing it from Vigil. */
function AppSide({ status, app, onChanged }: { status: Status; app: GhApp; onChanged: () => void }) {
  const { ask, Asking } = useAsk();
  const remove = async () => {
    const ok = await ask({
      title: t('settings.removeName', { name: app.name }),
      body: t('settings.deploysFromItsRepositoriesStop'),
      confirm: t('settings.removeTheApp'),
      cancel: t('settings.keepTheApp'),
      danger: true,
    });
    if (!ok) return;
    if (await act(() => write('RemoveGithubApp', {}), t('settings.removedName', { name: app.name }))) onChanged();
  };
  return (
    <>
      <Section
        title={t('settings.theApp')}
        description={app.source === 'manual' ? t('settings.enteredByHand') : t('settings.madeOnGithubFromVigil')}
      >
        <div className="grid gap-4">
          <Facts
            rows={[
              [
                t('settings.app'),
                <a href={app.html_url} {...away} className="text-mark underline-offset-2 hover:underline">
                  {app.name}
                </a>,
              ],
              [t('settings.owner'), t('settings.ownerWithType', { owner: app.owner, owner_type: app.owner_type })],
              [t('settings.appId'), <span className="tabular-nums">{app.id}</span>],
              [
                t('settings.privateKey'),
                app.key_ok === true ? (
                  t('settings.acceptedByGithub')
                ) : app.key_ok === false ? (
                  <span className="text-destructive-text">{t('settings.githubRefusedItEnterThe')}</span>
                ) : (
                  <span className="text-muted-foreground">{t('settings.githubDidNotAnswerJust')}</span>
                ),
              ],
              [
                t('settings.made'),
                t('settings.agoByCreatedByV', {
                  ago: ago(app.created_at),
                  created_by: app.created_by,
                  v: app.source === 'manual' ? t('settings.enteredByHand2') : '',
                }),
              ],
            ]}
          />
          <HookAddresses rows={[{ what: t('app.webhook'), url: status.webhook_url }]} />
        </div>
      </Section>
      <Asks status={status} />
      <Section title={t('settings.remove')}>
        <div className="grid gap-3">
          <span className="flex items-start gap-3">
            <Tile icon={TrashIcon} />
            <span className="grid min-w-0 gap-0.5">
              <span className="text-ui font-medium text-foreground">{t('settings.removeTheAppFromVigil')}</span>
              <span className="text-meta text-muted-foreground">{t('settings.vigilForgetsItsKeyAnd')}</span>
            </span>
          </span>
          <Button variant="outline" size="sm" className="justify-self-end" onClick={() => void remove()}>
            {t('settings.removeTheApp')}
          </Button>
        </div>
      </Section>
      <Asking />
    </>
  );
}

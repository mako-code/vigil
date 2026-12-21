/**
 * Settings › Core: Core's version and the newest Vigil's release channel has, Check now, and Upgrade Core when Core runs
 * in a container from the vigil-core image, or how to upgrade it by hand when it runs from a checkout; an update check
 * that fails is one sentence with the registry's words folded under it. Then the agents (each one's version, which are
 * behind, Upgrade agents); for admins, the channel's choices (pre-releases, unsigned images: allowing them asks first,
 * and the header says so while they are); the default language; for admins, the upkeep Core does on request (rotate
 * keys, clear the repo cache, each asked first). Beside them what Core is (its identity and addresses) and the latest
 * upgrades and checks.
 */
import { type ReactNode, useContext } from 'react';
import { SignInContext } from '../../lib/sign-in-info';
import { isNewer, type UpgradeChannel } from '@vigil/shared';
import { LOCALE_NAMES, type Locale } from '@vigil/shared/i18n/locales';
import { Button } from '@/etro/ui/button';
import { BuiltWithEtro } from '@/etro/ui/built-with-etro';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { RefreshIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write } from '../../lib/api';
import { useRead, type Read } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { store, useList, type ListItem } from '../../lib/store';
import { ago, uptime } from '../../lib/format';
import { howWords } from '../../lib/upgrade-words';
import { TYPE_ICON } from '../../lib/icons';
import { A } from '../../lib/router';
import { Facts, Section } from '../../components/page';
import { BoolRow, FormRow, FormSection } from '../../components/ConfigForm';
import { ExecButton, waitForRun } from '../../components/run';
import { useAsk } from '../../components/AskFirst';
import { FaultNotice } from '../../components/FaultNotice';
import { Mono } from '../../components/app-parts';
import { StateMark } from '../../components/StateMark';
import { AGENT_STEPS, ComposeNote, CORE_STEPS, RELEASE_NOTES, UPGRADE_GUIDE, UPGRADING, UpgradeButton } from '../../components/Upgrade';
import { act, Chip, CodeBlock, DetailNotice, ItemTable, LatestChanges, NameCell, SettingsPage, Tile, useAdmin } from './kit';
import { fmt, LOCALES, t } from '../../i18n';

// ---------------------------------------------------------------- what Core answers
type UpgradeStatus = ReadResult<'GetUpgradeStatus'>;

const coreInfo = () => read('GetCoreInfo');
type CoreInfo = Awaited<ReturnType<typeof coreInfo>>;

/** the runs the latest changes here list */
const CHANGES = {
  ops: [
    'UpgradeCore',
    'UpgradeAgent',
    'UpgradeAgents',
    'CheckForUpgrades',
    'UpdateUpgradeSettings',
    'RotateAllServerKeys',
    'RotateCoreKeys',
    'ClearGitCache',
  ],
};

/** a link that opens Vigil's documentation beside the app */
const doc = { target: '_blank', rel: 'noopener' } as const;
const linkClass = 'text-mark underline-offset-2 hover:underline focus-visible:focus-ring rounded-sm';
/** an address or a key in a narrow column: set from its start, broken anywhere rather than overflowing */
const wrap = 'text-left break-normal [overflow-wrap:anywhere]';

/** an upgrade from one version to the other crosses a major version (or a minor one before 1.0) */
const crossing = (from?: string, to?: string) => {
  if (!from || !to) return false;
  const [a, b] = [from.split('.'), to.split('.')];
  return a[0] !== b[0] || (a[0] === '0' && a[1] !== b[1]);
};

export function CorePage() {
  const admin = useAdmin();
  const status = useRead(() => read('GetUpgradeStatus'), []);
  const info = useRead(coreInfo, []);
  const st = status.value;
  const ch = st?.channel;
  const c = st?.core;
  const checked = ch?.checked_at ? t('settings.checkedAgo', { ago: ago(ch.checked_at) }) : t('settings.notCheckedYet');
  const compose = c?.compose?.after ?? c?.compose?.before;

  return (
    <SettingsPage
      title={t('settings.core')}
      chips={
        c ? (
          <>
            <Chip>{t('settings.versionVersion', { version: c.version })}</Chip>
            {c.newer ? <Chip tone="warn">{t('settings.newerOut', { newer: c.newer })}</Chip> : null}
            {ch?.allow_unsigned ? <Chip tone="warn">{t('settings.unsignedAllowedTitle')}</Chip> : null}
          </>
        ) : undefined
      }
      description={
        info.value
          ? t('settings.upUptimeV', { uptime: uptime(info.value.uptime_s), v: info.value.timezone ? ` · ${info.value.timezone}` : '' })
          : t('settings.itsVersionAndUpgradesIts')
      }
      actions={
        admin ? (
          <>
            <ExecButton
              name="CheckForUpgrades"
              params={{}}
              label={t('settings.checkNow')}
              icon={<RefreshIcon aria-hidden="true" />}
              size="default"
              onStarted={(u) =>
                void waitForRun(u.id)
                  .finally(() => status.refetch())
                  .catch(() => {})
              }
            />
            {c?.newer && c.how?.kind === 'container' ? (
              <UpgradeButton
                name="UpgradeCore"
                params={{}}
                what="Core" // i18n-ignore: Core's own name
                from={c.version}
                to={c.newer}
                crossesMajor={c.crosses_major}
                steps={CORE_STEPS()}
                compose={c.compose?.before}
                label={t('settings.upgradeCore')}
                variant="default"
                size="default"
              />
            ) : null}
          </>
        ) : undefined
      }
      notices={
        ch?.error || compose ? (
          <>
            {/* the update check failing: one sentence, what to do, and the registry's own words folded under it */}
            {ch?.error ? (
              <DetailNotice
                title={t('settings.channelFails', { why: ch.error_code ?? 'other', checked })}
                detail={
                  <>
                    {t('settings.channelUnread', { why: ch.error_code ?? 'other' })} <span lang="en">{ch.error}</span>
                  </>
                }
              />
            ) : null}
            {/* Core run by docker compose: after an upgrade from the app its file still names the old image; before one,
                what to change */}
            {compose ? <ComposeNote text={compose.text} line={compose.line} /> : null}
          </>
        ) : undefined
      }
      side={
        <>
          <Identity info={info} />
          {admin && info.value?.tailscale ? <Tailscale info={info} status={info.value.tailscale} /> : null}
          <LatestChanges title={t('settings.upgradesAndChecks')} match={CHANGES} n={6} empty={t('settings.noneYet')} />
        </>
      }
    >
      <Versions status={status} checked={checked} />
      {/* Core from a checkout (or another image): only the way by hand, nothing it cannot do */}
      {c && c.how?.kind !== 'container' ? <ByHand core={c} /> : null}
      <Agents channel={ch} />
      {admin && st ? <UpgradeSettings status={st} onChanged={status.refetch} mutate={status.mutate} /> : null}
      <DefaultLanguage admin={admin} />
      {admin ? <Upkeep onDone={info.refetch} /> : null}
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- versions

function Versions({ status, checked }: { status: Read<UpgradeStatus>; checked: string }) {
  const st = status.value;
  const ch = st?.channel;
  const c = st?.core;
  const value = (v: ReactNode) => <span className="py-1.5 text-ui text-foreground tabular-nums">{v}</span>;
  return (
    <FormSection
      title={t('settings.versions')}
      description={
        <>
          <a href={RELEASE_NOTES} {...doc} className={linkClass}>
            {t('settings.releaseNotes')}
          </a>
          {' · '}
          <a href={UPGRADE_GUIDE} {...doc} className={linkClass}>
            {t('settings.upgradeGuide')}
          </a>
          {' · '}
          <a href={UPGRADING} {...doc} className={linkClass}>
            {t('settings.upgradingVigil')}
          </a>
        </>
      }
    >
      {!st ? (
        <div className="px-5 py-3">
          {status.fault ? (
            <FaultNotice of={status} />
          ) : (
            <p role="status" className="text-ui text-muted-foreground">
              {t('settings.reading')}
            </p>
          )}
        </div>
      ) : (
        <>
          <FormRow
            label={t('settings.thisCore')}
            description={
              c!.how?.kind === 'container'
                ? t('settings.runsInContainer', { container: c!.how.container ?? '' })
                : t('settings.runsNotInContainer')
            }
          >
            {value(c!.version)}
          </FormRow>
          <FormRow label={t('settings.newestCore')}>{value(ch!.core?.latest ?? t('settings.noneFoundYet'))}</FormRow>
          <FormRow label={t('settings.newestAgent')}>{value(ch!.agent?.latest ?? t('settings.noneFoundYet'))}</FormRow>
          <FormRow label={t('settings.releaseChannel')}>
            <Mono copy={ch!.core_image} className={wrap}>
              {ch!.core_image}
            </Mono>
          </FormRow>
          <FormRow label={t('settings.lastCheck')}>
            <span className={ch!.error ? 'py-1.5 text-ui text-warning-text' : 'py-1.5 text-ui text-foreground'}>
              {ch!.error ? checked : ch!.auto_check ? t('settings.andOnceADay', { checked }) : t('settings.byHandOnly', { checked })}
            </span>
          </FormRow>
        </>
      )}
      {/* the licences: Vigil's own, and Etro's credit beside it (its licence asks for it, in the app's normal interface) */}
      <FormRow label={t('settings.licence')}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-ui text-foreground">
          {t('settings.vigilIsMitLicensed')}
          <BuiltWithEtro variant="plain" size="sm" />
        </span>
      </FormRow>
    </FormSection>
  );
}

/** Core from a checkout or another image: the commands that upgrade it by hand, and why Vigil cannot. */
function ByHand({ core: c }: { core: UpgradeStatus['core'] }) {
  return (
    <Section
      title={t('settings.upgradeCoreByHand')}
      description={
        <>
          {c.how?.reason ? t('settings.reasonSoVigilCannotReplace', { reason: howWords(c.how) }) : t('settings.vigilCannotReplaceItFrom')}{' '}
          {t('settings.backUpFirstSettingsBackups')}
        </>
      }
    >
      <div className="grid gap-3">
        <CodeBlock>{(c.by_hand_commands ?? []).join('\n')}</CodeBlock>
        <p className="text-ui text-muted-foreground">{t('settings.thenRestartCoreTheUpgrade')}</p>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- the agents

/** Every agent but the one inside Core: its version, and the newest when it is behind; Upgrade agents for those that are. */
function Agents({ channel: ch }: { channel?: UpgradeChannel }) {
  const servers = useList('Server');
  const agents = servers.filter((s) => !s.template && !s.info.local);
  // behind the channel as this page last read it (a server's own version_newer is as old as its last change)
  const latest = ch?.agent?.latest;
  const newer = (s: ListItem) => (latest && s.info.version && isNewer(latest, s.info.version) ? latest : undefined);
  const behind = agents.filter((s) => newer(s) && s.state === 'Ok');
  return (
    <ItemTable
      label={t('settings.agents')}
      title={t('settings.agents')}
      facts={
        agents.length
          ? behind.length
            ? t('settings.behindcountOfAgentscountBehind', { behindCount: behind.length, agentsCount: agents.length })
            : t('settings.tNoneBehind', { t: t('count.agent', { n: agents.length }) })
          : t('settings.noneButTheOneInside')
      }
      actions={
        behind.length && latest ? (
          <UpgradeButton
            name="UpgradeAgents"
            params={{ servers: behind.map((s) => s.id), pause_s: 10 }}
            what={t('count.agent', { n: behind.length })}
            to={latest}
            crossesMajor={behind.some((s) => crossing(s.info.version, latest))}
            steps={[...AGENT_STEPS(), t('settings.upgradeOneAtATime')]}
            label={t('settings.upgradeAgents')}
          />
        ) : undefined
      }
      columns={[{ label: t('settings.colServer') }, { label: t('settings.colAgentVersion') }]}
      rows={agents}
      keyOf={(s) => s.id}
      cells={(s) => [
        <NameCell
          lead={<Tile icon={TYPE_ICON.Server} tone={s.state === 'NotOk' ? 'fail' : undefined} />}
          name={
            <A href={`/servers/${s.id}`} data-morph-key={s.id} className="rounded-sm hover:underline focus-visible:focus-ring">
              {s.name}
            </A>
          }
          // the state beside the name, not inside its link: the name is cut with an ellipsis on a phone, the state
          // takes a line of its own when the two do not fit
          beside={<StateMark state={s.state} type="Server" />}
        />,
        <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
          {s.info.version ? (
            <span className="text-foreground">{s.info.version}</span>
          ) : s.state === 'Ok' ? null : (
            t('settings.notConnected')
          )}
          {newer(s) ? <Chip tone="warn">{t('settings.newerOut', { newer: newer(s)! })}</Chip> : null}
        </span>,
      ]}
    />
  );
}

// ---------------------------------------------------------------- the channel's choices (admins)

/**
 * Pre-releases and unsigned images: each switch applies at once and says so. Allowing unsigned images weakens what Core
 * trusts, so it asks first (Core writes the change to the audit log).
 */
function UpgradeSettings({
  status,
  onChanged,
  mutate,
}: {
  status: UpgradeStatus;
  onChanged: () => void;
  mutate: Read<UpgradeStatus>['mutate'];
}) {
  const { ask, Asking } = useAsk();
  const ch = status.channel;
  const setting = async (k: 'prereleases' | 'allow_unsigned', v: boolean, said: string) => {
    const shown = (x: boolean) => mutate((s) => s && { ...s, channel: { ...s.channel, [k]: x } });
    shown(v);
    if ((await act(() => write('UpdateUpgradeSettings', { [k]: v }), said)) === undefined) shown(!v);
    else onChanged();
  };
  const set = (k: string, v: boolean) => {
    if (k === 'prereleases')
      return void setting('prereleases', v, v ? t('settings.preReleasesAreOffered') : t('settings.preReleasesAreNotOffered'));
    if (!v) return void setting('allow_unsigned', false, t('settings.unsignedImagesAreRefused'));
    void ask({
      title: t('settings.unsignedAskTitle'),
      body: t('settings.unsignedAskBody'),
      confirm: t('settings.allowUnsignedImages'),
      cancel: t('settings.keepRefusingThem'),
      danger: true,
    }).then((ok) => {
      if (ok) void setting('allow_unsigned', true, t('settings.unsignedImagesAreAllowed'));
    });
  };
  const d = { draft: { prereleases: ch.prereleases, allow_unsigned: ch.allow_unsigned }, set };
  return (
    <FormSection title={t('settings.upgrades')} aside={t('settings.adminsOnly')} description={t('settings.appliesAtOnce')}>
      <BoolRow d={d} k="prereleases" label={t('settings.offerPreReleases')} line={t('settings.versionsLike100')} />
      <BoolRow
        d={d}
        k="allow_unsigned"
        label={t('settings.allowUnsignedImages')}
        line={t('settings.offAnImageWithoutA', {
          v:
            status.key && 'hint' in status.key && status.key.hint
              ? t('settings.theReleaseKeySlice', { slice: status.key.hint.slice(0, 12) })
              : t('settings.theReleaseKey'),
        })}
      />
      <Asking />
    </FormSection>
  );
}

// ---------------------------------------------------------------- the default language

/**
 * Core's default language: what notification channels with no language of their own write in, and what the UI speaks
 * to a browser whose languages Vigil does not speak (SetDefaultLanguage, admins; others see it).
 */
function DefaultLanguage({ admin }: { admin: boolean }) {
  const lang = useRead(() => read('GetLanguageSettings').then((r) => r.default_language), []);
  const choose = async (l: Locale) => {
    const was = lang.value;
    lang.mutate(l);
    if ((await act(() => write('SetDefaultLanguage', { language: l }), t('settings.defaultLanguageSaved'))) === undefined) lang.mutate(was);
  };
  return (
    <FormSection title={t('settings.defaultLanguage')}>
      <FormRow
        label={t('settings.defaultLanguage')}
        description={admin ? t('settings.defaultLanguageLine') : t('settings.defaultLanguageAdmins')}
      >
        {lang.fault && !lang.value ? (
          <FaultNotice of={lang} inline />
        ) : !lang.value ? (
          <span role="status" className="py-1.5 text-ui text-muted-foreground">
            {t('settings.reading')}
          </span>
        ) : admin ? (
          <SegmentedControl<Locale> aria-label={t('settings.defaultLanguage')} value={lang.value} onValueChange={(l) => void choose(l)}>
            {LOCALES.map((l) => (
              <SegmentedControlItem key={l} value={l}>
                {LOCALE_NAMES[l]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : (
          <span className="py-1.5 text-ui text-foreground">{LOCALE_NAMES[lang.value]}</span>
        )}
      </FormRow>
    </FormSection>
  );
}

// ---------------------------------------------------------------- what Core is

function Identity({ info }: { info: Read<CoreInfo> }) {
  const i = info.value;
  const minimum = useContext(SignInContext)?.password_min_length;
  return (
    <Section title={t('settings.identityAndAddresses')} description={t('settings.agentsThatShouldOnlyAnswer')}>
      {!i ? (
        info.fault ? (
          <FaultNotice of={info} />
        ) : (
          <p role="status" className="text-ui text-muted-foreground">
            {t('settings.reading')}
          </p>
        )
      ) : (
        <Facts
          className="grid-cols-1 gap-y-1 sm:grid-cols-[minmax(7rem,9.5rem)_minmax(0,1fr)] sm:gap-y-2 [&_dt:not(:first-child)]:max-sm:pt-2"
          rows={[
            [
              t('settings.publicAddress'),
              <Mono copy={i.public_url} className={wrap}>
                {i.public_url}
              </Mono>,
            ],
            [
              t('settings.webhookBase'),
              <Mono copy={i.webhook_base_url} className={wrap}>
                {i.webhook_base_url}
              </Mono>,
            ],
            [
              t('settings.keyFingerprint'),
              <Mono copy={i.public_key} className={wrap}>
                {i.fingerprint}
              </Mono>,
            ],
            [t('settings.checksServersEvery'), fmt().span(i.monitoring_interval_s)],
            [t('settings.pollsResourcesEvery'), fmt().span(i.resource_poll_interval_s)],
            [t('settings.everyoneReadsEverything'), i.everyone_views ? t('settings.yesTransparentMode') : t('settings.no')],
            [t('settings.writesFromTheUi'), i.read_only_ui ? t('settings.off') : t('settings.on')],
            [t('settings.signUpWithAPassword'), i.local_registration ? t('settings.open') : t('settings.closed')],
            [
              t('settings.shortestPassword'),
              t('settings.passwordMinLengthCharacters', { password_min_length: minimum ?? i.password_min_length }),
            ],
            [t('settings.secretsFromCore'), i.secrets?.length ? t('count.secret', { n: i.secrets.length }) : t('settings.none')],
          ]}
        />
      )}
    </Section>
  );
}

function Tailscale({ info, status }: { info: Read<CoreInfo>; status: NonNullable<CoreInfo['tailscale']> }) {
  const { state, url } = status;
  const line = {
    off: t('settings.tailOff'),
    starting: t('settings.tailStarting'),
    ready: t('settings.tailRunning'),
    missing: t('settings.tailMissing'),
    failed: t('settings.tailFailed'),
    sidecar: t('settings.tailSidecar'),
  }[state];
  return (
    <Section
      id="tailscale"
      title={t('settings.tailTitle')}
      actions={
        state === 'starting' || state === 'ready' ? (
          <Button size="sm" variant="ghost" disabled={info.loading} onClick={info.refetch}>
            <RefreshIcon aria-hidden="true" />
            {t('settings.refresh')}
          </Button>
        ) : null
      }
    >
      <div className="grid gap-2 text-ui">
        <p role="status" className={state === 'failed' || state === 'missing' ? 'text-destructive-text' : 'text-muted-foreground'}>
          {line}
        </p>
        {url ? (
          <Mono copy={url} className={wrap}>
            {url}
          </Mono>
        ) : null}
        {url && info.value?.public_url.replace(/\/+$/, '') !== url ? (
          <p className="text-muted-foreground">{t('settings.tailMismatch')}</p>
        ) : null}
        <a href="/docs/start/installation#tailscale" {...doc} className={linkClass}>
          {t('settings.tailGuide')}
        </a>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- upkeep (admins)

/** What Core does on request, each asked first: what it does, the button, the last time it ran. */
const UPKEEP = [
  {
    name: 'RotateAllServerKeys',
    title: () => t('settings.rotateEveryServerKey'),
    line: () => t('settings.eachConnectedServerMakesA'),
    label: () => t('settings.rotateServerKeys'),
    ask: () => ({
      title: t('settings.rotateEveryServerKey2'),
      body: t('settings.connectedServersSwitchToNew'),
      confirm: t('settings.rotateServerKeys'),
      cancel: t('settings.keepTheKeys'),
    }),
  },
  {
    name: 'RotateCoreKeys',
    title: () => t('settings.rotateCoreSKey'),
    line: () => t('settings.coreMakesANewKey'),
    label: () => t('settings.rotateCoreSKey'),
    danger: true,
    ask: () => ({
      title: t('settings.rotateCoreSKey2'),
      body: t('settings.agentsThatAreOfflineNow'),
      confirm: t('settings.rotateCoreSKey'),
      cancel: t('settings.keepTheKey'),
      danger: true,
    }),
  },
  {
    name: 'ClearGitCache',
    title: () => t('settings.clearTheRepoCache'),
    line: () => t('settings.removesTheClonesEachConnected'),
    label: () => t('settings.clearTheCache'),
    ask: () => ({
      title: t('settings.clearTheRepoCache2'),
      body: t('settings.everyConnectedServerRemovesIts'),
      confirm: t('settings.clearTheCache'),
      cancel: t('settings.keepTheCache'),
    }),
  },
] as const;

function Upkeep({ onDone }: { onDone: () => void }) {
  const { ask, Asking } = useAsk();
  const updates = useValue(store.updates);
  const last = (op: string) => updates.find((u) => u.operation === op && u.status === 'Complete');
  return (
    <FormSection title={t('settings.upkeep')} aside={t('settings.adminsOnly')}>
      {UPKEEP.map((x) => {
        const u = last(x.name);
        return (
          <FormRow
            key={x.name}
            label={x.title()}
            description={
              <>
                {x.line()}{' '}
                {u ? (
                  <A href={`/activity/${u.id}`} morph={false} className={linkClass}>
                    {t('settings.lastTryBy', { ok: u.success ? 'yes' : 'no', ago: ago(u.start_ts), who: u.operator_name ?? u.operator })}
                  </A>
                ) : null}
              </>
            }
          >
            <ExecButton
              name={x.name}
              params={{}}
              label={x.label()}
              variant={'danger' in x ? 'destructive' : 'outline'}
              confirm={() => ask(x.ask())}
              onStarted={(r) => void waitForRun(r.id).then(onDone, onDone)}
            />
          </FormRow>
        );
      })}
      <Asking />
    </FormSection>
  );
}

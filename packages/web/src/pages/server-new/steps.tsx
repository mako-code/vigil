/**
 * Connect a server's steps (ServerNew.tsx), as the flows' kit takes them: its name first (every command carries it),
 * how it connects (a default that works), the agent's command for the host, and for inbound the address Core dials.
 */
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Button } from '@/etro/ui/button';
import { CommandSnippet } from '@/etro/ui/command-snippet';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import {
  AlertCircleIcon,
  AlertIcon,
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  GlobeIcon,
  ContainerIcon,
  RefreshIcon,
  TerminalIcon,
} from '@/etro/ui/icons';
import { A } from '../../lib/router';
import { Choice, Choices, type FlowStep } from '../../components/NewFlow';
import { FaultNotice } from '../../components/FaultNotice';
import { Notice } from '../../components/Notice';
import { Mono } from '../../components/app-parts';
import { Msg, t } from '../../i18n';
import type { Connect, Mode, RunAs } from './draft';

/** the way it connects, in a few words: the choice's name, the folded step's line */
const modeWord = (m: Mode) =>
  m === 'tailscale' ? t('server.viaTailscale') : m === 'outbound' ? t('server.theAgentDialsVigil') : t('server.vigilDialsTheAgent');
export const MODE_ICON = { outbound: ArrowUpRightIcon, inbound: ArrowDownLeftIcon, tailscale: GlobeIcon } as const;

function NameBody({ c }: { c: Connect }) {
  const { existing, problem, reuse, retry } = c.nameCheck;
  return (
    <Field className="max-w-md" invalid={!!problem}>
      <FieldLabel>{t('server.serverName')}</FieldLabel>
      <Input
        readOnly={!!c.flow.made}
        value={c.name}
        onValueChange={(v) => c.setName(String(v))}
        placeholder="web-1"
        spellCheck={false}
        autoComplete="off"
      />
      <FieldDescription>
        {c.slug && c.slug !== c.name.trim() ? t('server.connectsAsSlug', { slug: c.slug }) : t('server.lettersDigitsAndDashes')}
      </FieldDescription>
      {problem ? <FieldError match>{problem}</FieldError> : null}
      {retry ? (
        <Button variant="outline" size="sm" onClick={retry}>
          {t('server.tryAgain')}
        </Button>
      ) : null}
      {c.flow.made ? <FieldDescription>{t('server.alreadySaved')}</FieldDescription> : null}
      {reuse ? (
        <FieldDescription>
          {c.mode === 'inbound' ? t('server.mustDialCore') : t('server.connectExisting', { name: c.slug })}
        </FieldDescription>
      ) : null}
      {existing ? (
        <A className="text-ui underline underline-offset-2" href={`/servers/${existing.id}`} target="_blank" rel="noopener noreferrer">
          {t('server.openName', { name: existing.name })}
        </A>
      ) : null}
    </Field>
  );
}

function HowBody({ c }: { c: Connect }) {
  if (c.flow.made) return <p className="text-ui">{t('server.alreadySaved')}</p>;
  return (
    <Choices label={t('server.connection')} value={c.mode} onChange={(v) => c.setMode(v as Mode)} min={c.admin ? 204 : 242} fit>
      <Choice
        value="outbound"
        icon={MODE_ICON.outbound}
        title={t('server.theAgentDialsVigil')}
        aside={t('server.recommended')}
        line={t('server.worksBehindNatAndFirewalls')}
        why={c.admin ? undefined : t('server.onlyAdminsMayCreateOnboarding')}
      />
      <Choice
        value="inbound"
        why={c.nameCheck.reuse ? t('server.mustDialCore') : undefined}
        icon={MODE_ICON.inbound}
        title={t('server.vigilDialsTheAgent')}
        line={t('server.theAgentListensOnPort')}
      />
      {c.admin ? (
        <Choice
          value="tailscale"
          icon={MODE_ICON.tailscale}
          title={t('server.viaTailscale')}
          line={c.tailnet ? t('server.tailnetRoute', { address: c.tailnet }) : t('server.tailnetPrivate')}
          why={c.tailnet ? undefined : t('server.tailnetSetup')}
        />
      ) : null}
    </Choices>
  );
}

/** The command for the host, copied as it is shown (its lines joined, no prompt mark). */
function Command({ label, lines }: { label: string; lines: string[] }) {
  return <CommandSnippet label={label} commands={{ command: lines }} prompt="" remember={false} />;
}

function RunBody({ c }: { c: Connect }) {
  if (c.arrival.checking) return <p role="status">{t('server.checkingArrival')}</p>;
  if (c.arrival.other)
    return (
      <Notice tone="warn" icon={AlertIcon}>
        {t('server.otherAgent', { name: c.slug })}{' '}
        <A href={`/servers/${c.arrival.other.id}`} className="underline underline-offset-2">
          {t('server.openName', { name: c.slug })}
        </A>
        <div>
          <Button size="sm" variant="outline" onClick={c.arrival.retry}>
            {t('server.checkAgain')}
          </Button>
        </div>
      </Notice>
    );
  // without Core's key the command would trust whichever Core answers: said, never drawn without it
  if (c.core.fault) return <FaultNotice of={c.core} />;
  if (!c.core.value?.public_key || (c.mode === 'tailscale' && !c.tailnet)) return <p role="status">{t('server.waitForCore')}</p>;
  if (c.mode === 'inbound') return <Command label={t('server.onTheHostAsRoot3')} lines={c.commands.inbound} />;
  if (!c.slug) return <p className="text-meta text-muted-foreground">{t('server.nameTheServerFirstThe')}</p>;
  return (
    <div className="grid gap-3">
      {c.arrival.stalled ? (
        <Notice tone="warn" icon={AlertIcon}>
          <p>{t('server.stalled', { name: c.slug, address: c.coreAddress })}</p>
          <Button size="sm" variant="outline" onClick={c.arrival.retry}>
            <RefreshIcon aria-hidden="true" />
            {t('server.checkAgain')}
          </Button>
        </Notice>
      ) : null}
      {c.mode === 'tailscale' ? <p className="text-ui text-pretty text-muted-foreground">{t('server.tailnetHost')}</p> : null}
      <SegmentedControl<RunAs> aria-label={t('server.runsAs')} value={c.runAs} onValueChange={c.setRunAs} className="justify-self-start">
        <SegmentedControlItem value="docker">
          <ContainerIcon aria-hidden="true" />
          {t('server.inDocker')}
        </SegmentedControlItem>
        <SegmentedControlItem value="native">
          <TerminalIcon aria-hidden="true" />
          {t('server.withoutDocker')}
        </SegmentedControlItem>
      </SegmentedControl>
      {c.keyError ? (
        <Notice
          tone="fail"
          icon={AlertCircleIcon}
          action={
            <Button variant="outline" size="sm" onClick={c.retryKey}>
              <RefreshIcon aria-hidden="true" />
              {t('server.tryAgain')}
            </Button>
          }
        >
          {c.keyError}
        </Notice>
      ) : !c.key ? (
        <p role="status">{t('server.makingAKey')}</p>
      ) : (
        <Command
          label={c.runAs === 'native' ? t('server.onTheHost') : t('server.onTheHostAsRoot3')}
          lines={c.runAs === 'native' ? c.commands.native : c.commands.docker}
        />
      )}
      {c.localOnly ? (
        <Notice tone="warn" icon={AlertIcon}>
          <p>
            <Msg
              k="server.coreIsOnlyLocalhost"
              values={{
                address: c.coreAddress,
                code: (inner) => <code className="font-mono">{inner}</code>,
              }}
            />
          </p>
        </Notice>
      ) : null}
      <p className="text-meta text-pretty text-muted-foreground">
        {c.runAs === 'native' ? `${t('server.theHostNeedsDockerAnd')} ` : null}
        {t('server.theKeyWorksFor24')}{' '}
        <Msg
          k="server.itIsInOnboardingKeys"
          values={{
            link: (inner) => (
              <A href="/settings/onboarding" className="underline underline-offset-2 hover:text-foreground">
                {inner}
              </A>
            ),
          }}
        />
      </p>
    </div>
  );
}

function AddressBody({ c }: { c: Connect }) {
  const s = c.stage.at === 'failed' ? c.stage.server : undefined;
  return (
    <div className="grid gap-3">
      {s ? (
        <Notice tone="warn" icon={AlertIcon}>
          <p>
            <Msg
              k="server.savedAsConnects"
              values={{
                name: s.name,
                link: (inner) => (
                  <A href={`/servers/${s.id}`} className="underline underline-offset-2 hover:text-foreground">
                    {inner}
                  </A>
                ),
              }}
            />
          </p>
          {s.info.error ? <Mono>{String(s.info.error)}</Mono> : null}
        </Notice>
      ) : null}
      <Field className="max-w-md">
        <FieldLabel>{t('server.agentAddress')}</FieldLabel>
        <Input
          value={c.address}
          onValueChange={(v) => c.setAddress(String(v))}
          placeholder="ws://10.0.0.5:8461"
          spellCheck={false}
          autoComplete="off"
          className="font-mono"
        />
      </Field>
    </div>
  );
}

/** The steps, in order, for the way chosen. */
export function connectSteps(c: Connect): FlowStep[] {
  const steps: FlowStep[] = [
    {
      id: 'name',
      title: t('server.nameIt'),
      ask: t('server.howTheServerIsCalled'),
      done: c.slug,
      body: <NameBody c={c} />,
      why: c.whys.name,
      whyShown: !!c.nameCheck.problem,
      waiting: c.nameCheck.checking ? t('server.checkingName') : undefined,
    },
    {
      id: 'how',
      title: t('server.howItConnects'),
      ask: t('server.eitherWayTheLinkIs'),
      done: modeWord(c.mode),
      body: <HowBody c={c} />,
      why: c.whys.how,
    },
    {
      id: 'run',
      title: t('server.runTheAgent'),
      ask: c.mode !== 'inbound' ? t('server.onTheHostAsRoot') : t('server.onTheHostAsRoot2'),
      done: c.mode !== 'inbound' && c.runAs === 'native' ? t('server.withoutDocker') : t('server.inDocker'),
      body: <RunBody c={c} />,
      why: c.whys.run,
      waiting: c.waitingRun,
    },
  ];
  if (c.mode === 'inbound')
    steps.push({
      id: 'address',
      title: t('server.itsAddress'),
      ask: t('server.vigilTrustsTheKeyIt'),
      done: <span className="font-mono">{c.address.trim()}</span>,
      body: <AddressBody c={c} />,
      why: c.whys.address,
    });
  return steps;
}

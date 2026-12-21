/**
 * Connect a server (`/servers/new`), on the flows' kit (components/NewFlow.tsx): its name, how it connects, the agent's
 * command for the host, and for inbound its address, as folding steps beside "The new server".
 *
 * Outbound (the agent dials Core, so a host behind NAT needs no open port): Vigil makes an onboarding key for the day
 * as the command first shows, and gives the exact command (in Docker or as the agent's one file), with Core's key
 * pinned so the agent trusts only this Core; the page listens for the agent and, when it arrives, the summary's head
 * grows into the new server's page. Inbound (Core dials the agent at an address): Connect makes the server and follows
 * Core's first dial; the agent's key is pinned on first contact and shown to compare. Nothing answering keeps the
 * server (Core dials it again by itself), says so beside the address, and the button becomes Try again.
 *
 * Someone who may not create servers gets the reason, not a form Core would refuse.
 */
import { EmptyState, EmptyStateDescription, EmptyStateHeader, EmptyStateMedia, EmptyStateTitle } from '@/etro/ui/empty-state';
import { Spinner } from '@/etro/ui/spinner';
import { ContainerIcon, GlobeIcon, KeyIcon, KeyRoundIcon, LinkIcon, ServerIcon, TerminalIcon } from '@/etro/ui/icons';
import { mayCreate, useUser } from '../lib/store';
import { FlowPage, FlowSteps, Summary, type SummaryRow } from '../components/NewFlow';
import { t } from '../i18n';
import { useConnect, type Connect } from './server-new/draft';
import { connectSteps, MODE_ICON } from './server-new/steps';

export function ServerNew() {
  useUser();
  if (!mayCreate('Server')) return <NotYours />;
  return <Connecting />;
}

function Connecting() {
  const c = useConnect();
  const connected = c.stage.at === 'connected' ? c.stage.server : undefined;
  return (
    <FlowPage
      type="Server"
      title={t('server.connectAServer')}
      sub={t('server.runVigilSAgentOn')}
      phase={c.phase}
      dirty={c.dirty}
      side={<ConnectSummary c={c} />}
    >
      <FlowSteps
        label={t('server.connectAServer')}
        steps={connectSteps(c)}
        step={c.step}
        onStep={c.setStep}
        finish={c.finishLabel}
        onFinish={c.finish}
        complete={connected ? <p className="text-ui">{t('server.nameIsConnectedOpeningIt', { name: connected.name })}</p> : undefined}
      />
    </FlowPage>
  );
}

/** "The new server": how it connects, what the agent dials, its key, what is still needed, and the wait. */
function ConnectSummary({ c }: { c: Connect }) {
  const { stage, mode } = c;
  const server = stage.at === 'connected' || stage.at === 'failed' ? stage.server : undefined;
  const rows: SummaryRow[] = [
    {
      key: 'mode',
      label: t('server.connects'),
      value:
        mode === 'tailscale'
          ? t('server.viaTailscale')
          : mode !== 'inbound'
            ? t('server.theAgentDialsVigilNo')
            : t('server.vigilDialsTheAgentOn'),
      step: 'how',
      icon: MODE_ICON[mode],
    },
  ];
  if (mode !== 'inbound') {
    rows.push({
      key: 'core',
      label: t('server.dials'),
      value: <span className="font-mono [overflow-wrap:anywhere]">{c.coreAddress}</span>,
      step: 'run',
      icon: GlobeIcon,
    });
    if (c.key)
      rows.push({ key: 'key', label: t('server.onboardingKey'), value: t('server.worksFor24HoursFor'), step: 'run', icon: KeyRoundIcon });
    rows.push({
      key: 'how',
      label: t('server.runsAs'),
      value: c.runAs === 'docker' ? t('server.aContainerOnTheHost') : t('server.theAgentSFileOnThe'),
      step: 'run',
      icon: c.runAs === 'docker' ? ContainerIcon : TerminalIcon,
    });
  } else {
    if (c.address.trim())
      rows.push({
        key: 'address',
        label: t('server.address'),
        value: <span className="font-mono">{c.address.trim()}</span>,
        step: 'address',
        icon: LinkIcon,
      });
    if (server?.info.fingerprint)
      rows.push({
        key: 'fp',
        label: t('server.itsKey'),
        value: <span className="font-mono">{String(server.info.fingerprint)}</span>,
        step: 'address',
        icon: KeyIcon,
      });
  }
  const sub =
    stage.at === 'connected'
      ? t('server.nameIsConnectedOpeningIt', { name: stage.server.name })
      : stage.at === 'failed'
        ? t('server.nothingAnsweredAtDialled', { dialled: c.dialled })
        : stage.at === 'listening'
          ? t('server.waitingForSlugThisChanges', { slug: c.slug })
          : stage.at === 'dialling'
            ? t('server.connectingToDialled', { dialled: c.dialled })
            : mode !== 'inbound'
              ? c.slug
                ? t('server.continueForCommand')
                : t('server.nameItAndTheCommand')
              : t('server.runTheAgentOnThe');
  const waiting = stage.at === 'listening' || stage.at === 'dialling';
  return (
    <Summary
      type="Server"
      name={c.slug}
      sub={stage.at === 'form' && c.nameCheck.problem ? c.nameCheck.problem : sub}
      flow={c.flow}
      rows={rows}
      needs={c.needs}
      goStep={c.goStep}
      body={
        waiting ? (
          <div className="flex items-center gap-3 text-meta text-muted-foreground" aria-live="polite">
            <Spinner label={t('server.waitingForTheAgent')} />
            <span>
              {stage.at === 'listening'
                ? t('server.listeningForSlug', { slug: c.slug })
                : t('server.diallingDialled', { dialled: c.dialled })}
            </span>
          </div>
        ) : undefined
      }
    />
  );
}

/** Someone who may not create servers: why, in place of the flow. */
function NotYours() {
  return (
    <FlowPage type="Server" title={t('server.connectAServer')} sub={t('server.runVigilSAgentOn')}>
      <EmptyState>
        <EmptyStateHeader>
          <EmptyStateMedia>
            <ServerIcon aria-hidden="true" />
          </EmptyStateMedia>
          <EmptyStateTitle>{t('server.youMayNotConnectServers')}</EmptyStateTitle>
          <EmptyStateDescription>{t('server.askAnAdminToConnect')}</EmptyStateDescription>
        </EmptyStateHeader>
      </EmptyState>
    </FlowPage>
  );
}

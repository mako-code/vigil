/**
 * Settings › AI clients: AI clients use Vigil through its MCP server. The header (make a key for a client); the server
 * itself as setting rows (its switch for admins, applied at once; its address to copy and how a client signs in; how
 * many are connected now); a client's configuration to copy (Claude Code, Claude Desktop, any other), with the key
 * just made filled in and its secret shown this once; what a client can do, by group; the latest changes. A client's
 * key is made in the key dialog (components/KeyScope.tsx): View and operate on all resources unless the person
 * chooses otherwise. The page names the clients it writes a configuration for, as a person picks them by name.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import { BoxIcon, CodeIcon, FileTextIcon, PlayIcon, PlusIcon } from '@/etro/ui/icons';
import { read, write } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { PLACE_ICON, TYPE_ICON, type Icon } from '../../lib/icons';
import { FormRow, FormSection } from '../../components/ConfigForm';
import { Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { Why } from '../../components/why';
import { keyScopeWords, MakeKeyDialog, type MadeKey } from '../../components/KeyScope';
import { act, CodeBlock, LatestChanges, SettingsPage, Tile, useAdmin, useOptimistic, useSettingsFact } from './kit';
import { fmt, t } from '../../i18n';

type Client = 'code' | 'desktop' | 'other';
interface Tool {
  group: string;
  title: string;
  read_only?: boolean;
}

/** a client's configuration for Vigil's MCP server; placeholders until a key is made here */
function clientConfig(client: Client, url: string, k?: Pick<MadeKey, 'key' | 'secret'> | null): string {
  const key = k?.key ?? 'K-…';
  const secret = k?.secret ?? 'S-…';
  const core = url.replace(/\/mcp$/, '');
  if (client === 'code') return t('settings.claudeMcpAddTransportHttp', { url, key, secret });
  if (client === 'desktop')
    return JSON.stringify(
      {
        mcpServers: { vigil: { command: 'vigil', args: ['mcp'], env: { VIGIL_URL: core, VIGIL_API_KEY: key, VIGIL_API_SECRET: secret } } },
      },
      null,
      2,
    );
  // i18n-ignore-next: a client's configuration, as a program reads it
  return `URL      ${url}\nHeader   Authorization: Bearer ${key}:${secret}\n\nor over stdio:\nCommand  vigil mcp\nEnv      VIGIL_URL=${core} VIGIL_API_KEY=${key} VIGIL_API_SECRET=…`;
}

const WHERE: Record<Client, () => string> = {
  code: () => t('settings.runItInATerminal'),
  desktop: () => t('settings.putItInClaudeDesktop'),
  other: () => t('settings.streamableHttpWithTheHeader'),
};
/** a group of tools' icon, by its name (Core's groups, core/src/mcp/catalog.ts), in Vigil's icons for its concepts */
const GROUP_ICON: Record<string, Icon> = {
  Fleet: PLACE_ICON.servers!,
  Lifecycle: PlayIcon,
  'Logs and runs': FileTextIcon,
  Alerts: PLACE_ICON.alerts!,
  Secrets: PLACE_ICON.secrets!,
  Create: PlusIcon,
  Sandboxes: TYPE_ICON.Sandbox,
  'Any call': CodeIcon,
};

export function AiPage() {
  const admin = useAdmin();
  const mcp = useRead(() => read('GetMcpSettings'), []);
  const m = mcp.value;
  useSettingsFact('mcp', m?.enabled);
  const [client, setClient] = useState<Client>('code');
  const [made, setMade] = useState<MadeKey | null>(null);
  const [making, setMaking] = useState(false);
  const [on, setOn] = useOptimistic(m ? m.enabled && !m.env_disabled : undefined);
  const url = m?.url ?? `${location.origin}/mcp`;
  const config = clientConfig(client, url, made);
  const tools = m?.tools ?? [];
  const groups = useMemo(() => {
    const g = new Map<string, Tool[]>();
    for (const it of tools) g.set(it.group, [...(g.get(it.group) ?? []), it]);
    return [...g.entries()];
  }, [tools]);

  const turn = async (enabled: boolean) => {
    setOn(enabled);
    await act(() => write('UpdateMcpSettings', { enabled }), enabled ? t('settings.mcpIsOn') : t('settings.mcpIsOffClientsAre'));
    mcp.refetch();
  };

  return (
    <SettingsPage
      title={t('settings.aiClients')}
      description={t('settings.claudeAndOtherAiClients')}
      actions={
        <Why why={m && !m.enabled ? t('settings.theMcpServerIsOff') : undefined}>
          <Button variant="outline" onClick={() => setMaking(true)}>
            <PlusIcon aria-hidden="true" />
            {t('settings.newKey')}
          </Button>
        </Why>
      }
      notices={mcp.fault ? <FaultNotice of={mcp} /> : undefined}
    >
      <FormSection title={t('settings.theMcpServer')}>
        <FormRow
          label={t('settings.mcpAccept')}
          description={
            m?.env_disabled
              ? t('settings.offOnThisCoreVigil')
              : admin
                ? t('settings.offTheAddressAnswersNothing')
                : t('settings.anAdminTurnsItOn')
          }
        >
          {admin && m && !m.env_disabled ? (
            <Switch aria-label={t('settings.mcpServerOn')} checked={!!on} onCheckedChange={(v) => void turn(v)} />
          ) : (
            <span className="py-1.5 text-ui text-foreground">{m ? (m.enabled ? t('settings.on') : t('settings.off')) : '…'}</span>
          )}
        </FormRow>
        <FormRow label={t('settings.address')}>
          <Mono copy={url} className="py-1.5 text-left">
            {url}
          </Mono>
        </FormRow>
        <FormRow label={t('settings.howAClientSignsIn')}>
          <span className="py-1.5 text-ui text-muted-foreground">{t('settings.withAnApiKeyNever')}</span>
        </FormRow>
        <FormRow label={t('settings.connectedNow')} description={admin ? t('settings.yoursOfEveryoneS') : t('settings.yourClients')}>
          <span className="py-1.5 text-ui text-foreground tabular-nums">
            {fmt().int(m?.sessions?.yours ?? 0)}
            {admin && m?.sessions?.all !== undefined ? ` ${t('settings.ofAll', { all: m.sessions.all })}` : null}
          </span>
        </FormRow>
      </FormSection>

      <Section
        title={t('settings.connectAClient')}
        description={made ? t('settings.withTheKeyYouJust', { keyScopeWords: keyScopeWords(made) }) : t('settings.makeOneWithNewKey')}
      >
        <div className="grid gap-3">
          <SegmentedControl<Client> value={client} onValueChange={setClient} aria-label={t('settings.client')} className="w-fit max-w-full">
            <SegmentedControlItem value="code">{t('settings.claudeCode')}</SegmentedControlItem>
            <SegmentedControlItem value="desktop">{t('settings.claudeDesktop')}</SegmentedControlItem>
            <SegmentedControlItem value="other">{t('settings.other')}</SegmentedControlItem>
          </SegmentedControl>
          <CodeBlock label={t('settings.clientConfiguration')}>{config}</CodeBlock>
          <div className="grid gap-3 sm:flex sm:items-center sm:justify-between">
            <p className="min-w-0 text-ui text-muted-foreground sm:flex-1">{WHERE[client]()}</p>
            <CopyButton
              value={config}
              variant="outline"
              className="w-fit shrink-0"
              copiedLabel={t('settings.copied')}
              failedLabel={t('login.copyFailed')}
            >
              {t('settings.copy')}
            </CopyButton>
          </div>
          {made ? (
            <div
              role="group"
              aria-label={t('settings.theKeySSecret')}
              className="grid gap-2 rounded-lg border border-mark-line bg-mark-wash px-4 py-3"
            >
              <div className="grid gap-1 text-ui sm:grid-cols-[minmax(8rem,auto)_minmax(0,1fr)] sm:gap-x-4">
                <span className="text-muted-foreground">{t('settings.key')}</span>
                <span className="font-mono break-all text-foreground">{made.key}</span>
                <span className="text-muted-foreground">{t('settings.theKeySSecret')}</span>
                <span className="font-mono break-all text-foreground">{made.secret}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <CopyButton
                  value={made.secret}
                  variant="outline"
                  size="sm"
                  copiedLabel={t('settings.copied')}
                  failedLabel={t('login.copyFailed')}
                >
                  {t('settings.copy')}
                </CopyButton>
                <Button size="sm" variant="ghost" onClick={() => setMade(null)}>
                  {t('settings.done')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Section>

      <Section
        title={t('settings.whatAClientCanDo')}
        description={
          m
            ? `${t('count.tool', { n: tools.length })} · ${t('settings.filtercountOnlyRead', { filterCount: tools.filter((it) => it.read_only).length })}`
            : undefined
        }
        flush
      >
        <ul className="divide-y divide-border">
          {groups.map(([g, ts]) => (
            <li key={g} className="flex min-w-0 items-start gap-3 px-5 py-3 text-ui">
              <Tile icon={GROUP_ICON[g] ?? BoxIcon} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span lang="en" className="font-medium text-foreground">
                    {g}
                  </span>
                  <span className="text-meta text-muted-foreground tabular-nums">{t('count.tool', { n: ts.length })}</span>
                </span>
                <span lang="en" className="text-meta text-muted-foreground">
                  {ts.map((it) => it.title).join(', ')}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <LatestChanges title={t('settings.latestChangesHere')} match={{ has: ['Mcp'] }} />
      <MakeKeyDialog
        open={making}
        onClose={() => setMaking(false)}
        access="Operate"
        name={t('settings.aiClientKeyName', { date: fmt().date(Date.now()) })}
        onMade={(k) => {
          setMaking(false);
          setMade(k);
          toast(t('settings.keyMadeItIsIn'));
        }}
      />
    </SettingsPage>
  );
}

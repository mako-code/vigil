/**
 * A sandbox's Settings tab (SandboxPage.tsx): where it runs (its server, offered with whether each can run sandboxes,
 * and its name in msb), its image and size, how it runs (its command, working folder, when it stops by itself), its
 * network (outbound internet, then what it may or may not reach, its ports and mounts), its environment, and its
 * labels, alerts and links. One save bar for all of it; the next Deploy applies it.
 */
import { InfoIcon } from '@/etro/ui/icons';
import type { SandboxNetwork } from '@vigil/shared';
import { read } from '../../lib/api';
import { useList } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { useValueDraft } from '../../lib/drafts';
import { useCanChange } from '../../lib/access';
import { BoolRow, CodeRow, FormSection, ListRow, NumberRow, SaveBar, SelectRow, TextRow, useDraft } from '../../components/ConfigForm';
import { KeyValueEditor, kvId, secretLooking, type KVPair } from '../../components/KeyValueEditor';
import { Notice } from '../../components/Notice';
import type { SandboxRecord } from './shape';
import { t } from '../../i18n';

/** its environment's text as rows, and back (comments and blank lines left out) */
const envPairs = (text: string): KVPair[] =>
  text
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .map((l) => {
      const at = l.indexOf('=');
      const key = at < 0 ? l.trim() : l.slice(0, at).trim();
      const value = at < 0 ? '' : l.slice(at + 1);
      return { id: kvId(), key, value, secret: secretLooking(key, value) };
    });
const pairsText = (xs: KVPair[]) =>
  xs
    .filter((x) => x.key)
    .map((x) => `${x.key}=${x.value}`)
    .join('\n');

export function Settings({ sb, save }: { sb: SandboxRecord; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Record<string, any>>(sb.config);
  // the env as rows: a draft kept until saved or discarded
  const env = useValueDraft<KVPair[]>(sb.config.environment ?? '', envPairs, pairsText);
  const canChange = useCanChange();
  const known = useRead(() => read('ListMicrosandboxServers'), [], { fallback: [] });
  const byId = new Map((known.value ?? []).map((s) => [s.id, s]));
  const servers = useList('Server');
  const serverOptions = [
    { value: '', label: t('sandbox.none') },
    ...servers.map((x) => ({
      value: x.id,
      label: byId.get(x.id) && !byId.get(x.id)!.available ? t('sandbox.nameNoMicrosandbox', { name: x.name }) : x.name,
    })),
  ];
  // the network is one setting of three fields: its rows edit it through a draft of their own
  const net: SandboxNetwork = d.draft.network ?? { enabled: true, allow: [], deny: [] };
  const nd = { draft: net, set: (k: string, v: unknown) => d.set('network', { ...net, [k]: v }) };
  const changes = { ...d.changes, ...(env.dirty ? { environment: pairsText(env.value) } : {}) };
  return (
    <div className="grid min-w-0 gap-5">
      <Notice icon={InfoIcon}>{t('sandbox.changesTakeEffectAtThe')}</Notice>
      <FormSection title={t('sandbox.whereItRuns')}>
        <SelectRow d={d} k="server_id" label={t('sandbox.server')} options={serverOptions} line={t('sandbox.aHostWithMicrosandboxLinux')} />
        <TextRow
          d={d}
          k="sandbox_name"
          label={t('sandbox.sandboxName2')}
          placeholder={sb.name.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-')}
          line={t('sandbox.whatMsbCallsItLower')}
          mono
        />
      </FormSection>

      <FormSection title={t('sandbox.imageAndSize')}>
        <TextRow
          d={d}
          k="image"
          label={t('sandbox.image')}
          placeholder={t('sandbox.alpine2')}
          line={t('sandbox.anyOciImageAlpinePython')}
          mono
        />
        {/* the unit's own name, the same in every language */}
        <NumberRow d={d} k="cpus" label="vCPUs" min={1} max={64} />
        <NumberRow d={d} k="memory_mib" label={t('sandbox.memory')} min={128} step={128} suffix={t('sandbox.mib')} />
        <NumberRow
          d={d}
          k="root_disk_mib"
          label={t('sandbox.rootDisk')}
          min={0}
          step={1024}
          suffix={t('sandbox.mib')}
          line={t('sandbox.eavesItToMsb')}
        />
      </FormSection>

      <FormSection title={t('sandbox.running')}>
        <CodeRow
          d={d}
          k="command"
          label={t('sandbox.command')}
          lang="shell"
          placeholder={t('sandbox.nothingItBootsAndWaits2')}
          line={t('sandbox.itsMainProcessRunWith2')}
          minHeight={56}
        />
        <TextRow d={d} k="workdir" label={t('sandbox.workingFolder')} placeholder={t('sandbox.theImageSOwn')} mono />
        <NumberRow
          d={d}
          k="idle_timeout_minutes"
          label={t('sandbox.stopWhenIdleFor')}
          min={0}
          suffix={t('sandbox.min')}
          line={t('sandbox.ever')}
        />
        <NumberRow
          d={d}
          k="max_duration_minutes"
          label={t('sandbox.stopAfter')}
          min={0}
          suffix={t('sandbox.min')}
          line={t('sandbox.everCountedFromEach')}
        />
      </FormSection>

      <FormSection title={t('sandbox.network')}>
        <BoolRow d={nd} k="enabled" label={t('sandbox.outboundInternet')} line={t('sandbox.onReachesThePublicInternet')} />
        {net.enabled ? (
          // i18n-ignore: an example address
          <ListRow
            d={nd}
            k="deny"
            label={t('sandbox.deny')}
            placeholder="ads.example.com"
            line={t('sandbox.destinationsItMayNotReach')}
            dependent
          />
        ) : (
          <ListRow
            d={nd}
            k="allow"
            label={t('sandbox.allow')}
            placeholder={t('sandbox.apiExampleComGithubCom')}
            line={t('sandbox.withTheNetworkOffThe')}
            dependent
          />
        )}
        <CodeRow
          d={d}
          k="ports"
          label={t('sandbox.ports')}
          lang="text"
          placeholder="8080:80"
          line={t('sandbox.hostGuestOneALine')}
          minHeight={56}
        />
        <CodeRow
          d={d}
          k="mounts"
          label={t('sandbox.mounts')}
          lang="text"
          placeholder={t('sandbox.srvDataData')}
          line={t('sandbox.aHostFolderOrA')}
          minHeight={56}
        />
      </FormSection>

      <FormSection title={t('sandbox.environment')} description={t('sandbox.keyValueAValueOf')}>
        <div className="px-5 py-4">
          <KeyValueEditor
            label={t('sandbox.environment')}
            kind="env"
            secrets
            value={env.value}
            onChange={(x) => env.set(x)}
            readOnly={!canChange}
          />
        </div>
        <BoolRow d={d} k="skip_secret_interp" label={t('sandbox.leaveNameAsWritten')} line={t('sandbox.turnOffVariableAndSecret')} />
      </FormSection>

      <FormSection title={t('sandbox.labelsAlertsAndLinks')}>
        <CodeRow d={d} k="labels" label={t('sandbox.labels')} lang="env" placeholder={t('sandbox.teamPlatform')} minHeight={56} />
        <BoolRow d={d} k="alerts_on" label={t('sandbox.alertWhenItStopsOn')} line={t('sandbox.aCrashAStopOr')} />
        {/* i18n-ignore: an example address */}
        <ListRow d={d} k="links" label={t('sandbox.links')} placeholder="https://app.example.com" line={t('sandbox.shownOnTheOverview')} />
      </FormSection>

      <SaveBar
        dirty={d.dirty || env.dirty}
        count={Object.keys(changes).length}
        onReset={() => {
          d.reset();
          env.reset();
        }}
        conflict={d.conflictBar ?? env.conflictBar}
        onSave={() => save(changes)}
      />
    </div>
  );
}

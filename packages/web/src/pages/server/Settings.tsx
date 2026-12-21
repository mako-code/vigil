/**
 * A server's Settings tab: one draft and one save bar (Cmd/Ctrl-S) over its sections, read-only for someone who may
 * only view:
 *
 *   Connection           where Core reaches the agent (not on Core's own host), any TLS certificate, on or off, the
 *                        address for links to published ports, its region, rotating its keys by itself
 *   Secrets              the secret environments its apps' values come from (HostSecretsSettings)
 *   Monitoring           collecting stats, the warning and critical levels for CPU, memory and disks, mounts to ignore
 *   Alerts               which of its alerts are raised
 *   Maintenance windows  while one is open alerts are kept but not sent
 *   Housekeeping         untagged images removed daily, scanning images in use (and from which severity it alerts),
 *                        restarting unhealthy containers (after how long, at most how often), its links
 * Then the volume backup rules, a section of their own with their own saves (server/BackupRules).
 */
import { useMemo } from 'react';
import type { MaintenanceWindow } from '@vigil/shared';
import { BoolRow, FormSection, ListRow, NumberRow, SaveBar, SelectRow, TextRow, useDraft } from '../../components/ConfigForm';
import { HostSecretsSettings } from '../../components/SecretsSection';
import { MaintenanceEditor } from '../../components/MaintenanceEditor';
import { VolumeBackupRules } from './BackupRules';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

const severities = () => [
  { value: 'CRITICAL', label: t('server.critical') },
  { value: 'HIGH', label: t('server.highOrCritical') },
  { value: 'MEDIUM', label: t('server.mediumOrWorse') },
  { value: 'LOW', label: t('server.lowOrWorse') },
];

export function ServerSettings({ server, save }: { server: ServerRecord; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Record<string, any>>(server.config);
  const levels = useMemo(
    () =>
      [
        ['cpu_warn_at', 'server.cpuWarning'],
        ['cpu_critical_at', 'server.cpuCritical'],
        ['memory_warn_at', 'server.memoryWarning'],
        ['memory_critical_at', 'server.memoryCritical'],
        ['disk_warn_at', 'server.diskWarning'],
        ['disk_critical_at', 'server.diskCritical'],
      ] as const,
    [],
  );
  return (
    <div className="grid min-w-0 gap-5">
      <FormSection title={t('server.connection')}>
        {!server.config.local ? (
          <>
            <TextRow
              d={d}
              k="address"
              label={t('server.agentAddress')}
              placeholder="ws://10.0.0.5:8461"
              line={t('server.coreDialsTheAgentHere')}
              mono
            />
            <BoolRow d={d} k="insecure_tls" label={t('server.acceptAnyTlsCertificate')} dependent />
          </>
        ) : null}
        <BoolRow d={d} k="enabled" label={t('server.enabled')} line={t('server.aDisabledServerIsNot')} />
        <TextRow
          d={d}
          k="public_address"
          label={t('server.addressForLinks')}
          placeholder="app.example.com"
          line={t('server.wherePublishedPortsAreReached')}
        />
        <TextRow d={d} k="region" label={t('server.region')} placeholder="eu-central" />
        <BoolRow d={d} k="rotate_keys" label={t('server.rotateKeysAutomatically')} line={t('server.rotateAllServerKeysAn')} />
      </FormSection>
      <HostSecretsSettings d={d} saved={server.config} kind="Server" />
      <FormSection title={t('server.monitoring')}>
        <BoolRow d={d} k="collect_stats" label={t('server.collectStats')} />
        {levels.map(([k, label]) => (
          <NumberRow key={k} d={d} k={k} label={t(label)} suffix="%" min={0} max={100} />
        ))}
        <ListRow d={d} k="skip_mounts" label={t('server.ignoreMounts')} placeholder={t('server.boot')} />
      </FormSection>
      <FormSection title={t('server.alerts')}>
        <BoolRow d={d} k="alert_unreachable" label={t('server.whenItCanTBe')} />
        <BoolRow d={d} k="alert_cpu" label={t('server.whenCpuCrossesALine')} />
        <BoolRow d={d} k="alert_memory" label={t('server.whenMemoryCrossesALine')} />
        <BoolRow d={d} k="alert_disk" label={t('server.whenADiskFills')} />
        <BoolRow d={d} k="alert_version" label={t('server.whenItsAgentSVersion')} />
      </FormSection>
      <FormSection title={t('server.maintenanceWindows')} description={t('server.whileAWindowIsOpen')}>
        <div className="px-5 py-4">
          <MaintenanceEditor
            value={(d.draft.maintenance_windows ?? []) as MaintenanceWindow[]}
            onChange={(ws) => d.set('maintenance_windows', ws)}
            what={t('parts.thisServerSubject')}
          />
        </div>
      </FormSection>
      <FormSection title={t('server.housekeeping')}>
        <BoolRow d={d} k="prune_images_daily" label={t('server.removeUntaggedImagesDaily')} line={t('server.offForANewServer')} />
        <BoolRow d={d} k="scan_images" label={t('server.scanTheImagesInUse')} line={t('server.trivyScansEachImageA')} />
        {d.draft.scan_images ? (
          <SelectRow
            d={d}
            k="scan_alert_severity"
            label={t('server.alertFrom')}
            options={severities()}
            line={t('server.onlyFindingsWithAFix')}
            dependent
          />
        ) : null}
        <BoolRow d={d} k="autoheal" label={t('server.restartUnhealthyContainers')} line={t('server.aContainerWhoseHealthcheckFails')} />
        {d.draft.autoheal ? (
          <>
            <NumberRow d={d} k="autoheal_after_s" label={t('server.unhealthyFor')} suffix="s" min={10} max={86400} dependent />
            <NumberRow
              d={d}
              k="autoheal_max_per_hour"
              label={t('server.atMost')}
              suffix={t('server.restartsAnHour')}
              min={1}
              max={60}
              line={t('server.perContainerPastItVigil')}
              dependent
            />
          </>
        ) : null}
        <ListRow d={d} k="links" label={t('server.links')} />
      </FormSection>
      <VolumeBackupRules server={server} canWrite={server.permission?.level === 'Manage'} />
      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        onSave={() => save(d.changes)}
      />
    </div>
  );
}

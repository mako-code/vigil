/**
 * A swarm's settings (SwarmPage's Settings tab): the servers that manage it, tried in order; the secrets environment
 * its apps read; whether it alerts when it is unhealthy; its maintenance windows; its links. One save bar (Cmd/Ctrl-S),
 * the draft kept across reads; read-only for someone who may only view it.
 */
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { useList } from '../../lib/store';
import { useCanChange } from '../../lib/access';
import { BoolRow, FormRow, FormSection, ListRow, SaveBar, useDraft } from '../../components/ConfigForm';
import { HostSecretsSettings } from '../../components/SecretsSection';
import { MaintenanceEditor } from '../../components/MaintenanceEditor';
import { t } from '../../i18n';

export function Settings(p: { swarm: any; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Record<string, any>>(p.swarm.config);
  return (
    <div className="grid min-w-0 gap-5">
      <FormSection title={t('swarm.managers')}>
        <Managers value={d.draft.server_ids ?? []} onChange={(v) => d.set('server_ids', v)} />
      </FormSection>
      <HostSecretsSettings d={d} saved={p.swarm.config} kind="Swarm" />
      <FormSection title={t('swarm.alerts')}>
        <BoolRow d={d} k="alert_unhealthy" label={t('swarm.whenItIsUnhealthy')} line={t('swarm.aNodeDownOrA')} />
      </FormSection>
      <FormSection title={t('swarm.maintenanceWindows')} description={t('swarm.whileAWindowIsOpen')}>
        <div className="px-5 py-4">
          <MaintenanceEditor
            value={d.draft.maintenance_windows ?? []}
            onChange={(ws) => d.set('maintenance_windows', ws)}
            what={t('parts.thisSwarmSubject')}
          />
        </div>
      </FormSection>
      <FormSection title={t('swarm.links')}>
        <ListRow d={d} k="links" label={t('swarm.links')} placeholder="https://grafana.example.com" />
      </FormSection>
      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        onSave={() => p.save(d.changes)}
      />
    </div>
  );
}

/** The manager servers, in the order they are tried; for someone who may only view them, their names. */
function Managers({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const servers = useList('Server');
  const canChange = useCanChange();
  const nameOf = (id: unknown) => servers.find((s) => s.id === id)?.name ?? String(id);
  return (
    <FormRow label={t('swarm.managerServers')} description={t('swarm.triedInOrderTheFirst')}>
      {canChange ? (
        <div className="w-full">
          <MultiSelect<string> items={servers.map((s) => s.id)} value={value} onValueChange={(v) => onChange(v)} itemToStringLabel={nameOf}>
            <SelectionInput
              label={t('swarm.managerServers')}
              getChipLabel={nameOf}
              placeholder={value.length ? undefined : t('swarm.pickServers')}
            />
            <MultiSelectContent>
              <MultiSelectList>
                {(id: string) => (
                  <MultiSelectItem key={id} value={id}>
                    {nameOf(id)}
                  </MultiSelectItem>
                )}
              </MultiSelectList>
            </MultiSelectContent>
          </MultiSelect>
        </div>
      ) : (
        <span className="py-1.5 text-ui text-foreground">
          {value.length ? value.map(nameOf).join(', ') : <span className="text-muted-foreground">{t('forms.notSet')}</span>}
        </span>
      )}
    </FormRow>
  );
}

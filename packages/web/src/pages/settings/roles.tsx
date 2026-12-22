/**
 * Roles (Core: roles.ts): named bundles of grants and capabilities, bound to a person or a group, never copied: what a
 * role grants is its holders' while the binding stands, as the role is now (a change to the role changes what they
 * may do at once).
 *
 *   capabilityWords(c)        a capability in the person's words ("Reads the audit log")
 *   roleLine(r)               what a role is for: its description, else what its capabilities let its holders do
 *   <GroupRoles group />      a group's roles as switches (a group's Roles tab)
 */
import { cn } from '@/etro/lib/utils';
import type { Capability } from '@vigil/shared';
import { buttonVariants } from '@/etro/ui/button';
import { IdCardIcon } from '@/etro/ui/icons';
import { read, write } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { act } from './kit';
import { grantCount, type TypeGrants } from './grants';
import { Row, RowList, SwitchRow, dots } from './rows';
import { t } from '../../i18n';

export interface Role {
  id: string;
  name: string;
  description?: string;
  all: TypeGrants;
  targets: { resource_id?: string; resource_name?: string; level: string }[];
  capabilities?: Capability[];
  bindings?: { subject: { type: 'User' | 'UserGroup'; id: string }; subject_name?: string }[];
}

/** A capability in the person's words ("Reads the audit log"). */
export const capabilityWords = (c: string) => t('security.capability', { capability: c });

/** What a role is for: its description, else what its capabilities let its holders do (Core's own Auditor role has
 * no description of its own: its capability says it in the reader's language). */
export const roleLine = (r: Pick<Role, 'description' | 'capabilities'>) =>
  r.description || ((r.capabilities ?? []).length ? (r.capabilities ?? []).map(capabilityWords).join(', ') : t('settings.noDescription'));

/** A group's roles as switches: on binds the role to the group, off unbinds it; both apply at once. */
export function GroupRoles({ group }: { group: { id: string; name: string } }) {
  const roles = useRead(() => read('ListRoles'), []);
  const holds = (r: Role) => (r.bindings ?? []).some((b) => b.subject.type === 'UserGroup' && b.subject.id === group.id);
  const bind = async (r: Role, on: boolean) => {
    await act(
      () => write(on ? 'BindRole' : 'UnbindRole', { role: r.id, user_target: { type: 'UserGroup', id: group.id } }),
      on
        ? t('security.gaveGroupRole', { group: group.name, name: r.name })
        : t('security.tookRoleFrom', { username: group.name, name: r.name }),
    );
    roles.refetch();
  };
  const list = roles.value ?? [];
  return (
    <Section
      title={t('settings.roles')}
      description={
        roles.value
          ? list.length
            ? t('security.rolesHeld', { held: list.filter(holds).length, n: list.length })
            : t('settings.noneYetMakeThemOn')
          : undefined
      }
      actions={
        <A href="/settings/groups" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('security.allRoles')}
        </A>
      }
      flush
    >
      {roles.fault ? (
        <div className="p-3">
          <FaultNotice of={roles} />
        </div>
      ) : (
        <RowList label={t('settings.roles')}>
          {list.length ? (
            list.map((r) => (
              <SwitchRow
                key={r.id}
                icon={IdCardIcon}
                title={r.name}
                line={dots([
                  r.description,
                  t('count.grant', { n: grantCount(r.all) + r.targets.length }),
                  ...(r.capabilities ?? []).map(capabilityWords),
                ])}
                checked={holds(r)}
                onChange={(v) => void bind(r, v)}
                label={t('security.groupHoldsRole', { group: group.name, name: r.name })}
              />
            ))
          ) : roles.value ? (
            <Row lead={<RowTile icon={IdCardIcon} />} title={t('security.noRolesYet')} line={t('security.noRolesYetLine')} />
          ) : null}
        </RowList>
      )}
      <p className="border-t border-border px-5 py-3 text-meta text-muted-foreground">{t('security.rolesAreLive')}</p>
    </Section>
  );
}

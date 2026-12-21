/**
 * Security on the dashboard's side column, for those who may read the audit log (the page shows it only then): the
 * last 24 hours of the audit log (GetAuditSummary), read again every 3 minutes while the page is seen. First the
 * sign-ins ("14 sign-ins by 5 people"), then what wants a look: failed sign-ins, accounts locked, requests refused;
 * then the last three changes to who may do what (people, roles, permissions, the security policy, API keys), each
 * with who and when. Each row opens the audit log narrowed to what it says.
 */
import { cn } from '@/etro/lib/utils';
import { buttonVariants } from '@/etro/ui/button';
import { BanIcon, LockIcon, LogInIcon, ShieldAlertIcon, ShieldCheckIcon } from '@/etro/ui/icons';
import { FaultNotice } from '../../components/FaultNotice';
import { Section } from '../../components/page';
import { RowTile, SideRow } from '../../components/SidePanels';
import { read } from '../../lib/api';
import { ago } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { t, tk } from '../../i18n';

/** an audit action in words. i18n-dynamic: audit.action. */
const actionWords = (action: string) => tk(`audit.action.${action}`, undefined, action);

export function Security() {
  const data = useRead(() => read('GetAuditSummary'), [], { pollMs: 180_000 });
  const { sign_ins: signIns, people, failed, locked, refused, changes } = data.value ?? {};
  return (
    <Section
      title={t('dashboard.security')}
      description={t('dashboard.last24Hours')}
      actions={
        <A href="/audit" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('dashboard.auditLog')}
        </A>
      }
      flush
    >
      <div data-dash="security" className="grid py-1">
        {!data.value ? (
          data.fault ? (
            <div className="px-4 py-2">
              <FaultNotice of={data} />
            </div>
          ) : (
            <p className="px-4 py-2 text-ui text-muted-foreground">{t('dashboard.readingAudit')}</p>
          )
        ) : (
          <>
            <SideRow
              href="/audit?group=auth&range=day"
              lead={<RowTile icon={LogInIcon} />}
              title={signIns ? t('dashboard.signIns', { n: signIns, people }) : t('dashboard.noSignIns')}
            />
            {failed ? (
              <SideRow
                href="/audit?group=auth&outcome=failure&range=day"
                lead={<RowTile icon={BanIcon} tone="warn" />}
                title={t('dashboard.failedSignIns', { n: failed })}
              />
            ) : null}
            {locked ? (
              <SideRow
                href="/audit?group=auth&range=day"
                lead={<RowTile icon={LockIcon} tone="fail" />}
                title={t('dashboard.accountsLocked', { n: locked })}
              />
            ) : null}
            {refused ? (
              <SideRow
                href="/audit?outcome=denied&range=day"
                lead={<RowTile icon={ShieldAlertIcon} tone="warn" />}
                title={t('dashboard.requestsRefused', { n: refused })}
              />
            ) : null}
            {changes?.map((e) => (
              <SideRow
                key={e.id}
                href={`/audit?group=${e.group}&range=day`}
                lead={<RowTile icon={ShieldCheckIcon} />}
                title={actionWords(e.action)}
                line={t('dashboard.byWhoAgo', { who: e.actor_name || e.actor_id, ago: ago(e.ts) })}
              />
            ))}
          </>
        )}
      </div>
    </Section>
  );
}

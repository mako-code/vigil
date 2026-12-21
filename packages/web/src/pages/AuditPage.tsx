/**
 * The audit log (Security › Audit log), for admins and auditors: the security record Core keeps apart from Activity.
 *
 *   Events       who signed in and who did not, who saw a secret, who changed who may do what (pages/audit/Events.tsx);
 *                Export CSV (JSONL from its menu) in the header writes the time range shown to a file
 *   Forwarding   the sinks events are sent to, how forwarding works, and the chain with Verify chain and the retention
 *                (pages/audit/Forwarding.tsx); Add a sink in the header, for admins
 *
 * Someone who is neither an admin nor an auditor gets the page's name and a line on how to become one, nothing else
 * (Core refuses them every call of it). An auditor reads, verifies and exports; what changes anything is drawn only
 * for admins.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { PlusIcon, ShieldIcon } from '@/etro/ui/icons';
import { Page, ResourceHeader, ListHeader, Section, TabBody } from '../components/page';
import { Empty } from '../components/app-parts';
import { useUser } from '../lib/store';
import { setQuery, useTab } from '../lib/router';
import { EventsTab, ExportButton, useEventFilter } from './audit/Events';
import { ForwardingTab } from './audit/Forwarding';
import { mayReadAudit } from '../lib/access';
import { isAdmin } from './audit/words';
import { t } from '../i18n';

const TABS = ['events', 'forwarding'] as const;

export function AuditPage() {
  const user = useUser();
  if (!mayReadAudit(user))
    return (
      <Page kind="list">
        <ListHeader title={t('audit.auditLog')} description={t('audit.forAdminsAndAuditors')} />
        <div data-page-part="1" className="min-w-0 px-5 pt-5">
          <Section flush>
            <Empty icon={ShieldIcon} title={t('audit.youCannotReadIt')} line={t('audit.askAnAdminForARole')} />
          </Section>
        </div>
      </Page>
    );
  return <AuditLog admin={isAdmin(user)} />;
}

function AuditLog({ admin }: { admin: boolean }) {
  const tab = useTab(TABS);
  const [filter, setFilter] = useEventFilter();
  // an export is itself an event: the log is read again once one is written
  const [again, setAgain] = useState(0);
  const [adding, setAdding] = useState(false);
  return (
    <Page kind="list">
      <ResourceHeader
        title={t('audit.auditLog')}
        facts={tab === 'events' ? t('audit.theSecurityRecord') : t('audit.forwardingLine')}
        actions={
          tab === 'events' ? (
            <ExportButton range={filter.range} onDone={() => setAgain((n) => n + 1)} />
          ) : admin ? (
            <Button onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden="true" />
              {t('audit.addASink')}
            </Button>
          ) : undefined
        }
        tabs={[
          { id: 'events', label: t('audit.events') },
          { id: 'forwarding', label: t('audit.forwarding') },
        ]}
        tab={tab}
        onTabChange={(x) => setQuery({ tab: x === 'events' ? null : x })}
      />
      <TabBody tab={tab}>
        {tab === 'events' ? (
          <EventsTab filter={filter} onFilter={setFilter} again={again} admin={admin} />
        ) : (
          <ForwardingTab admin={admin} adding={adding} onAdding={setAdding} />
        )}
      </TabBody>
    </Page>
  );
}

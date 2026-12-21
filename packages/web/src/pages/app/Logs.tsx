/** An app's Logs tab (AppPage.tsx): every service's lines as they come, or one service's (`?service=`). */
import { LogsIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import type { Read } from '../../lib/reads';
import { appLogSources, type AppServices } from './service-data';
import { setQuery, useQuery } from '../../lib/router';
import { Empty } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { LiveLogs } from '../../components/LiveLogs';
import { fmt, t } from '../../i18n';

export function Logs({ app, swarm, services }: { app: { id: string; name: string }; swarm: boolean; services: Read<AppServices> }) {
  const only = useQuery().get('service');
  const sources = appLogSources(services.value ?? [], app.id, swarm, { service: only });
  const names = [...new Set(sources.map((s) => s.service ?? s.source))];
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
        <span>{t('apps.followingLive', { names: names.length ? fmt().list(names) : 'none' })}</span>
        {only ? (
          <Button variant="ghost" size="xs" onClick={() => setQuery({ service: null })}>
            {t('apps.showEveryService')}
          </Button>
        ) : null}
      </div>
      {services.fault ? (
        <FaultNotice of={services} />
      ) : sources.length ? (
        <LiveLogs sources={sources} fill label={t('apps.nameLogs', { name: app.name })} />
      ) : services.value === undefined ? null : (
        <Empty icon={LogsIcon} title={t('apps.noLogsYet')} line={t('apps.logsShowHereOnceA')} />
      )}
    </div>
  );
}

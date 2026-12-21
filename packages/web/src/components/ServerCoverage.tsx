/** A server with no data must not look like a server that reported zero. */
import { Button } from '@/etro/ui/button';
import { A } from '../lib/router';
import { dockerOff } from '../lib/destinations';
import { useValue } from '../lib/signal';
import { store, type ListItem } from '../lib/store';
import { t } from '../i18n';
import { Notice } from './Notice';

export const reportsDocker = (s: ListItem) => s.state === 'Ok' && !dockerOff(s);

export function useServerCoverage(servers: ListItem[], reporting = reportsDocker) {
  const loaded = useValue(store.loaded);
  const failed = useValue(store.listsFailed);
  const missing = servers.filter((s) => !reporting(s));
  const count = servers.length - missing.length;
  const summary = failed
    ? t('parts.coverageUnknown')
    : !loaded
      ? t('parts.reading2')
      : !servers.length
        ? t('parts.noServersVisible')
        : !count
          ? t('parts.awaitConnection')
          : t('parts.serverCoverage', { count, total: servers.length });
  return { count, missing, summary, loaded, failed };
}

export function ServerCoverage({ coverage: c, retry }: { coverage: ReturnType<typeof useServerCoverage>; retry?: () => void }) {
  if (c.failed)
    return (
      <Notice
        tone="warn"
        action={
          <Button variant="outline" size="xs" onClick={() => void store.refreshAll()}>
            {t('app.tryAgain')}
          </Button>
        }
      >
        {t('parts.coverageUnknown')}
      </Notice>
    );
  if (!c.loaded) return null;
  if (!c.missing.length)
    return c.count ? null : (
      <Notice>
        <A className="underline" href="/servers">
          {t('parts.openServers')}
        </A>
      </Notice>
    );
  return (
    <Notice
      tone="warn"
      action={
        retry ? (
          <Button variant="outline" size="xs" onClick={retry}>
            {t('app.tryAgain')}
          </Button>
        ) : undefined
      }
    >
      <p>{t('parts.notReporting', { count: c.count, total: c.count + c.missing.length })}</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {c.missing.map((s) => (
          <li className="min-w-0 wrap-anywhere" key={s.id}>
            <A href={`/servers/${s.id}?tab=settings`} className="underline">
              {t('parts.checkServerConnection', { name: s.name })}
            </A>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/**
 * What a moved app still runs on the server or swarm it was moved from: a card at the top of its Overview for each, with
 * Take it down there (DestroyApp with `left_on`), while Core's row of the app says so (`info.left_on`).
 */
import { ServerIcon } from '@/etro/ui/icons';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/etro/ui/alert';
import { useList } from '../lib/store';
import { t } from '../i18n';
import { useAsk } from './AskFirst';
import { ExecButton } from './run';

interface OldCopy {
  type: 'Server' | 'Swarm';
  id: string;
  /** none given: its server is not connected, so nobody knows */
  containers?: number;
}

export function OldCopies(p: { id: string; name: string; copies: OldCopy[] | undefined }) {
  const servers = useList('Server');
  const swarms = useList('Swarm');
  const { ask, Asking } = useAsk();
  const running = (p.copies ?? []).filter((x) => x.containers !== 0);
  if (!running.length) return null;
  return (
    <div className="grid gap-5">
      {running.map((x) => {
        const place = x.type === 'Swarm' ? 'swarm' : 'server';
        // one the person may not see has no name here
        const on = (x.type === 'Swarm' ? swarms : servers).find((y) => y.id === x.id)?.name ?? 'none';
        return (
          <Alert
            key={x.id}
            variant="warning"
            icon={<ServerIcon aria-hidden="true" />}
            statusLabel={t('apppage.statusWarning')}
            aria-label={t('apps.oldCopyTitle', { name: p.name, on, place })}
            data-old-copy={x.id}
          >
            <AlertTitle className="text-title">{t('apps.oldCopyTitle', { name: p.name, on, place })}</AlertTitle>
            <AlertDescription className="text-foreground">
              <p>{x.containers === undefined ? t('apps.oldCopyUnknown') : t('apps.oldCopyRuns', { n: x.containers })}</p>
            </AlertDescription>
            <AlertAction>
              <ExecButton
                name="DestroyApp"
                params={{ app: p.id, left_on: x.id }}
                label={t('apps.oldCopyTakeDown')}
                size="sm"
                confirm={() =>
                  ask({
                    title: t('apps.oldCopyAsk', { name: p.name, on, place }),
                    body: t('apps.oldCopyAskBody'),
                    confirm: t('apps.oldCopyTakeDown'),
                    cancel: t('apps.oldCopyKeep'),
                    danger: true,
                  })
                }
              />
            </AlertAction>
          </Alert>
        );
      })}
      <Asking />
    </div>
  );
}

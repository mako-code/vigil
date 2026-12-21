/**
 * "Open logs" beside a deploy that failed because its container kept stopping (lib/crashed): what it
 * printed says why. Drawn only for someone who may read the app's logs.
 */
import { buttonVariants } from '@/etro/ui/button';
import { deployCrashed } from '../lib/crashed';
import { read } from '../lib/api';
import { A } from '../lib/router';
import { useRead } from '../lib/reads';
import { logsHref, mayReadLogs } from './run';
import { t } from '../i18n';

export function CrashLogs({ run }: { run: string }) {
  const app = useRead(
    async () => {
      const u = await read('GetRun', { id: run });
      return u.target.type === 'App' && deployCrashed(u) && (await mayReadLogs(u.target.id)) ? u.target.id : '';
    },
    run ? [run] : null,
    // a hint beside a failure that is already said: without it the button is not drawn
    { fallback: '' },
  ).value;
  if (!app) return null;
  return (
    <A href={logsHref(app)} morph={false} className={buttonVariants({ variant: 'outline' })}>
      {t('parts.openLogs')}
    </A>
  );
}

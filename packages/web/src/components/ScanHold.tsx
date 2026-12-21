/**
 * An update a vulnerability scan held up (Core's scan-gate.ts): the card at the top of its app's Overview while its
 * ImageUpdateBlocked alert is open, with what was held, under which policy, Deploy anyway, the way to ignore the
 * findings or change the policy, the run, and what the scan found in each image. The words a policy is said in
 * (policyWords) are here; what a held-up run carries and Deploy anyway are RunBrowser's (heldUpOf, DeployAnywayButton).
 */
import type { MouseEvent } from 'react';
import { ExternalIcon, ShieldAlertIcon } from '@/etro/ui/icons';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/etro/ui/alert';
import { buttonVariants } from '@/etro/ui/button';
import { read } from '../lib/api';
import { store } from '../lib/store';
import { useValue } from '../lib/signal';
import { useRead } from '../lib/reads';
import { A, setQuery } from '../lib/router';
import { DeployAnywayButton, heldUpOf } from './RunBrowser';
import { ScanResults } from './ScanResults';
import { t } from '../i18n';

export { heldUpOf } from './RunBrowser';

/** "critical with a fix, on updates" */
export function policyWords(p: { block_at: string; fixable_only: boolean; every_deploy?: boolean }): string {
  if (p.block_at === 'none') return t('parts.scansHoldNothingUp');
  return t('parts.sevFindingsVHoldUp', { sev: p.block_at, fix: p.fixable_only ? 'yes' : 'no', every: p.every_deploy ? 'yes' : 'no' });
}

const linkSm = buttonVariants({ variant: 'ghost', size: 'sm' });

export function ScanHold(p: { type: 'App'; id: string; name: string; canWrite: boolean }) {
  // the open ImageUpdateBlocked alert of the app
  const alert = useValue(store.alerts).find((a) => a.type === 'ImageUpdateBlocked' && a.target?.id === p.id && !a.resolved);
  const runId = alert?.data?.run_id as string | undefined;
  const run = useRead(() => read('GetRun', { id: runId! }), runId ? [runId] : null);
  if (!alert) return null;
  const held = heldUpOf(run.value);
  const deploy = alert.data?.kind === 'deploy';
  const toSettings = (e: MouseEvent) => {
    e.preventDefault();
    setQuery({ tab: 'settings' });
  };
  return (
    <div className="grid gap-5">
      <Alert
        variant="warning"
        icon={<ShieldAlertIcon aria-hidden="true" />}
        statusLabel={t('apppage.statusWarning')}
        aria-label={t('parts.nameHeldUpByA', { name: p.name })}
      >
        <AlertTitle className="text-title">{deploy ? t('parts.theDeployWasHeldUp') : t('parts.theUpdateWasHeldUp')}</AlertTitle>
        <AlertDescription className="text-foreground">
          <p>{String(alert.data?.words ?? '')}</p>
          <p className="text-muted-foreground">
            {t('parts.heldUnder', {
              lead: deploy ? t('parts.nothingWasDeployed') : t('parts.whatRunsNowKeepsRunning'),
              own: held?.policy.own ? 'yes' : 'no',
              policy: held ? policyWords({ ...held.policy, every_deploy: held.kind === 'deploy' }) : '…',
            })}
          </p>
        </AlertDescription>
        <AlertAction>
          {p.canWrite && runId ? (
            <DeployAnywayButton type={p.type} id={p.id} update={String(runId)} images={(alert.data?.images as string[]) ?? []} size="sm" />
          ) : null}
          {held?.policy.own ? (
            <A href="?tab=settings" onClick={toSettings} morph={false} className={linkSm}>
              {t('parts.ignoreThemOrChangeThe')}
            </A>
          ) : (
            <A href="/settings/scans" morph={false} className={linkSm}>
              {t('parts.ignoreThemOrChangeThe')}
            </A>
          )}
          <A href={`/activity/${runId}`} morph={false} className={linkSm}>
            <ExternalIcon aria-hidden="true" />
            {t('parts.openTheRun')}
          </A>
        </AlertAction>
      </Alert>
      {(held?.images ?? [])
        .filter((x) => !x.failed)
        .map((x) => (
          <ScanResults
            key={x.image}
            server={held!.server_id}
            image={x.image}
            canScan={false}
            title={t('parts.whatTheScanFoundIn', { image: x.image })}
          />
        ))}
    </div>
  );
}

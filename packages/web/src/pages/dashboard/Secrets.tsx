/**
 * Secrets on the dashboard's side column: how many this person may see, in how many environments, then what wants a
 * look, worst first: apps running with a value that changed since their deploy (each opens its app, to deploy it
 * again), changes waiting to be applied in a protected environment, secrets no app is deployed with; or that every app
 * runs with the values it was deployed with. With no secret yet it says how to make the first. Read from Core
 * (ListStoredSecrets, ListSecretEnvironments, ListResourcesWithChangedSecrets, ListSecretUses) as one read, again a
 * moment after a secret, an environment, a deploy, a rollback or a restore ends; a failed read says so, with Try again.
 */
import { cn } from '@/etro/lib/utils';
import { useEffect, useState } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { CheckIcon, HourglassIcon, KeyRoundIcon } from '@/etro/ui/icons';
import { FaultNotice } from '../../components/FaultNotice';
import { Section } from '../../components/page';
import { RowTile, SideRow } from '../../components/SidePanels';
import { read } from '../../lib/api';
import { onLive } from '../../lib/live';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { listEnvironments, listSecrets } from '../../lib/secret-api';
import { t } from '../../i18n';

/** runs that change what the card says: a secret's value, or a deploy that takes it in */
const MOVES = /Secret|Environment|^Deploy|^Rollback|^Restore/;

export function Secrets() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onLive((e) => {
      if (e.type !== 'run' || e.run.status !== 'Complete' || !MOVES.test(e.run.operation)) return;
      clearTimeout(soon);
      soon = setTimeout(() => setTick((n) => n + 1), 1200);
    });
    return () => {
      off();
      clearTimeout(soon);
    };
  }, []);
  // one read of four: the card says "nothing to do" only when it knows
  const data = useRead(async () => {
    const [list, envs, changed, uses] = await Promise.all([
      listSecrets({ recursive: true }),
      listEnvironments(),
      read('ListResourcesWithChangedSecrets'),
      read('ListSecretUses', {}),
    ]);
    return { list, envs, changed, uses };
  }, [tick]);
  const d = data.value;
  const secrets = d?.list?.secrets ?? [];
  const envs = d?.envs?.environments ?? [];
  const pending = envs.reduce((n, e) => n + (e.pending ?? 0), 0);
  const used = new Set((d?.uses ?? []).map((u) => u.id));
  const unused = d?.uses ? secrets.filter((s) => !used.has(s.id)).length : 0;
  const changed = d?.changed ?? [];
  const calm = !changed.length && !pending && !unused;
  return (
    <Section
      title={t('dashboard.secrets')}
      description={
        secrets.length ? (
          <span className="tabular-nums">{t('dashboard.secretsIn', { n: secrets.length, envs: envs.length })}</span>
        ) : undefined
      }
      actions={
        <A href="/secrets" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('dashboard.allSecrets')}
        </A>
      }
      flush
    >
      <div data-dash="secrets" className="grid py-1">
        {!d ? (
          data.fault ? (
            <div className="px-4 py-2">
              <FaultNotice of={data} />
            </div>
          ) : (
            <p className="px-4 py-2 text-ui text-muted-foreground">{t('dashboard.readingSecrets')}</p>
          )
        ) : !secrets.length ? (
          <SideRow
            href="/secrets"
            lead={<RowTile icon={KeyRoundIcon} />}
            title={t('dashboard.noSecretsYet')}
            line={t('dashboard.noSecretsYetLine', { ref: '${{ secrets.NAME }}' })}
          />
        ) : (
          <>
            {changed.slice(0, 3).map((r) => (
              <SideRow
                key={`${r.target.type}:${r.target.id}`}
                href={`/apps/${r.target.id}`}
                lead={<RowTile icon={KeyRoundIcon} tone="warn" />}
                title={<span title={t('dashboard.deployToTakeIn')}>{t('dashboard.appRunsOldValues', { name: r.name })}</span>}
                line={t('dashboard.changedSinceDeploy', { n: r.names.length, names: r.names.slice(0, 3).join(', ') })}
              />
            ))}
            {changed.length > 3 ? (
              <SideRow
                href="/secrets"
                lead={<RowTile icon={KeyRoundIcon} tone="warn" />}
                title={t('dashboard.moreAppsRunOldValues', { n: changed.length - 3 })}
              />
            ) : null}
            {pending ? (
              <SideRow
                href="/secrets"
                lead={<RowTile icon={HourglassIcon} tone="warn" />}
                title={t('dashboard.secretChangesWait', { n: pending })}
                line={t('dashboard.secretChangesWaitIn', {
                  envs: envs
                    .filter((e) => e.pending)
                    .map((e) => e.name)
                    .join(', '),
                })}
              />
            ) : null}
            {unused ? (
              <SideRow
                href="/secrets"
                lead={<RowTile icon={KeyRoundIcon} />}
                title={t('dashboard.secretsUnused', { n: unused })}
                line={t('dashboard.secretsUnusedLine')}
              />
            ) : null}
            {calm ? (
              <p className="flex items-center gap-3 px-4 py-2.5 text-ui">
                <RowTile icon={CheckIcon} />
                {t('dashboard.secretsCurrent')}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Section>
  );
}

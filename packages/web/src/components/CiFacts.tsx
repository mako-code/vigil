/**
 * An app's "Deploys from CI" facts (its Overview's side column): the CI trust rules that name it, so whoever reads the
 * app sees which repository's jobs may deploy it with their own identity, from where, and when one last did. Not drawn
 * when no rule names the app. A protected app says that a CI deploy asks for approval like any other.
 */
import { cn } from '@/etro/lib/utils';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { read } from '../lib/api';
import { ago } from '../lib/format';
import { A } from '../lib/router';
import { useUser } from '../lib/store';
import { useRead } from '../lib/reads';
import { Section } from './page';
import { FaultNotice } from './FaultNotice';
import { t } from '../i18n';

export function CiFacts({ app }: { app: string }) {
  const facts = useRead(() => read('ListAppCiTrust', { app }), [app]);
  const admin = !!useUser()?.admin;
  if (facts.fault) return <FaultNotice of={facts} />;
  const rules = facts.value?.rules ?? [];
  if (!rules.length) return null;
  return (
    <Section
      title={t('citrust.deploysFromCi')}
      actions={
        admin ? (
          <A href="/settings/ci-trust" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
            {t('citrust.title')}
          </A>
        ) : undefined
      }
    >
      <ul className="grid gap-3 text-ui">
        {rules.map((r) => (
          <li key={r.id} className="grid gap-0.5">
            <span className="flex flex-wrap items-center gap-2 text-foreground">
              {r.repository} <span className="text-muted-foreground">{r.name}</span>
              {!r.enabled ? <Badge variant="outline">{t('citrust.off')}</Badge> : null}
            </span>
            <span className="text-meta text-muted-foreground">
              {[
                r.issuer === 'gitlab' ? t('citrust.gitlab') : t('citrust.github'),
                r.environments.length
                  ? t('citrust.factEnvironment', { names: r.environments.join(', ') })
                  : r.refs.length
                    ? r.refs.join(', ')
                    : t('citrust.anyRef'),
                r.access === 'View' ? t('citrust.accessView') : t('citrust.factDeploys'),
                r.values.length ? t('citrust.factValues', { n: r.values.length }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <span className="text-meta text-muted-foreground">
              {r.last_used_at ? t('citrust.factLast', { when: ago(r.last_used_at), who: r.last_used }) : t('citrust.factNever')}
            </span>
          </li>
        ))}
      </ul>
      {facts.value?.protected ? <p className="mt-3 text-ui text-warning-text">{t('citrust.factProtected')}</p> : null}
    </Section>
  );
}

/**
 * A secret's History tab: its versions in one environment (the address's `?env=`), newest first: the version, the
 * server or swarm it is on when it is one's own value, its digest (a plain value as typed), Current, who made it and
 * when. An older version is compared with the current one (the same value or not, from their digests on Core; the two
 * values only after a reveal, which Core records), and rolled back to (a new version that holds the old value: history
 * is never rewritten; in a protected environment it waits for approval). Roll back asks first.
 */
import { useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { ArrowRightIcon, CloseIcon, DiffIcon, EyeIcon, UndoIcon } from '@/etro/ui/icons';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { unlockSecrets } from '../../lib/secrets';
import {
  BASE,
  diffVersions,
  holds,
  listVersions,
  rollbackSecret,
  secretsTouched,
  type SecretEnv,
  type StoredSecret,
  type Version,
} from '../../lib/secret-api';
import { useRead } from '../../lib/reads';
import { setQuery, useQuery } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { ago, dateTime } from '../../lib/format';
import { useAsk } from '../../components/AskFirst';
import { FaultNotice } from '../../components/FaultNotice';
import { Section } from '../../components/page';
import { act, pendingToast } from './kit';
import { t } from '../../i18n';

const versionKey = (v: Pick<Version, 'target' | 'version'>) => `${v.target?.id ?? ''}:${v.version}`;

export function History(p: { s: StoredSecret; envs: SecretEnv[]; onChanged: () => void }) {
  const touched = useValue(secretsTouched);
  const readable = p.envs.filter((e) => p.s.access[e.slug]);
  const asked = useQuery().get('env');
  const env = asked && readable.some((e) => e.slug === asked) ? asked : (readable.find((e) => p.s.values[e.slug])?.slug ?? BASE);
  const versions = useRead(() => listVersions(p.s.id), [p.s.id, touched], { fallback: [] as Version[] });
  const here = (versions.value ?? []).filter((v) => v.env === env);
  const envOf = p.envs.find((e) => e.slug === env);
  const [comparing, setComparing] = useState<Version | null>(null);
  const { ask, Asking } = useAsk();
  const current = (v: Version) => here.find((x) => x.current && (x.target?.id ?? '') === (v.target?.id ?? ''));
  const mayWrite = holds(p.s.access[env], 'Manage');
  const pick = (slug: string) => {
    setComparing(null);
    setQuery({ env: slug });
  };
  const rollback = async (v: Version) => {
    const ok = await ask({
      title: t('secrets.rollBackTo', { v: v.version }),
      body: envOf?.protected
        ? t('secrets.rollBackProtectedLine', { env: envOf.name })
        : t('secrets.rollBackLine', { env: envOf?.name ?? env }),
      confirm: t('secrets.rollBack'),
    });
    if (!ok) return;
    const r = await act(() => rollbackSecret({ id: p.s.id, env, to_version: v.version, ...(v.target ? { target: v.target } : {}) }));
    if (!r) return;
    if (r.status === 'pending') pendingToast(envOf?.name ?? env);
    else toast.success(t('secrets.rolledBack', { v: v.version }), { timeout: 1800 });
    setComparing(null);
    versions.refetch();
    p.onChanged();
  };
  const to = comparing ? current(comparing) : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      {readable.length > 1 ? (
        <SegmentedControl
          aria-label={t('secrets.environment')}
          size="sm"
          value={env}
          onValueChange={(v) => pick(String(v))}
          className="w-fit max-w-full"
        >
          {readable.map((e) => (
            <SegmentedControlItem key={e.slug} value={e.slug} data-env={e.slug}>
              {e.name}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      ) : null}
      {comparing && to && envOf ? (
        <Compare key={versionKey(comparing)} s={p.s} env={envOf} from={comparing} to={to} onClose={() => setComparing(null)} />
      ) : null}
      <Section
        title={t('secrets.versionsIn', { env: envOf?.name ?? env })}
        actions={<span className="text-meta text-muted-foreground tabular-nums">{t('secrets.countVersion', { n: here.length })}</span>}
        flush
      >
        <FaultNotice of={versions} />
        {!here.length ? (
          <p className="px-5 py-4 text-ui text-muted-foreground">
            {versions.loading && !versions.value ? t('secrets.reading') : t('secrets.noVersionsHere')}
          </p>
        ) : (
          <ul role="list" aria-label={t('secrets.versions')} className="grid divide-y divide-border" data-versions="">
            {here.map((v) => (
              <li
                key={versionKey(v)}
                data-key={versionKey(v)}
                data-current={v.current ? '' : undefined}
                className="grid min-w-0 grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-5 py-2.5 sm:grid-cols-[3rem_minmax(0,1fr)_auto_auto]"
              >
                <span className="font-mono text-ui font-medium tabular-nums">v{v.version}</span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {v.target_name ? (
                    <span className="text-ui text-muted-foreground">{t('secrets.onTarget', { name: v.target_name })}</span>
                  ) : null}
                  {v.removed ? (
                    <span className="text-ui text-muted-foreground italic">{t('secrets.removedVersion')}</span>
                  ) : p.s.is_secret ? (
                    <code className="font-mono text-meta text-muted-foreground" title={t('secrets.digestLine')}>
                      {v.digest}
                    </code>
                  ) : (
                    <code className="min-w-0 truncate font-mono text-meta" title={v.value}>
                      {v.value || t('secrets.emptyValue')}
                    </code>
                  )}
                  {v.current ? <Badge variant="secondary">{t('secrets.current')}</Badge> : null}
                </span>
                <span className="col-start-2 text-meta text-muted-foreground sm:col-start-auto" title={dateTime(v.created_at)}>
                  {t('secrets.byAgo', { by: v.created_by, ago: ago(v.created_at) })}
                </span>
                <span className="col-start-2 flex flex-wrap items-center gap-1 sm:col-start-auto sm:justify-end">
                  {!v.current && current(v) ? (
                    <>
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-pressed={comparing ? versionKey(comparing) === versionKey(v) : false}
                        data-compare={v.version}
                        onClick={() => setComparing(comparing && versionKey(comparing) === versionKey(v) ? null : v)}
                      >
                        <DiffIcon aria-hidden="true" />
                        {t('secrets.compare')}
                      </Button>
                      {mayWrite ? (
                        <Button variant="ghost" size="xs" data-rollback={v.version} onClick={() => void rollback(v)}>
                          <UndoIcon aria-hidden="true" />
                          {t('secrets.rollBack')}
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Asking />
    </div>
  );
}

/** two versions side by side: the same value or not (digests); the values themselves after a reveal (recorded) */
function Compare(p: { s: StoredSecret; env: SecretEnv; from: Version; to: Version; onClose: () => void }) {
  const [values, setValues] = useState<{ from: string | null; to: string | null } | null>(null);
  const target = p.from.target;
  const diff = useRead(
    () => diffVersions({ id: p.s.id, env: p.env.slug, from: p.from.version, to: p.to.version, ...(target ? { target } : {}) }),
    [p.s.id, p.env.slug, p.from.version, p.to.version, target?.type, target?.id],
  );
  const show = async (el: HTMLElement) => {
    if (p.s.is_secret && !(await unlockSecrets(() => el))) return;
    const r = await act(() =>
      diffVersions({ id: p.s.id, env: p.env.slug, from: p.from.version, to: p.to.version, values: true, ...(target ? { target } : {}) }),
    );
    if (r?.values) setValues(r.values);
  };
  const mayShow = !p.s.is_secret || !!p.s.access[p.env.slug]?.reveal;
  const side = (v: Version, head: string, value: string | null | undefined) => (
    <div className="grid min-w-0 content-start gap-1">
      <span className="text-meta font-medium text-muted-foreground">{head}</span>
      <code className="font-mono text-meta">{v.removed ? t('secrets.removedVersion') : v.digest}</code>
      {values ? <code className="rounded-sm bg-muted px-1.5 py-1 font-mono text-meta break-all">{value ?? '—'}</code> : null}
    </div>
  );
  return (
    <Section
      title={t('secrets.compareTitle', { a: p.from.version, b: p.to.version })}
      actions={
        <Button variant="ghost" size="icon-sm" aria-label={t('secrets.close')} title={t('secrets.close')} onClick={p.onClose}>
          <CloseIcon aria-hidden="true" />
        </Button>
      }
    >
      <div className="grid min-w-0 gap-4" data-compare-view="">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-3">
          {side(p.from, `v${p.from.version}`, values?.from)}
          <ArrowRightIcon aria-hidden="true" className="mt-5 size-4 text-muted-foreground" />
          {side(p.to, t('secrets.currentV', { v: p.to.version }), values?.to)}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {diff.fault ? (
            <FaultNotice of={diff} inline />
          ) : (
            <span
              data-same={diff.value?.same ? '' : undefined}
              className={cn('text-ui font-medium', diff.value && !diff.value.same && 'text-warning-text')}
            >
              {!diff.value ? t('secrets.reading') : diff.value.same ? t('secrets.sameValue') : t('secrets.differentValue')}
            </span>
          )}
          {!values && mayShow ? (
            <Button variant="outline" size="sm" data-show-values="" onClick={(e) => void show(e.currentTarget)}>
              <EyeIcon aria-hidden="true" />
              {t('secrets.showBothValues')}
            </Button>
          ) : null}
        </div>
      </div>
    </Section>
  );
}

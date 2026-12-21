/**
 * Every version a build made, as a table: the version (a link to its run; "latest", where it runs, and the tags of
 * the last build under it), when, its size, how long it took, its commit (Etro's digest chip: read whole and copied),
 * who started it, and Deploy in its own column. With none yet: what the next build will be, and Build.
 */
import { Badge } from '@/etro/ui/badge';
import { DigestChip } from '@/etro/ui/digest-chip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { RocketIcon, TagIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { useList, type UpdateItem } from '../../lib/store';
import { A } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { ago, bytes, dateTime, duration, tick } from '../../lib/format';
import { Section } from '../../components/page';
import { Empty } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { BuildButton, VersionBadges } from './Overview';
import { DeployMenu } from './Deploy';
import { deploymentsOf, runningOn, useVersions, verText, type Build } from './model';
import { t } from '../../i18n';

const FLUSH = 'rounded-none border-0 bg-transparent';
const NONE = '—';

export function VersionsTab({ b, runs }: { b: Build; runs: UpdateItem[] }) {
  useValue(tick);
  const c = b.config;
  const done = runs.filter((u) => u.status === 'Complete').length;
  const versions = useVersions(b.id, done);
  const list = versions.value ?? [];
  const apps = deploymentsOf(useList('App'), b.id);
  const next = c.bump_version
    ? t('build.theNextBuildMakesMajor', { major: c.version.major, minor: c.version.minor, n: c.version.patch + 1 })
    : t('build.theNextBuildMakesVertext', { verText: verText(c.version) });
  // the last build's tags, each by its tag alone (the image's name is the header's): latest, 0.0.2, 0.0, 0, the commit
  const lastTags = [...new Set((b.info.built_tags ?? []).map((x) => x.slice(x.lastIndexOf(':') + 1)))];
  const lastVer = verText(b.info.built_version);

  if (versions.fault && !list.length) return <FaultNotice of={versions} />;
  if (!list.length && !versions.loading)
    return (
      <Empty
        icon={TagIcon}
        title={t('build.noVersionsYet')}
        line={t('build.eachBuildThatGoesWell', { next })}
        action={<BuildButton id={b.id} />}
        className="rounded-xl border border-border bg-card"
      />
    );
  return (
    <Section
      title={
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
          {t('build.versions')}
          <span className="text-ui font-normal text-muted-foreground">
            {list.length ? t('build.tNewestFirstNext', { t: t('count.version', { n: list.length }), next }) : t('build.readingTheVersions')}
          </span>
        </span>
      }
      flush
    >
      {list.length ? (
        <Table caption={t('build.theVersionsOfName', { name: b.name })} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="ps-5">{t('build.version')}</TableHead>
              <TableHead>{t('build.built')}</TableHead>
              <TableHead className="text-right">{t('build.size')}</TableHead>
              <TableHead className="text-right">{t('build.took')}</TableHead>
              <TableHead>{t('build.commit')}</TableHead>
              <TableHead>{t('build.by')}</TableHead>
              <TableHead className="pe-5">
                <span className="sr-only">{t('build.deploy')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((v, i) => {
              const ver = verText(v.version);
              const running = runningOn(apps, v.version);
              const tags = ver === lastVer ? lastTags : [];
              return (
                <TableRow key={ver} data-key={ver}>
                  <TableCell className="min-w-56 ps-5">
                    <span className={cn('flex min-w-0 gap-3', tags.length || running.length || i === 0 ? 'items-start' : 'items-center')}>
                      <RowTile icon={running.length ? RocketIcon : TagIcon} />
                      <span className="grid min-w-0 gap-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <A
                            href={`/activity/${v.run_id}`}
                            morph={false}
                            className="font-medium text-foreground tabular-nums hover:underline"
                          >
                            {ver}
                          </A>
                          <VersionBadges latest={i === 0} running={running} />
                        </span>
                        {tags.length ? (
                          <span className="flex min-w-0 flex-wrap gap-1" aria-label={t('build.tags')}>
                            {tags.map((x) => (
                              <Badge key={x} variant="secondary" className="font-mono">
                                {x}
                              </Badge>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums" title={dateTime(v.ts)}>
                    {ago(v.ts)}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{v.size ? bytes(v.size) : NONE}</TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {v.duration_ms ? duration(v.duration_ms) : NONE}
                  </TableCell>
                  <TableCell>{v.commit_hash ? <DigestChip value={v.commit_hash} kind={t('build.commitKind')} /> : NONE}</TableCell>
                  <TableCell className="whitespace-nowrap">{v.operator ?? NONE}</TableCell>
                  <TableCell className="pe-5 text-right">
                    <DeployMenu build={b.id} version={v.version} size="xs" />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
    </Section>
  );
}

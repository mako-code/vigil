/**
 * A server's volumes, as one table in a card: how many, how much space, how much of it nothing mounts; Remove unused
 * in its head (asked first, with how many go and how much space); which ones (all, in use, unused, kept in the address
 * as `?state=`) and a search by name in its bar. Each row: the volume's name (an anonymous one by the start of its id),
 * its driver, its size beside the largest, whether a container mounts it; the row opens the volume's page and grows into
 * its header; Delete under the pointer (asked first, naming it; waiting with its reason while a container mounts it).
 * In use first, then the named ones, then the anonymous, the largest first within each.
 */
import { useMemo, useState } from 'react';
import type { VolumeListItem } from '@vigil/shared';
import { AnimatedNumber } from '@/etro/ui/animated-number';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { HardDriveIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { setQuery, useQuery } from '../../lib/router';
import { bytes } from '../../lib/format';
import { Section } from '../../components/page';
import { waitForRun } from '../../components/run';
import { useAsk } from '../../components/AskFirst';
import { FaultNotice } from '../../components/FaultNotice';
import { ActIcon, MonoCell, NameCell, RowActs, TableNote } from '../fleet-ui';
import { stableList } from '../stable';
import { RemoveUnused, type ServerCan, type ServerRecord } from './shared';
import { locale, t } from '../../i18n';

const FILTERS = ['all', 'used', 'unused'] as const;
type Filter = (typeof FILTERS)[number];
const anon = (v: VolumeListItem) => /^[0-9a-f]{64}$/.test(v.name);
/** in use first, then the named ones, then the anonymous */
const rank = (v: VolumeListItem) => (v.in_use ? 0 : anon(v) ? 2 : 1);
const order = (a: VolumeListItem, b: VolumeListItem) => rank(a) - rank(b) || (b.size ?? 0) - (a.size ?? 0) || a.name.localeCompare(b.name);
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = cn('rounded-none border-0 bg-transparent');
/** rows shown at once, as the Containers tab pages them; Show more brings the next as many */
const PAGE = 50;
/** the morph key a volume's row and its page's header share */
const volumeKey = (server: string, name: string) => `vol:${server}:${name}`;

export function ServerVolumes({ server }: { server: ServerRecord; can: ServerCan }) {
  const changed = useValue(store.containersTick);
  const list = useRead(() => read('ListVolumes', { server: server.id, sizes: true }), [server.id], { refreshTick: changed });
  const keep = useMemo(() => stableList((v: VolumeListItem) => v.name), []);
  const volumes = keep(list.value);
  const [q, setQ] = useState('');
  const asked = useQuery().get('state');
  const filter: Filter = FILTERS.includes(asked as Filter) ? (asked as Filter) : 'all';
  const pick = (f: Filter) => setQuery({ state: f === 'all' ? null : f });
  const { ask, Asking } = useAsk();

  const all = volumes ?? [];
  const unused = all.filter((v) => !v.in_use);
  const unusedBytes = bytes(unused.reduce((n, v) => n + (v.size ?? 0), 0));
  const it = q.trim().toLowerCase();
  const shown = all
    .filter((v) => (filter === 'all' || (filter === 'used' ? v.in_use : !v.in_use)) && (!it || v.name.toLowerCase().includes(it)))
    .sort(order);
  const biggest = Math.max(1, ...all.map((v) => v.size ?? 0));
  const reread = () => list.refetch();
  // how many rows are drawn: the first page again whenever the filter or the search changes
  const [more, setMore] = useState({ of: '', n: PAGE });
  const asNow = `${filter}\n${it}`;
  const upTo = more.of === asNow ? more.n : PAGE;
  const facts = volumes
    ? [
        t('count.volume', { n: all.length }),
        bytes(all.reduce((n, v) => n + (v.size ?? 0), 0)),
        ...(unused.length ? [t('server.unusedBytes', { n: unused.length, bytes: unusedBytes })] : []),
      ].join(' · ')
    : undefined;

  const chip = (f: Filter, label: string, n: number) => (
    <SegmentedControlItem value={f}>
      {label}
      <AnimatedNumber value={n} locales={locale()} className="text-muted-foreground" />
    </SegmentedControlItem>
  );

  return (
    <>
      <Section title={t('server.volumes')} description={facts} flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3" data-filter-bar="">
          {volumes && all.length ? (
            <>
              <SearchInput
                size="sm"
                shortcut={null}
                className="w-full max-w-64"
                aria-label={t('server.findAVolume')}
                placeholder={t('server.findAVolume')}
                value={q}
                onValueChange={(v) => setQ(String(v))}
              />
              {it ? (
                <span className="text-ui text-muted-foreground tabular-nums" role="status">
                  {t('count.volume', { n: shown.length })}
                </span>
              ) : null}
              <SegmentedControl size="sm" aria-label={t('server.whichVolumes')} value={filter} onValueChange={(v) => pick(v as Filter)}>
                {chip('all', t('server.all'), all.length)}
                {chip('used', t('server.inUse'), all.length - unused.length)}
                {chip('unused', t('server.unused'), unused.length)}
              </SegmentedControl>
            </>
          ) : null}
          <span className="ms-auto flex flex-wrap items-center gap-2">
            {unused.length ? (
              <RemoveUnused
                name="PruneVolumes"
                server={server}
                title={t('server.removeUnusedcountOtherUnusedVolumes', { unusedCount: unused.length, name: server.name })}
                body={t('server.tNoContainerMountsGo', { n: unused.length, bytes: unusedBytes })}
                onDone={reread}
                className="-me-2"
              />
            ) : null}
          </span>
        </div>
        <FaultNotice of={list} />
        {volumes ? (
          shown.length ? (
            <>
              <Table caption={t('server.volumes')} containerClassName={FLUSH}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="ps-4">{t('server.name')}</TableHead>
                    <TableHead>{t('server.driver')}</TableHead>
                    <TableHead className="text-right">{t('server.size')}</TableHead>
                    <TableHead>{t('parts.state')}</TableHead>
                    <TableHead className="pe-4">
                      <span className="sr-only">{t('volume.volumeActions')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.slice(0, upTo).map((v) => (
                    <TableRow key={v.name} className="relative" data-morph-key={volumeKey(server.id, v.name)}>
                      <TableCell className="max-w-[28rem] ps-4">
                        <NameCell
                          href={`/volumes/${server.id}/${encodeURIComponent(v.name)}`}
                          morph
                          title={anon(v) ? v.name : undefined}
                          lead={
                            <span
                              className={cn(
                                'grid size-7 place-items-center rounded-md',
                                v.in_use ? 'bg-muted text-foreground' : 'bg-muted/50 text-muted-foreground',
                              )}
                            >
                              <HardDriveIcon aria-hidden="true" className="size-3.5" />
                            </span>
                          }
                          name={anon(v) ? t('server.anonymousSlice', { slice: v.name.slice(0, 12) }) : v.name}
                          sub={anon(v) ? t('server.noNameMadeForOne') : undefined}
                        />
                      </TableCell>
                      <TableCell className="max-w-[8rem]">
                        <MonoCell>{v.driver}</MonoCell>
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="inline-flex items-center justify-end gap-3">
                          <span aria-hidden="true" className="hidden h-1 w-24 overflow-hidden rounded-full bg-muted md:block">
                            <span
                              className="block h-full rounded-full bg-mark/70"
                              style={{ width: `${Math.max(2, ((v.size ?? 0) / biggest) * 100)}%` }}
                            />
                          </span>
                          <span className="min-w-16 tabular-nums">{v.size !== undefined && v.size >= 0 ? bytes(v.size) : '—'}</span>
                        </span>
                      </TableCell>
                      <TableCell className={cn('whitespace-nowrap', !v.in_use && 'text-muted-foreground')}>
                        {v.in_use ? t('server.inUse') : t('server.unused')}
                      </TableCell>
                      <TableCell className="pe-4">
                        <RowActs>
                          <ActIcon
                            name="DeleteVolume"
                            params={{ server: server.id, volume: v.name }}
                            label={t('server.deleteName', { name: v.name })}
                            icon={TrashIcon}
                            size="xs"
                            disabled={v.in_use}
                            why={t('server.nameIsMountedStopWhat', { name: v.name })}
                            confirm={() =>
                              ask({
                                title: t('server.deleteTheVolumeName', { name: v.name }),
                                body: t('server.itsDataGoesWithIt'),
                                confirm: t('server.deleteVolume'),
                                danger: true,
                              })
                            }
                            onStarted={(u) => void waitForRun(u.id).then(reread, reread)}
                          />
                        </RowActs>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {shown.length > upTo ? (
                <div className="flex justify-center border-t border-border p-2">
                  <Button variant="ghost" size="sm" onClick={() => setMore({ of: asNow, n: upTo + PAGE })}>
                    {t('server.showNMore', { n: Math.min(PAGE, shown.length - upTo) })}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <TableNote icon={HardDriveIcon}>{all.length ? t('volume.noVolumeMatches') : t('server.noVolumesOnThisServer')}</TableNote>
          )
        ) : list.fault ? null : (
          <TableNote>
            <span role="status">{t('server.readingTheVolumes')}</span>
          </TableNote>
        )}
      </Section>
      <Asking />
    </>
  );
}

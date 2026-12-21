/**
 * A server's images, as one table in a card: how many, how much space, how much of it nothing uses; Remove unused and
 * Pull image in its head; which ones (all, in use, unused, with critical or high findings, kept in the address as
 * `?state=`) and a search over tags and ids in its bar. Each row: the image's tags (or its id when it has none), when it
 * was made, its size beside the biggest, how many containers use it, its latest scan; under the pointer Scan, Add a tag
 * (TagImage, Manage) and Delete (not while a container uses it). A row's name opens what Docker says about the image, its
 * scan opens the same on its vulnerabilities (images-inspect). Pull opens a dialog with the pull's own output
 * (images-pull).
 */
import { useMemo, useState } from 'react';
import type { ImageListItem } from '@vigil/shared';
import { AnimatedNumber } from '@/etro/ui/animated-number';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { DownloadIcon, LayersIcon, ScanIcon, TagIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { setQuery, useQuery } from '../../lib/router';
import { useLacksExecute } from '../../lib/access';
import { ago, bytes, short } from '../../lib/format';
import { Section } from '../../components/page';
import { waitForRun } from '../../components/run';
import { FaultNotice } from '../../components/FaultNotice';
import { ImageNameDialog } from '../../components/ImageNameDialog';
import { ScanSummary, type ImageScan } from '../../components/ScanResults';
import { ActIcon, NameCell, RowActs, TableNote } from '../fleet-ui';
import { stableList } from '../stable';
import { RemoveUnused, type ServerCan, type ServerRecord } from './shared';
import { PullDialog } from './images-pull';
import { ImageInspect, imageName, imageRef } from './images-inspect';
import { locale, t } from '../../i18n';

/**
 * The latest scan of an image: the one of this very image (by id), else the latest of a tag it carries, which was of
 * an earlier image under that tag (`earlier`).
 */
function scanOf(scans: ImageScan[] | undefined, i: ImageListItem): (ImageScan & { earlier?: boolean }) | undefined {
  const own = scans?.find((s) => s.image_id === i.id);
  if (own) return own;
  const tagged = scans?.find((s) => i.tags.includes(s.image));
  return tagged ? { ...tagged, earlier: true } : undefined;
}

const FILTERS = ['all', 'used', 'unused', 'findings'] as const;
type Filter = (typeof FILTERS)[number];

/** newest first, ties by id: the engine's own order of images made in the same second changes between reads */
const byAge = (a: ImageListItem, b: ImageListItem) => b.created - a.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = cn('rounded-none border-0 bg-transparent');
/** rows shown at once, as the Containers tab pages them; Show more brings the next as many */
const PAGE = 50;

export function ServerImages({ server, can }: { server: ServerRecord; can: ServerCan }) {
  const changed = useValue(store.containersTick);
  const list = useRead(() => read('ListImages', { server: server.id }), [server.id], { refreshTick: changed });
  // the latest scan of each image here, in one read; again after a scan ends
  const scans = useRead(() => read('ListImageScans', { server: server.id }), [server.id], { fallback: [] });
  const keep = useMemo(() => stableList((i: ImageListItem) => i.id), []);
  const images = useMemo(() => {
    const xs = keep(list.value);
    return xs ? [...xs].sort(byAge) : undefined;
  }, [keep, list.value]);
  const [pulling, setPulling] = useState(false);
  const [open, setOpen] = useState<{ image: ImageListItem; view?: string } | null>(null);
  const [tagging, setTagging] = useState<ImageListItem | null>(null);
  const lacks = useLacksExecute();
  const [q, setQ] = useState('');
  const asked = useQuery().get('state');
  const filter: Filter = FILTERS.includes(asked as Filter) ? (asked as Filter) : 'all';
  const pick = (f: Filter) => setQuery({ state: f === 'all' ? null : f });

  const all = images ?? [];
  const unused = all.filter((i) => !i.in_use);
  const unusedBytes = bytes(unused.reduce((a, i) => a + i.size, 0));
  const risky = (i: ImageListItem) => {
    const s = scanOf(scans.value, i);
    return !!s && (s.counts.CRITICAL > 0 || s.counts.HIGH > 0);
  };
  const riskyCount = all.filter(risky).length;
  const it = q.trim().toLowerCase();
  const shown = all.filter(
    (i) =>
      (filter === 'all' || (filter === 'used' ? i.in_use : filter === 'unused' ? !i.in_use : risky(i))) &&
      (!it || `${i.tags.join(' ')} ${i.id}`.toLowerCase().includes(it)),
  );
  const biggest = Math.max(1, ...all.map((i) => i.size));
  const reread = () => list.refetch();
  // how many rows are drawn: the first page again whenever the filter or the search changes
  const [more, setMore] = useState({ of: '', n: PAGE });
  const asNow = `${filter}\n${it}`;
  const upTo = more.of === asNow ? more.n : PAGE;

  const facts = images
    ? [
        t('count.image', { n: all.length }),
        bytes(all.reduce((a, i) => a + i.size, 0)),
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
      <Section title={t('server.images')} description={facts} flush>
        {/* the card's bar: the search, which images, then what acts on them (on a phone it wraps under the facts) */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3" data-filter-bar="">
          {images ? (
            <>
              <SearchInput
                size="sm"
                shortcut={null}
                className="w-full max-w-64"
                aria-label={t('server.findAnImage')}
                placeholder={t('server.findAnImage')}
                value={q}
                onValueChange={(v) => setQ(String(v))}
              />
              {it ? (
                <span className="text-ui text-muted-foreground tabular-nums" role="status">
                  {t('count.image', { n: shown.length })}
                </span>
              ) : null}
              <SegmentedControl size="sm" aria-label={t('server.whichImages')} value={filter} onValueChange={(v) => pick(v as Filter)}>
                {chip('all', t('server.all'), all.length)}
                {chip('used', t('server.inUse'), all.length - unused.length)}
                {chip('unused', t('server.unused'), unused.length)}
                {riskyCount || filter === 'findings' ? chip('findings', t('server.criticalOrHigh'), riskyCount) : null}
              </SegmentedControl>
            </>
          ) : null}
          <span className="ms-auto flex flex-wrap items-center gap-2">
            {unused.length ? (
              <RemoveUnused
                name="PruneImages"
                server={server}
                title={t('server.removeUnusedcountOtherUnusedImages', { unusedCount: unused.length, name: server.name })}
                body={t('server.tNoContainerUsesStopped', { n: unused.length, bytes: unusedBytes })}
                onDone={reread}
              />
            ) : null}
            {/* PullImage has no level of its own in Core's EXECUTIONS: it needs what every run needs, Operate */}
            {can.execute ? (
              <Button variant="outline" size="sm" onClick={() => setPulling(true)}>
                <DownloadIcon aria-hidden="true" />
                {t('server.pullImage')}
              </Button>
            ) : null}
          </span>
        </div>
        <FaultNotice of={list} />
        {images ? (
          <>
            {shown.length ? (
              <>
                <Table caption={t('server.images')} containerClassName={FLUSH}>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="ps-4">{t('server.image2')}</TableHead>
                      <TableHead className="text-right">{t('server.size')}</TableHead>
                      <TableHead>{t('server.usedBy')}</TableHead>
                      <TableHead>{t('server.vulnerabilities')}</TableHead>
                      <TableHead className="pe-4">
                        <span className="sr-only">{t('server.imageActions')}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.slice(0, upTo).map((i) => {
                      const s = scanOf(scans.value, i);
                      const name = imageName(i);
                      const id = short(i.id, 12);
                      // what the row shows as its name: every tag, or that it has none; what opens it is named with the same words
                      const shownName = i.tags.length ? i.tags.join(', ') : t('server.untaggedShort', { short: id });
                      return (
                        <TableRow key={i.id} className="relative">
                          <TableCell className="max-w-[28rem] ps-4">
                            <NameCell
                              lead={
                                <span
                                  className={cn(
                                    'grid size-7 place-items-center rounded-md',
                                    risky(i)
                                      ? 'bg-warning/14 text-warning-text'
                                      : i.in_use
                                        ? 'bg-muted text-foreground'
                                        : 'bg-muted/50 text-muted-foreground',
                                  )}
                                >
                                  <LayersIcon aria-hidden="true" className="size-3.5" />
                                </span>
                              }
                              name={<span className="font-mono">{shownName}</span>}
                              title={i.tags.length ? i.tags.join(', ') : undefined}
                              sub={t('server.shortMadeAgo', { short: id, ago: ago(i.created) })}
                              onOpen={() => setOpen({ image: i })}
                              openLabel={
                                !i.tags.length
                                  ? shownName
                                  : can.inspect
                                    ? t('server.inspectName', { name: shownName })
                                    : t('server.layersOfImagename', { imageName: shownName })
                              }
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            <span className="inline-flex items-center justify-end gap-3">
                              <span aria-hidden="true" className="hidden h-1 w-24 overflow-hidden rounded-full bg-muted md:block">
                                <span
                                  className="block h-full rounded-full bg-mark/70"
                                  style={{ width: `${Math.max(2, (i.size / biggest) * 100)}%` }}
                                />
                              </span>
                              <span className="min-w-16 tabular-nums">{bytes(i.size)}</span>
                            </span>
                          </TableCell>
                          <TableCell className={cn('whitespace-nowrap', !i.in_use && 'text-muted-foreground')}>
                            {i.in_use ? t('server.usedByInUseOther', { in_use: i.in_use }) : t('server.usedByNothing')}
                          </TableCell>
                          <TableCell>
                            {s ? (
                              <button
                                type="button"
                                className="relative z-[1] inline-flex flex-wrap items-center gap-1.5 rounded-sm text-left hover:opacity-80 focus-visible:focus-ring"
                                aria-label={t('server.vulnerabilitiesInImagename', { imageName: name })}
                                onClick={() => setOpen({ image: i, view: 'scan' })}
                                title={
                                  s.earlier
                                    ? t('server.aScanOfAnEarlier', { image: s.image, ago: ago(s.ts) })
                                    : t('server.scannedAgo', { ago: ago(s.ts) })
                                }
                              >
                                <ScanSummary scan={s} />
                                {s.earlier ? <span className="text-meta text-muted-foreground">{t('server.earlierImage')}</span> : null}
                              </button>
                            ) : (
                              <span className="text-muted-foreground">{scans.loading && !scans.value ? '' : t('server.notScanned')}</span>
                            )}
                          </TableCell>
                          <TableCell className="pe-4">
                            <RowActs>
                              <ActIcon
                                name="ScanImage"
                                params={{ server: server.id, image: imageRef(i) }}
                                label={
                                  s ? t('server.scanImagenameAgain', { imageName: name }) : t('server.scanImagename', { imageName: name })
                                }
                                icon={ScanIcon}
                                size="xs"
                                onStarted={(u) => void waitForRun(u.id).then(scans.refetch, scans.refetch)}
                              />
                              {/* Add a tag opens a dialog: its level (Manage) is TagImage's, from Core's EXECUTIONS */}
                              {lacks('TagImage', { server: server.id, image: i.id, target: '' }) ? null : (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={t('server.addATagToImagename', { imageName: name })}
                                  title={t('server.addATagToImagename', { imageName: name })}
                                  onClick={() => setTagging(i)}
                                >
                                  <TagIcon aria-hidden="true" />
                                </Button>
                              )}
                              <ActIcon
                                name="DeleteImage"
                                params={{ server: server.id, image: i.id }}
                                label={t('server.deleteImagename', { imageName: name })}
                                icon={TrashIcon}
                                size="xs"
                                disabled={i.in_use > 0}
                                why={t('server.imagenameIsInUse', { imageName: name })}
                                onStarted={(u) => void waitForRun(u.id).then(reread, () => {})}
                              />
                            </RowActs>
                          </TableCell>
                        </TableRow>
                      );
                    })}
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
              <TableNote icon={LayersIcon}>
                {all.length ? t('server.noImageMatches') : t('server.noImagesOnNameYet', { name: server.name })}
              </TableNote>
            )}
          </>
        ) : list.fault ? null : (
          <TableNote>
            <span role="status">{t('server.readingTheImages')}</span>
          </TableNote>
        )}
      </Section>
      <PullDialog open={pulling} onClose={() => setPulling(false)} server={server} onPulled={reread} />
      <ImageInspect
        server={server}
        can={can}
        image={open?.image ?? null}
        view={open?.view}
        scan={open ? scanOf(scans.value, open.image) : undefined}
        onScanned={scans.refetch}
        onClose={() => setOpen(null)}
      />
      <ImageNameDialog
        open={!!tagging}
        onClose={() => setTagging(null)}
        title={t('server.addATag')}
        description={t('server.anotherNameForImagenameOn', {
          imageName: tagging ? imageName(tagging) : t('server.theImage'),
          name: server.name,
        })}
        exec="TagImage"
        params={{ server: server.id, image: tagging?.id ?? '' }}
        initial={tagging?.tags[0] ?? ''}
        label={t('server.addTag')}
        working={t('work.tagging')}
        done={t('work.tagged')}
        onDone={reread}
      />
    </>
  );
}

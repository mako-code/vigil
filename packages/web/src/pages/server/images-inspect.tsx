/**
 * What Docker says about an image on a server, in the inspect dialog: its Summary (InspectImage, with the Inspect
 * specific: what it runs, its platform, ports, labels, digests), its Layers (ListImageHistory: the commands that made
 * it, each with its size), its Vulnerabilities (the latest scan, components/ScanResults) and Everything (the inspect's
 * JSON). The scan in a row opens it on Vulnerabilities.
 */
import type { ImageHistoryItem, ImageInspection, ImageListItem } from '@vigil/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { ago, bytes, dateTime, short } from '../../lib/format';
import { InspectDialog, KeyChips, whenWords } from '../../components/InspectDialog';
import { ScanResults, type ImageScan } from '../../components/ScanResults';
import { Mono } from '../../components/app-parts';
import { FactList } from '../fleet-ui';
import type { ServerCan, ServerRecord } from './shared';
import { t } from '../../i18n';

/** how a row names an image: its first tag, else its id */
export const imageName = (i: ImageListItem) => (i.tags.length ? i.tags[0]! : short(i.id, 12));
/** how an image is named to Core: its first tag, else its id (the scan, its results and the inspect all use this) */
export const imageRef = (i: ImageListItem) => i.tags[0] ?? i.id;

type Read = { inspect: ImageInspection | null; history: ImageHistoryItem[] };

/** a layer's command as a Dockerfile says it: `/bin/sh -c #(nop) CMD …` → `CMD …`, `/bin/sh -c apk add` → `RUN apk add` */
const layerWords = (by: string) => by.replace(/^\/bin\/sh -c #\(nop\)\s*/, '').replace(/^\/bin\/sh -c /, 'RUN ') || '—';

function Summary({ v }: { v: ImageInspection }) {
  const c = v.Config ?? {};
  const digest = v.RepoDigests?.[0];
  return (
    <FactList
      rows={[
        [t('server.id'), <Mono copy={v.Id}>{short(v.Id, 12)}</Mono>],
        [t('server.platform'), [v.Os, v.Architecture, v.Variant].filter(Boolean).join(' / ')],
        [t('server.made'), whenWords(v.Created ? Date.parse(v.Created) : undefined)],
        [t('server.size'), bytes(v.Size)],
        [t('container.command'), <Mono>{[...(c.Entrypoint ?? []), ...(c.Cmd ?? [])].join(' ') || '—'}</Mono>],
        [t('server.workingDirectory'), c.WorkingDir ? <Mono>{c.WorkingDir}</Mono> : undefined],
        [t('server.user'), c.User || undefined],
        [t('server.ports'), Object.keys(c.ExposedPorts ?? {}).join(', ') || t('server.noneExposed')],
        [t('server.volumes'), Object.keys(c.Volumes ?? {}).join(', ') || undefined],
        [t('server.variables'), t('count.variable', { n: (c.Env ?? []).length })],
        [t('server.digests'), digest ? <Mono copy={digest}>{short(digest.split('@')[1], 19)}</Mono> : t('server.builtHereNoDigest')],
        [t('server.tags'), (v.RepoTags ?? []).join(', ') || t('server.none')],
        [
          t('server.labels'),
          <span className="flex min-w-0">
            {/* a long label truncates in the dialog, never widens it */}
            <KeyChips map={c.Labels} />
          </span>,
        ],
      ]}
    />
  );
}

function Layers({ history }: { history: ImageHistoryItem[] }) {
  return (
    <Table caption={t('server.layers')} containerClassName="max-h-[460px]">
      <TableHeader>
        <TableRow>
          <TableHead>{t('server.madeBy')}</TableHead>
          <TableHead className="text-right">{t('server.size')}</TableHead>
          <TableHead className="text-right">{t('server.when')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {history.map((h, i) => (
          <TableRow key={`${i}:${h.id}`} className={cn(!h.size && 'text-muted-foreground')}>
            <TableCell className="max-w-[28rem]">
              <span className="block truncate font-mono text-meta" title={h.created_by}>
                {layerWords(h.created_by)}
              </span>
            </TableCell>
            <TableCell className="text-right whitespace-nowrap tabular-nums">{h.size ? bytes(h.size) : '0'}</TableCell>
            <TableCell className="text-right whitespace-nowrap text-muted-foreground" title={dateTime(h.created)}>
              {ago(h.created)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function ImageInspect(p: {
  server: ServerRecord;
  can: ServerCan;
  /** the image shown (null: closed) */
  image: ImageListItem | null;
  /** the view it opens on (`scan`: Vulnerabilities) */
  view?: string;
  /** its latest scan, as its row shows it */
  scan?: ImageScan;
  onScanned: () => void;
  onClose: () => void;
}) {
  const ref = p.image ? imageRef(p.image) : '';
  return (
    <InspectDialog<Read>
      open={!!p.image}
      onClose={p.onClose}
      view={p.view}
      title={p.image ? imageName(p.image) : ''}
      description={
        p.image
          ? t('server.shortBytesOnName', { short: short(p.image.id, 12), bytes: bytes(p.image.size), name: p.server.name })
          : undefined
      }
      reload={ref}
      load={async () => {
        const [inspect, history] = await Promise.all([
          p.can.inspect ? read('InspectImage', { server: p.server.id, image: ref }) : Promise.resolve(null),
          read('ListImageHistory', { server: p.server.id, image: ref }),
        ]);
        return { inspect, history };
      }}
      views={[
        ...(p.can.inspect ? [{ id: 'summary', label: t('server.summary'), render: (v: Read) => <Summary v={v.inspect!} /> }] : []),
        { id: 'layers', label: t('server.layers'), count: undefined, render: (v: Read) => <Layers history={v.history} /> },
        {
          id: 'scan',
          label: t('server.vulnerabilities'),
          count: p.scan?.total || undefined,
          // the scan the row shows, by the reference it was made with (an image with several tags may have been scanned
          // under any of them); else the image's first tag
          render: () => (
            <ScanResults server={p.server.id} image={p.scan?.image ?? ref} canScan={p.can.execute} onScanned={p.onScanned} untitled />
          ),
        },
      ]}
      raw={p.can.inspect ? (v: Read) => v.inspect : undefined}
    />
  );
}

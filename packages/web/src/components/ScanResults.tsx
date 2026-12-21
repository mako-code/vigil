/**
 * An image's vulnerability scan (Trivy, run on its server): the count per severity (each a filter), the findings most
 * severe first with what fixes them, a search over ids and packages, the export, and the scan button:
 *
 *   <ScanResults server={server.id} image="nginx:1.27" />
 *
 * Scanning needs Operate on the server; reading the results, View.
 */
import { useState } from 'react';
import { DownloadIcon, ScanIcon } from '@/etro/ui/icons';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Toggle } from '@/etro/ui/toggle';
import { SearchInput } from '@/etro/ui/search-input';
import { StatusMark } from '@/etro/ui/status-mark';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { ago } from '../lib/format';
import { ExecButton, waitForRun } from './run';
import { Section } from './page';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './Table';
import { Empty } from './app-parts';
import { FaultNotice } from './FaultNotice';
import { locale, t } from '../i18n';

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
const SEVERITIES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const word = (s: Severity) =>
  s === 'CRITICAL'
    ? t('parts.sevCritical')
    : s === 'HIGH'
      ? t('parts.sevHigh')
      : s === 'MEDIUM'
        ? t('parts.sevMedium')
        : s === 'LOW'
          ? t('parts.sevLow')
          : t('parts.sevUnknown');
/** red is a failure that needs fixing now, amber needs the person; the rest stay ink */
const BADGE: Record<Severity, 'destructive' | 'warning' | 'outline'> = {
  CRITICAL: 'destructive',
  HIGH: 'warning',
  MEDIUM: 'outline',
  LOW: 'outline',
  UNKNOWN: 'outline',
};

interface Finding {
  id: string;
  pkg: string;
  installed: string;
  fixed?: string;
  severity: Severity;
  title?: string;
  url?: string;
  target?: string;
  /** on CISA's list of known exploited vulnerabilities */
  kev?: boolean;
}
export interface ImageScan {
  id: string;
  server_id: string;
  server_name?: string;
  image: string;
  image_id?: string;
  ts: number;
  operator?: string;
  counts: Record<Severity, number>;
  total: number;
  scanner: string;
  scanner_version?: string;
  db_updated_at?: string;
  os?: string;
  truncated: boolean;
  findings?: Finding[];
}

const n = (x: number | undefined) => (x ?? 0).toLocaleString(locale());

export function ScanResults(p: {
  server: string;
  image: string;
  canScan?: boolean;
  /** a scan started here has finished (the caller's own list of scans reads again) */
  onScanned?: () => void;
  /** leave out the section's title (where a tab already says it) */
  untitled?: boolean;
  /** the section's title (Vulnerabilities) */
  title?: string;
}) {
  const scan = useRead(() => read('GetImageScan', { server: p.server, image: p.image }), [p.server, p.image]);
  const [q, setQ] = useState('');
  const [sev, setSev] = useState<Severity[]>([]);
  const [fixable, setFixable] = useState(false);
  const s = scan.value;
  const all = s?.findings ?? [];
  const it = q.trim().toLowerCase();
  const rows = all.filter(
    (f) =>
      (!sev.length || sev.includes(f.severity)) &&
      (!fixable || !!f.fixed) &&
      (!it || f.id.toLowerCase().includes(it) || f.pkg.toLowerCase().includes(it) || (f.title ?? '').toLowerCase().includes(it)),
  );
  const fixableCount = all.filter((f) => f.fixed).length;
  const kevCount = all.filter((f) => f.kev).length;
  const toggle = (x: Severity) => setSev((xs) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]));

  // the findings as CSV, most severe first (Core writes it: the same order and the same rows for everyone)
  const exportCsv = async () => {
    const r = await read('ExportImageScanCsv', { id: s!.id });
    const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = r.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2_000);
  };

  const actions = (
    <>
      {s?.total ? (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void exportCsv().catch((e) => toast.error(t('parts.theExportDidNotWork'), { description: (e as Error).message }))}
        >
          <DownloadIcon aria-hidden="true" />
          {t('parts.exportCsv')}
        </Button>
      ) : null}
      {p.canScan !== false ? (
        <ExecButton
          name="ScanImage"
          params={{ server: p.server, image: p.image }}
          label={s ? t('parts.scanAgain') : t('parts.scan')}
          icon={<ScanIcon aria-hidden="true" />}
          size="xs"
          onStarted={(u) => {
            const after = () => {
              scan.refetch();
              p.onScanned?.();
            };
            void waitForRun(u.id).then(after, after);
          }}
        />
      ) : null}
    </>
  );

  const when = s ? (
    <span>
      {t('parts.scanned')} {ago(s.ts)}
      {s.scanner_version ? ` ${t('parts.scannerScannerVersion', { scanner_version: s.scanner_version })}` : ''}
      {s.db_updated_at
        ? ` ${t('parts.databaseOf')} ${new Date(s.db_updated_at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}`
        : ''}
    </span>
  ) : undefined;

  const body = scan.fault ? (
    <FaultNotice of={scan} />
  ) : !s ? (
    scan.loading ? null : (
      <Empty icon={ScanIcon} title={t('parts.notScannedYet')} line={t('parts.theScanChecksThePackages', { image: p.image })} />
    )
  ) : (
    <div className="grid gap-4">
      <div role="group" aria-label={t('parts.findingsBySeverity')} className="grid grid-cols-5 gap-2">
        {SEVERITIES.map((x) => (
          <Toggle
            key={x}
            variant="outline"
            pressed={sev.includes(x)}
            disabled={!s.counts[x]}
            onPressedChange={() => toggle(x)}
            className="h-auto flex-col items-start gap-0.5 px-3 py-2"
          >
            <span
              className={cn(
                'text-title tabular-nums',
                s.counts[x] && x === 'CRITICAL'
                  ? 'text-destructive-text'
                  : s.counts[x] && x === 'HIGH'
                    ? 'text-warning-text'
                    : 'text-foreground',
              )}
            >
              {n(s.counts[x])}
            </span>
            <span className="text-meta text-muted-foreground">{word(x)}</span>
          </Toggle>
        ))}
      </div>
      {!s.total ? (
        <p className="flex items-center gap-2 text-ui">
          <StatusMark status="success" labels={{ success: t('parts.noKnownVulnerabilities') }} showLabel={false} />
          <span>{t('parts.noKnownVulnsIn', { image: s.image, os: s.os || 'none' })}</span>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              size="sm"
              shortcut={null}
              className="min-w-48 flex-1"
              value={q}
              onValueChange={(v) => setQ(String(v))}
              onClear={() => setQ('')}
              placeholder={t('parts.searchByIdPackageOr')}
              aria-label={t('parts.searchByIdPackageOr')}
            />
            {q || sev.length || fixable ? (
              <span className="text-meta text-muted-foreground tabular-nums">{t('count.finding', { n: rows.length })}</span>
            ) : null}
            <Toggle
              variant="outline"
              size="sm"
              pressed={fixable}
              disabled={!fixableCount}
              onPressedChange={setFixable}
              title={t('parts.onlyTheFindingsANewer')}
            >
              {t('parts.fixableOnly')}
              <span className="text-muted-foreground tabular-nums">{n(fixableCount)}</span>
            </Toggle>
          </div>
          <div>
            {/* Etro's table, flush with the section it stands in (the section is its edge and its ground) */}
            <Table
              caption={t('parts.vulnerabilitiesInImage', { image: s.image })}
              containerClassName="rounded-none border-0 bg-transparent"
              className="min-w-[40rem]"
            >
              <TableHeader>
                <TableRow>
                  <TableHead className="first:pl-0">{t('parts.severity')}</TableHead>
                  <TableHead>{t('parts.vulnerability')}</TableHead>
                  <TableHead>{t('parts.package')}</TableHead>
                  <TableHead>{t('parts.installed')}</TableHead>
                  <TableHead className="last:pr-0">{t('parts.fixedIn')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody aria-label={t('parts.findings')}>
                {rows.slice(0, 500).map((f) => (
                  <TableRow key={`${f.id}|${f.pkg}|${f.installed}|${f.target ?? ''}`}>
                    <TableCell className="align-top first:pl-0">
                      <Badge variant={BADGE[f.severity]}>{word(f.severity)}</Badge>
                    </TableCell>
                    <TableCell className="align-top">
                      <span className="grid gap-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          {f.url ? (
                            <a
                              href={f.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-mono underline-offset-4 hover:underline"
                            >
                              {f.id}
                            </a>
                          ) : (
                            <span className="font-mono">{f.id}</span>
                          )}
                          {f.kev ? <Badge variant="destructive">{t('parts.knownExploited')}</Badge> : null}
                        </span>
                        {f.title ? (
                          <span className="line-clamp-2 text-meta text-muted-foreground" title={f.title}>
                            {f.title}
                          </span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="align-top font-mono" title={f.target}>
                      {f.pkg}
                    </TableCell>
                    <TableCell className="align-top font-mono text-muted-foreground">{f.installed}</TableCell>
                    <TableCell className="align-top last:pr-0">
                      {f.fixed ? (
                        <span className="font-mono">{f.fixed}</span>
                      ) : (
                        <span className="text-muted-foreground">{t('parts.noFixYet')}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!rows.length ? <p className="py-3 text-ui text-muted-foreground">{t('parts.nothingMatches')}</p> : null}
          </div>
          <p className="text-meta text-muted-foreground">
            {t('count.finding', { n: rows.length })}
            {rows.length > 500 ? t('parts.theFirst500Shown') : ''}
            {t('parts.mostSevereFirstThenThose')}
            {kevCount ? ' ' + t('parts.kevcountOnCisaSList', { kevCount: n(kevCount) }) : ''}
            {s.truncated ? t('parts.theScanKeptTheFindingscount', { findingsCount: n(s.findings?.length), total: n(s.total) }) : ''}
            {'. '}
            {s.operator ? t('parts.scannedByOperator', { operator: s.operator }) : null}
          </p>
        </>
      )}
    </div>
  );

  if (p.untitled)
    return (
      <section aria-label={t('parts.vulnerabilitiesInImage', { image: p.image })} className="grid gap-3">
        <div className="flex flex-wrap items-center justify-end gap-2 text-meta text-muted-foreground">
          {when}
          {actions}
        </div>
        {body}
      </section>
    );
  return (
    <Section title={p.title ?? t('parts.vulnerabilities')} description={when} actions={actions}>
      {body}
    </Section>
  );
}

/** A one-line summary of a scan (for a list of images): the worst counts, or "no known vulnerabilities". */
export function ScanSummary({ scan }: { scan?: Pick<ImageScan, 'counts' | 'total' | 'ts'> | null }) {
  if (!scan) return <span className="text-muted-foreground">{t('parts.notScanned')}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" title={t('parts.scannedAgo', { ago: ago(scan.ts) })}>
      {scan.total ? (
        <>
          {SEVERITIES.filter((x) => scan.counts[x] && (x === 'CRITICAL' || x === 'HIGH')).map((x) => (
            <Badge key={x} variant={BADGE[x]}>
              {t('parts.severityCount', { n: scan.counts[x], severity: x })}
            </Badge>
          ))}
          <span className="text-muted-foreground tabular-nums">{t('count.finding', { n: scan.total })}</span>
        </>
      ) : (
        <span className="text-muted-foreground">{t('parts.noKnownVulnerabilities')}</span>
      )}
    </span>
  );
}

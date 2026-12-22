/**
 * What Docker says about one container (docker inspect), as a container's, a service's or a deployment's Inspect tab:
 * read for a person first (what it is and how it runs, label beside value), its networks with their addresses, its
 * mounts (a named volume opens its page); then the whole answer as a JSON tree (Etro's JsonViewer: find, fold, copy).
 *
 *   <ContainerInspect value={inspect} server={sid} loading={r.loading} onReload={r.refetch} note="Secret values are hidden." />
 */
import type { ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { ScrollCue } from '@/components/Table';
import { JsonViewer, type Json } from '@/etro/ui/json-viewer';
import { ChevronRightIcon, ContainerIcon, FolderIcon, GlobeIcon, HardDriveIcon, RefreshIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { A } from '../lib/router';
import { ago, dateTime, num, short } from '../lib/format';
import { Facts, Section } from './page';
import { Mono } from './app-parts';
import { t } from '../i18n';

const when = (s?: string) => (s && !s.startsWith('0001') ? Date.parse(s) : undefined);
/** Docker's restart policy in words ("unless-stopped" → "Unless stopped"), never its raw name */
export const restartWords = (r?: string) =>
  !r || r === 'no'
    ? t('parts.never')
    : r === 'unless-stopped'
      ? t('parts.unlessStopped')
      : r === 'on-failure'
        ? t('parts.whenItFails')
        : r === 'always'
          ? t('app.always')
          : r;

const Row = ({
  icon: Glyph,
  title,
  line,
  href,
  morph,
}: {
  icon: typeof GlobeIcon;
  title: ReactNode;
  line: ReactNode;
  href?: string;
  morph?: string;
}) => {
  const body = (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border text-muted-foreground">
        <Glyph aria-hidden="true" className="size-4" />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-ui font-medium text-foreground">{title}</span>
        <span className="truncate text-meta text-muted-foreground">{line}</span>
      </span>
      {href ? <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
    </>
  );
  const row = cn('flex min-w-0 items-center gap-3 px-5 py-2.5');
  return href ? (
    <A href={href} data-morph-key={morph} className={cn(row, 'hover:bg-accent focus-visible:focus-ring')}>
      {body}
    </A>
  ) : (
    <div className={row}>{body}</div>
  );
};

export function ContainerInspect(p: { value: any; server?: string; loading?: boolean; onReload?: () => void; note?: ReactNode }) {
  const v = p.value;
  if (!v)
    return p.loading ? (
      <p role="status" className="text-ui text-muted-foreground">
        {t('parts.readingWhatDockerSays')}
      </p>
    ) : (
      <p className="text-ui text-muted-foreground">{t('parts.dockerHadNothingToSay')}</p>
    );
  const nets = Object.entries((v.NetworkSettings?.Networks ?? {}) as Record<string, any>);
  const mounts = (v.Mounts ?? []) as any[];
  const cmd = [...(v.Config?.Entrypoint ?? []), ...(v.Config?.Cmd ?? [])].join(' ');
  const created = when(v.Created);
  const started = when(v.State?.StartedAt);
  const rows: [ReactNode, ReactNode][] = [
    [t('parts.id'), <Mono copy={v.Id}>{short(v.Id, 12)}</Mono>],
    [t('apps.image'), <Mono copy={v.Config?.Image}>{v.Config?.Image}</Mono>],
    [t('parts.created'), created ? <span title={dateTime(created)}>{ago(created)}</span> : undefined],
    [t('parts.started'), started ? <span title={dateTime(started)}>{ago(started)}</span> : undefined],
    [
      t('parts.command'),
      cmd ? (
        <code className="font-mono text-meta wrap-break-word" title={cmd}>
          {cmd}
        </code>
      ) : (
        '—'
      ),
    ],
    [t('parts.workingDir'), v.Config?.WorkingDir ? <Mono>{v.Config.WorkingDir}</Mono> : undefined],
    [t('parts.user'), v.Config?.User || undefined],
    [t('container.restartPolicy'), restartWords(v.HostConfig?.RestartPolicy?.Name)],
    [t('parts.restarts'), num(v.RestartCount ?? 0)],
    [t('parts.exitCode'), v.State?.Running ? undefined : String(v.State?.ExitCode ?? '')],
    [t('parts.health'), v.State?.Health?.Status ? t('container.healthState', { health: v.State.Health.Status }) : undefined],
    [t('parts.variables'), t('container.nSet', { n: (v.Config?.Env ?? []).length })],
    [t('parts.networkMode'), v.HostConfig?.NetworkMode],
  ];
  return (
    <div className="grid min-w-0 gap-5">
      <Section>
        <div className="grid min-w-0 gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={cn(
                'grid size-10 shrink-0 place-items-center rounded-lg border',
                v.State?.Running ? 'border-mark-edge bg-mark-wash text-mark' : 'border-border text-muted-foreground',
              )}
            >
              <ContainerIcon aria-hidden="true" className="size-5" />
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate text-title">{String(v.Name ?? '').replace(/^\//, '')}</span>
              <span className="truncate text-meta text-muted-foreground">
                {v.State?.Status ? t('app.dockerState', { state: String(v.State.Status).toLowerCase() }) : ''}
                {v.State?.Running && started ? t('parts.sinceAgo', { ago: ago(started) }) : ''}
              </span>
            </span>
          </div>
          <Facts rows={rows.filter(([, x]) => x !== undefined && x !== '')} />
        </div>
      </Section>
      <Section title={t('parts.networks')} description={nets.length ? t('count.network', { n: nets.length }) : undefined} flush>
        {nets.length ? (
          <div className="grid divide-y divide-border">
            {nets.map(([name, n]) => (
              <Row
                key={name}
                icon={GlobeIcon}
                title={name}
                line={[
                  n.IPAddress || t('parts.noAddress'),
                  n.MacAddress,
                  ...(n.Aliases ?? []).filter((a: string) => !/^[0-9a-f]{12}$/.test(a)),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            ))}
          </div>
        ) : (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('parts.onNoNetwork')}</p>
        )}
      </Section>
      <Section title={t('parts.mounts')} description={mounts.length ? t('count.mount', { n: mounts.length }) : undefined} flush>
        {mounts.length ? (
          <div className="grid divide-y divide-border">
            {mounts.map((m, i) => {
              const volume = m.Type === 'volume' && p.server;
              return (
                <Row
                  key={`${m.Destination}:${i}`}
                  icon={m.Type === 'volume' ? HardDriveIcon : FolderIcon}
                  title={m.Type === 'volume' ? m.Name : m.Source}
                  line={`${m.Destination} · ${m.Type} · ${m.RW ? t('apppage.svcMountReadWrite') : t('apppage.svcMountReadOnly')}`}
                  href={volume ? `/volumes/${p.server}/${encodeURIComponent(m.Name)}` : undefined}
                  morph={volume ? `vol:${p.server}:${m.Name}` : undefined}
                />
              );
            })}
          </div>
        ) : (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('parts.nothingIsMounted')}</p>
        )}
      </Section>
      <Section
        title={t('parts.everythingDockerSays')}
        description={p.note}
        actions={
          p.onReload ? (
            <Button variant="ghost" size="xs" working={p.loading} onClick={() => p.onReload!()}>
              <RefreshIcon aria-hidden="true" />
              {t('parts.readAgain')}
            </Button>
          ) : undefined
        }
      >
        <ScrollCue box="[data-slot=json-viewer]" lines>
          <JsonViewer value={v as Json} label={t('parts.dockerInspect')} depth={1} className="max-h-[720px] overflow-auto" />
        </ScrollCue>
      </Section>
    </div>
  );
}

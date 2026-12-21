/**
 * The servers on the dashboard: a table in a card, the unreachable first, then the busiest, twelve at most. A row: its
 * name and where it is, its state (a server that does not answer says why on hover: what failed and when it last
 * answered), its CPU, memory and disk as meters (amber past the server's warning level, red past critical) that move
 * as the readings come, its containers running of all, its agent's version. A row opens the server's page, growing
 * into its header. With no server: Connect a server, or, for someone who may not, that they can see none.
 */
import { useEffect } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { PlusIcon } from '@/etro/ui/icons';
import { Progress } from '@/etro/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { cn } from '@/etro/lib/utils';
import { Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { A, go, setQuery } from '../../lib/router';
import { pct, reachWords } from '../../lib/format';
import { TYPE_ICON } from '../../lib/icons';
import { mayCreate, store, type ListItem } from '../../lib/store';
import { sinceWords } from '../fleet-ui';
import { openRow } from './Apps';
import { serverRank } from './model';
import { t } from '../../i18n';

const MANY = 12;
const ServerIcon = TYPE_ICON.Server;

type Share = 'cpu' | 'mem' | 'disk';
const levelOf = (s: ListItem, k: Share) => s.info.levels?.[k] as 'Ok' | 'Warning' | 'Critical' | undefined;
const where = (s: ListItem) =>
  s.info.local ? t('dashboard.coreSOwnHost') : String(s.info.address || s.info.region || '').replace(/^wss?:\/\//, '');

/** a share as Etro's meter and its percent: amber past the server's warning level, red past critical */
function Meter({ s, k, label }: { s: ListItem; k: Share; label: string }) {
  const value = s.state === 'Ok' ? (s.info[`${k}_perc`] as number | undefined) : undefined;
  if (value === undefined) return <span className="text-muted-foreground">—</span>;
  const level = levelOf(s, k);
  return (
    <span
      data-level={level}
      className={cn(
        'flex min-w-20 items-center gap-2',
        level === 'Critical' ? 'text-destructive-text' : level === 'Warning' ? 'text-warning-text' : undefined,
      )}
    >
      <Progress
        value={Math.max(0, Math.min(100, Math.round(value)))}
        aria-label={`${label} ${pct(value)}`}
        className={cn(
          'min-w-10 flex-1',
          level === 'Critical'
            ? '[&_[data-slot=progress-indicator]]:bg-destructive'
            : level === 'Warning'
              ? '[&_[data-slot=progress-indicator]]:bg-warning'
              : undefined,
        )}
      />
      <span className="w-9 shrink-0 text-right tabular-nums">{pct(value)}</span>
    </span>
  );
}

export function Servers({ servers, scope, dependencies }: { servers: ListItem[]; scope: string; dependencies: ListItem[] }) {
  const shown = [...servers].sort((a, b) => serverRank(a) - serverRank(b)).slice(0, MANY);
  const ok = shown
    .filter((s) => s.state === 'Ok')
    .map((s) => s.id)
    .join('|');
  // a server's last minutes from Core's kept stats, once each (store.seedStats)
  useEffect(() => {
    for (const id of ok.split('|')) if (id) void store.seedStats(id);
  }, [ok]);
  const title = t('dashboard.servers');
  return (
    <Section
      title={title}
      description={servers.length ? <span className="tabular-nums">{t('count.server', { n: servers.length })}</span> : undefined}
      actions={
        <A href="/servers" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {!scope && servers.length > MANY ? t('dashboard.allServerscount', { serversCount: servers.length }) : t('dashboard.allServers')}
        </A>
      }
      flush
    >
      <div data-dash="servers" className="@container">
        {!servers.length ? (
          <div className="grid justify-items-start gap-3 px-4 py-4">
            {scope ? (
              <>
                <p className="wrap-anywhere text-ui text-muted-foreground">{t('dashboard.noTaggedServers', { tags: scope })}</p>
                <Button variant="outline" size="sm" onClick={() => setQuery({ tags: null, tag: null })}>
                  {t('dashboard.clearFilters')}
                </Button>
              </>
            ) : mayCreate('Server') ? (
              <>
                <p className="text-ui text-muted-foreground">{t('dashboard.noServersYetConnectOne')}</p>
                <Button variant="outline" size="sm" onClick={(e) => go('/servers/new', { from: e.currentTarget })}>
                  <PlusIcon aria-hidden="true" />
                  {t('dashboard.connectAServer')}
                </Button>
              </>
            ) : (
              <p className="text-ui text-muted-foreground">{t('dashboard.youCanSeeNoServers')}</p>
            )}
          </div>
        ) : (
          <Table caption={title} containerClassName="rounded-none border-0 bg-transparent">
            <TableHeader>
              <TableRow>
                <TableHead>{t('dashboard.colName')}</TableHead>
                <TableHead>{t('dashboard.colState')}</TableHead>
                <TableHead>CPU</TableHead>
                <TableHead className="@max-lg:hidden">{t('dashboard.memory')}</TableHead>
                <TableHead className="@max-2xl:hidden">{t('dashboard.disk')}</TableHead>
                <TableHead className="text-right @max-md:hidden">{t('dashboard.containers')}</TableHead>
                <TableHead className="@max-3xl:hidden">{t('dashboard.colAgent')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((s) => {
                const href = `/servers/${s.id}`;
                const up = s.state === 'Ok';
                const why = up ? undefined : [reachWords(s.info.error), sinceWords(s.info)].filter(Boolean).join(' · ');
                const at = where(s);
                return (
                  <TableRow key={s.id} data-morph-key={s.id} className="cursor-pointer" onClick={openRow(href)}>
                    <TableCell className="max-w-56">
                      <A href={href} className="flex min-w-0 items-center gap-2 rounded-sm outline-none focus-visible:focus-ring">
                        <ServerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                        <span className="grid min-w-0">
                          <span className="truncate font-medium">{s.name}</span>
                          {at ? (
                            <span className={cn('truncate text-meta text-muted-foreground', !s.info.local && 'font-mono')}>{at}</span>
                          ) : null}
                        </span>
                      </A>
                    </TableCell>
                    <TableCell className="whitespace-nowrap" title={why}>
                      <StateMark state={s.state} type="Server" />
                    </TableCell>
                    <TableCell>
                      <Meter s={s} k="cpu" label="CPU" />
                    </TableCell>
                    <TableCell className="@max-lg:hidden">
                      <Meter s={s} k="mem" label={t('dashboard.memory')} />
                    </TableCell>
                    <TableCell className="@max-2xl:hidden">
                      <Meter s={s} k="disk" label={t('dashboard.disk')} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums @max-md:hidden">
                      {up && s.info.containers !== undefined ? (
                        <span
                          title={t('dashboard.containersRunningOfContainersOther', {
                            containers_running: s.info.containers_running ?? 0,
                            containers: s.info.containers ?? 0,
                          })}
                        >
                          {s.info.containers_running ?? 0}
                          <span className="text-muted-foreground">/{s.info.containers ?? 0}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground" title={s.info.docker === false ? t('server.dockerOff') : undefined}>
                          —
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-meta text-muted-foreground @max-3xl:hidden">{s.info.version ?? '—'}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {dependencies.length ? (
          <div className="grid gap-2 border-t border-border px-4 py-3" data-hosts="">
            <p className="text-meta text-muted-foreground">{t('dashboard.hostDependencies')}</p>
            {dependencies.map((host) => (
              <A
                key={host.id}
                href={`/servers/${host.id}`}
                className="flex flex-wrap items-center gap-2 rounded-sm text-ui hover:underline focus-visible:focus-ring"
              >
                <ServerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="wrap-anywhere font-medium">{host.name}</span>
                <StateMark state={host.state} type="Server" />
              </A>
            ))}
          </div>
        ) : null}
      </div>
    </Section>
  );
}

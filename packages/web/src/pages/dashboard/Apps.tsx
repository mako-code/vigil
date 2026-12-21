/**
 * The apps on the dashboard: a table in a card, the ones that want a look first (failing, unhealthy, a newer image or
 * new commits, stopped, never deployed), then the latest deployed, eight rows at most. A row: the app's name, its state's
 * mark and word, its server, its services running of all, where it comes from (an image, a repository and branch, a
 * folder on the server, a compose file written in Vigil), when it was last deployed or what waits in amber. A row opens
 * the app's page, growing into its header. The columns the card has no room for go first (Source, then Server).
 */
import type { MouseEvent } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { cn } from '@/etro/lib/utils';
import { Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { A, go } from '../../lib/router';
import { ago } from '../../lib/format';
import { TYPE_ICON } from '../../lib/icons';
import type { ListItem } from '../../lib/store';
import { t } from '../../i18n';

const ROWS = 8;
const AppIcon = TYPE_ICON.App;

/** a press anywhere on a row opens its page (its links and buttons do their own) */
export function openRow(href: string) {
  return (e: MouseEvent<HTMLTableRowElement>) => {
    if ((e.target as Element).closest('a, button')) return;
    go(href, { from: e.currentTarget });
  };
}

function source(r: ListItem) {
  if (r.info.source === 'image') return { text: r.info.image ?? '', code: true };
  if (r.info.repo) return { text: `${r.info.repo}${r.info.branch ? `@${r.info.branch}` : ''}`, code: true };
  return { text: r.info.source === 'host' ? t('dashboard.filesOnServer') : t('dashboard.writtenInVigil'), code: false };
}

export function Apps({ items }: { items: ListItem[] }) {
  const needs = (r: ListItem) => r.state !== 'Running' || !!r.info.update_available || !!r.info.changed;
  const waiting = items.filter(needs).length;
  const title = t('dashboard.apps');
  return (
    <Section
      title={title}
      description={
        <span className="tabular-nums">
          {waiting
            ? t('dashboard.waitingcountOfItemscount', { waitingCount: waiting, itemsCount: items.length })
            : t('count.app', { n: items.length })}
        </span>
      }
      actions={
        <A href="/apps" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('dashboard.allApps')}
        </A>
      }
      flush
    >
      <div data-dash="apps" className="@container">
        <Table caption={title} containerClassName="rounded-none border-0 bg-transparent">
          <TableHeader>
            <TableRow>
              <TableHead>{t('dashboard.colName')}</TableHead>
              <TableHead>{t('dashboard.colState')}</TableHead>
              <TableHead className="@max-xl:hidden">{t('dashboard.server')}</TableHead>
              <TableHead className="text-right">{t('dashboard.colServices')}</TableHead>
              <TableHead className="@max-3xl:hidden">{t('dashboard.colSource')}</TableHead>
              <TableHead className="@max-md:hidden">{t('dashboard.colLastDeploy')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.slice(0, ROWS).map((r) => {
              const href = `/apps/${r.id}`;
              const src = source(r);
              const services = ((r.info.services ?? []) as string[]).length;
              const flag = r.info.update_available ? t('dashboard.newerImageOut') : r.info.changed ? t('dashboard.repoMovedOn') : '';
              return (
                <TableRow key={r.id} data-morph-key={r.id} className="cursor-pointer" onClick={openRow(href)}>
                  <TableCell className="max-w-56">
                    <A href={href} className="flex min-w-0 items-center gap-2 rounded-sm font-medium outline-none focus-visible:focus-ring">
                      <AppIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{r.name}</span>
                    </A>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <StateMark state={r.state} type="App" />
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-muted-foreground @max-xl:hidden">{r.info.server_name ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {services ? (
                      <>
                        {r.info.services_running ?? 0}
                        <span className="text-muted-foreground">/{services}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell
                    className={cn('max-w-48 truncate text-muted-foreground @max-3xl:hidden', src.code && 'font-mono text-meta')}
                    title={src.text}
                  >
                    {src.text || '—'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap @max-md:hidden">
                    {flag ? (
                      <span className="text-warning-text">{flag}</span>
                    ) : (
                      <span className="text-muted-foreground">
                        {r.info.last_deployed_at ? ago(r.info.last_deployed_at) : t('dashboard.neverDeployed')}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {items.length > ROWS ? (
          <p className="border-t border-border px-4 py-2 text-meta text-muted-foreground tabular-nums">
            {t('dashboard.nMoreInTheLists', { n: items.length - ROWS })}
          </p>
        ) : null}
      </div>
    </Section>
  );
}

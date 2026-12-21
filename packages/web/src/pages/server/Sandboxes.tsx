/**
 * A server's sandboxes, one column: what microsandbox is here (msb's version, the hypervisor, its doctor), or why
 * sandboxes cannot run here in plain words, with Check again and New sandbox; then every sandbox msb lists here,
 * Vigil's (each opens its page, the row growing into its header) and the ones made by hand with msb (unmanaged),
 * read again every 4 seconds while the tab is open.
 */
import { useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { AlertCircleIcon, AlertIcon, CloudOffIcon, UnlinkIcon, InfoIcon, PlusIcon, RefreshIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import type { ListItem } from '../../lib/store';
import { rowsById } from '../../lib/list-index';
import { useRead } from '../../lib/reads';
import { go } from '../../lib/router';
import { ago } from '../../lib/format';
import { saidOr } from '../../lib/alert-said';
import { TYPE_ICON } from '../../lib/icons';
import { Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { FaultNotice } from '../../components/FaultNotice';
import { Mono } from '../../components/app-parts';
import { memWords } from '../../components/ListCells';
import { FactList, ListNote, Row } from '../fleet-ui';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

export function ServerSandboxes({
  server,
  canAttach,
  up,
  sandboxes,
}: {
  server: ServerRecord;
  canAttach: boolean;
  up: boolean;
  sandboxes: ListItem[];
}) {
  const [fresh, setFresh] = useState(0);
  const msb = useRead(() => read('GetServerMicrosandbox', { server: server.id, fresh: fresh > 0 }), [server.id, up, fresh]);
  const m = msb.value;
  const cap = m?.capability;
  const index = rowsById(sandboxes);
  const states = sandboxes.map((s) => `${s.id}:${s.state}`).join(',');
  // Sandboxes created outside Vigil can change without an event. Only poll when the server can list them.
  const list = useRead(
    () => read('ListServerSandboxes', { server: server.id }),
    m?.connected && cap?.installed ? [server.id, states, fresh] : null,
    { pollMs: 4000 },
  );
  const rows = list.value?.sandboxes ?? [];
  const failed = (cap?.doctor?.rows ?? []).filter((r) => r.status === 'fail' || r.status === 'warn');
  const running = rows.filter((r) => r.state === 'Running').length;
  const stateOf = (x: (typeof rows)[number]) => (x.sandbox_id ? (index.get(x.sandbox_id)?.state ?? x.state) : x.state);
  const SandboxIcon = TYPE_ICON.Sandbox;
  if (!m)
    return msb.fault ? (
      <FaultNotice of={msb} />
    ) : (
      <p role="status" className="text-ui text-muted-foreground">
        {t('server.askingTheAgentAboutMicrosandbox')}
      </p>
    );
  if (!m.connected)
    return (
      <Section title={t('server.microsandbox')} flush>
        <ListNote icon={CloudOffIcon}>{t('server.vigilAsksThisServerAbout')}</ListNote>
      </Section>
    );
  const tone = cap?.available ? undefined : cap?.installed ? 'warn' : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      <section
        aria-label={t('server.microsandboxOnThisServer')}
        className={cn(
          'grid gap-4 rounded-xl border bg-card p-5 text-card-foreground',
          tone === 'warn' ? 'border-warning' : 'border-border',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-start gap-4">
          <span
            className={cn(
              'grid size-11 shrink-0 place-items-center rounded-lg',
              cap?.available
                ? 'bg-mark-wash text-mark'
                : tone === 'warn'
                  ? 'bg-warning/15 text-warning-text'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            <SandboxIcon aria-hidden="true" className="size-5" />
          </span>
          <div className="grid min-w-0 flex-1 gap-1">
            <h2 className="text-title font-medium">
              {cap?.available
                ? t('server.microsandboxVersionRunsHere', { version: cap.version })
                : cap?.installed
                  ? t('server.microsandboxIsHereButCannot')
                  : t('server.noMicrosandboxOnThisServer')}
            </h2>
            <p className="text-ui text-muted-foreground">
              {cap?.available
                ? t('server.msbFacts', {
                    hypervisor: cap.hypervisor?.kind === 'hvf' ? 'hvf' : 'kvm',
                    n: rows.length,
                    running,
                    ago: ago(cap.checked_at),
                  })
                : saidOr(cap?.reason, cap?.reason_said)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setFresh((n) => n + 1)}>
              <RefreshIcon aria-hidden="true" />
              {t('server.checkAgain')}
            </Button>
            {cap?.available && canAttach ? (
              <Button variant="outline" size="sm" onClick={(e) => go(`/sandboxes/new?server=${server.id}`, { from: e.currentTarget })}>
                <PlusIcon aria-hidden="true" />
                {t('server.newSandbox')}
              </Button>
            ) : null}
          </div>
        </div>
        {cap?.installed ? (
          <>
            <FactList
              rows={[
                [t('server.version'), cap.version ? `msb ${cap.version}` : undefined],
                [t('server.binary'), cap.bin ? <Mono copy={cap.bin}>{cap.bin}</Mono> : undefined],
                [
                  t('server.hypervisor'),
                  cap.hypervisor?.ok
                    ? cap.hypervisor.kind === 'hvf'
                      ? t('server.hypervisorFrameworkAppleSilicon')
                      : 'KVM (/dev/kvm)'
                    : t('server.none'),
                ],
                [
                  t('server.doctor'),
                  cap.doctor
                    ? cap.doctor.ok
                      ? t('server.doctorPassed', { warnings: failed.length })
                      : t('server.aCheckFailed')
                    : undefined,
                ],
                [t('server.host'), cap.platform ? `${cap.platform === 'darwin' ? 'macOS' : cap.platform} ${cap.arch}` : undefined],
              ]}
            />
            {failed.length ? (
              <ul className="grid gap-1.5">
                {failed.map((r, i) => {
                  const I = r.status === 'fail' ? AlertCircleIcon : AlertIcon;
                  return (
                    <li
                      key={i}
                      className={cn('flex items-start gap-2 text-ui', r.status === 'fail' ? 'text-destructive-text' : 'text-warning-text')}
                    >
                      <I aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      {/* msb's own words, as its doctor printed them: English in every language */}
                      <span lang="en">
                        {r.label}
                        {r.value ? `: ${r.value}` : ''}
                        {(r.detail ?? []).map((d: string, j: number) => (
                          <span key={j} className="text-muted-foreground">
                            {' '}
                            {d}
                          </span>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        ) : null}
      </section>
      {cap?.installed ? (
        <Section
          title={t('server.sandboxes')}
          description={
            rows.length ? t('server.rowscountOnNameRunningRunning', { rowsCount: rows.length, name: server.name, running }) : undefined
          }
          flush
        >
          <FaultNotice of={list} />
          {list.value?.error ? (
            <ListNote tone="warn" icon={AlertIcon}>
              {list.value.error}
            </ListNote>
          ) : null}
          {rows.length ? (
            <>
              <div role="list" aria-label={t('server.sandboxes')} className="grid gap-px p-1.5">
                {rows.map((x) => (
                  <Row
                    key={x.name}
                    href={x.sandbox_id ? `/sandboxes/${x.sandbox_id}` : undefined}
                    morphKey={x.sandbox_id}
                    lead={
                      <span
                        className={cn(
                          'grid size-9 place-items-center rounded-lg',
                          x.sandbox_id ? 'bg-muted text-foreground' : 'bg-muted/50 text-muted-foreground',
                        )}
                      >
                        <SandboxIcon aria-hidden="true" className="size-4" />
                      </span>
                    }
                    headline={x.sandbox_id ? x.sandbox : x.name}
                    supporting={t('server.sandboxFacts', {
                      image: x.image || t('server.noImage'),
                      cpus: x.cpus ?? '?',
                      mem: memWords(x.memory_mib),
                      alias: x.sandbox_id && x.sandbox !== x.name ? x.name : 'none',
                      made: x.created_at ? ago(x.created_at) : 'none',
                    })}
                    trailing={
                      <span className="inline-flex items-center gap-2">
                        {x.sandbox_id ? null : (
                          // on a phone the mark alone, so the name keeps its room (its word stays for a screen reader and on hover)
                          <Badge variant="outline" title={x.managed ? t('server.notYoursToRead') : t('server.unmanaged')}>
                            <UnlinkIcon aria-hidden="true" />
                            <span className="max-sm:sr-only">{x.managed ? t('server.notYoursToRead') : t('server.unmanaged')}</span>
                          </Badge>
                        )}
                        <StateMark state={stateOf(x)} type="Sandbox" />
                      </span>
                    }
                  />
                ))}
              </div>
              {rows.some((x) => !x.managed) ? <ListNote icon={InfoIcon}>{t('server.unmanagedSandboxesWereMadeWith')}</ListNote> : null}
            </>
          ) : list.value ? (
            <ListNote icon={SandboxIcon}>{t('server.noSandboxesOnThisServer')}</ListNote>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
}

/**
 * A server's compose projects (ListComposeProjects: docker compose ls, as its containers' labels describe it) as one
 * table in a card: each project's state, where compose ran, how many of its containers run, the files it was started
 * with, and the app that owns it. A project no app owns can be adopted as one (AdoptApp): a dialog names the app and
 * says what it will read; on success the page goes on to the new app, its row growing into the app's header.
 *
 * Adopting needs what Core asks: Attach, Manage and Inspect on the server (an app that owns a project can stop and
 * replace it, and reads its files from the host), and leave to make apps. A link that names the section
 * (`?tab=containers&at=compose`) scrolls to it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SearchInput } from '@/etro/ui/search-input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { toast } from '@/etro/ui/toast';
import { LayersIcon } from '@/etro/ui/icons';
import { read, write, ApiError } from '../../lib/api';
import { mayCreate, store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { A, go, useQuery } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { TYPE_ICON } from '../../lib/icons';
import { composeStatusWords } from '../../lib/uptime';
import { Facts, Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { FaultNotice } from '../../components/FaultNotice';
import { Mono } from '../../components/app-parts';
import { useWork } from '../../components/use-work';
import { MonoCell, NameCell, TableNote } from '../fleet-ui';
import { stableList } from '../stable';
import { Tile } from './Overview';
import type { ServerCan, ServerRecord } from './shared';
import { t } from '../../i18n';

interface ComposeProject {
  name: string;
  status: string;
  compose_files: string[];
  app_id?: string;
  working_dir?: string;
  config_files?: string[];
  env_files?: string[];
  containers?: number;
  running?: number;
}

/** Running when every container runs, Stopped when none does, Unhealthy (some run, some don't) in between. */
const stateOf = (pr: ComposeProject) => {
  const n = pr.containers ?? 0;
  const up = pr.running ?? 0;
  if (!n) return 'Unknown';
  if (up === n) return 'Running';
  if (!up) return /paused/.test(pr.status) ? 'Paused' : 'Stopped';
  return 'Unhealthy';
};
/** the files compose was started with, as the app will name them: relative to where compose ran */
const inDir = (pr: ComposeProject, f: string) =>
  pr.working_dir && f.startsWith(pr.working_dir.replace(/\/$/, '') + '/') ? f.slice(pr.working_dir.replace(/\/$/, '').length + 1) : f;
const filesOf = (pr: ComposeProject) => (pr.config_files?.length ? pr.config_files : pr.compose_files).map((f) => inDir(pr, f));
const FLUSH = 'rounded-none border-0 bg-transparent';

export function ServerCompose({ server, can }: { server: ServerRecord; can: ServerCan }) {
  const changed = useValue(store.containersTick);
  const list = useRead(() => read('ListComposeProjects', { server: server.id }), [server.id], { refreshTick: changed });
  const keep = useMemo(() => stableList((x: ComposeProject) => x.name), []);
  const lastSeen = useRef<ComposeProject[] | undefined>(undefined);
  const projects = keep(list.value) ?? lastSeen.current;
  if (projects) lastSeen.current = projects;
  const apps = useValue(store.lists).App;
  useValue(store.user);
  const mayAdopt = can.attach && can.write && can.inspect && mayCreate('App');
  const loose = (projects ?? []).filter((x) => !x.app_id).length;
  const running = (projects ?? []).filter((x) => stateOf(x) === 'Running').length;
  const [q, setQ] = useState('');
  const it = q.trim().toLowerCase();
  const shown = (projects ?? []).filter((x) => !it || `${x.name} ${x.working_dir ?? ''}`.toLowerCase().includes(it));
  const [adopting, setAdopting] = useState<{ project: ComposeProject; row: HTMLElement | null } | null>(null);
  // a link to this section lands on it
  const at = useQuery().get('at');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (at === 'compose' && projects) box.current?.scrollIntoView({ block: 'start' });
  }, [at, !!projects]);
  return (
    <div ref={box} id="compose" className="scroll-mt-16">
      <Section
        title={t('server.composeProjects')}
        description={
          projects ? t('server.tRunningRunningLooseNot', { t: t('count.project', { n: projects.length }), running, loose }) : undefined
        }
        actions={
          (projects?.length ?? 0) > 1 ? (
            <>
              <SearchInput
                size="sm"
                shortcut={null}
                className="w-44"
                aria-label={t('server.findAProject')}
                placeholder={t('server.findAProject')}
                value={q}
                onValueChange={(v) => setQ(String(v))}
              />
              {it ? (
                <span role="status" className="text-ui text-muted-foreground tabular-nums">
                  {t('count.project', { n: shown.length })}
                </span>
              ) : null}
            </>
          ) : null
        }
        flush
      >
        <FaultNotice of={list} />
        {!projects ? (
          list.fault ? null : (
            <TableNote>{t('server.readingTheComposeProjects')}</TableNote>
          )
        ) : !projects.length ? (
          <TableNote icon={LayersIcon}>{t('server.dockerComposeLsFindsNone', { name: server.name })}</TableNote>
        ) : (
          <>
            {loose && mayAdopt ? <TableNote>{t('server.adoptByHandProjects')}</TableNote> : null}
            <Table caption={t('server.composeProjects')} containerClassName={FLUSH}>
              <TableHeader>
                <TableRow>
                  {/* half the row below md, where Containers and Files are gone: a project's name is what tells them apart */}
                  <TableHead className="w-1/2 md:w-[34%]">{t('server.project')}</TableHead>
                  <TableHead>{t('parts.state')}</TableHead>
                  <TableHead className="hidden md:table-cell">{t('server.containers')}</TableHead>
                  <TableHead className="hidden w-[24%] lg:table-cell">{t('server.composeFiles')}</TableHead>
                  <TableHead>{t('server.app')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((pr) => {
                  const owner = pr.app_id ? apps.find((x) => x.id === pr.app_id) : undefined;
                  return (
                    <TableRow key={pr.name}>
                      <TableCell className="max-w-0">
                        <NameCell
                          title={composeStatusWords(pr.status)}
                          lead={<Tile icon={TYPE_ICON.App} accent={!!pr.app_id} />}
                          name={pr.name}
                          sub={pr.working_dir ?? t('server.whereComposeRanIsNot')}
                          mono={!!pr.working_dir}
                        />
                      </TableCell>
                      <TableCell>
                        <StateMark state={stateOf(pr)} type="App" />
                      </TableCell>
                      <TableCell className="hidden tabular-nums md:table-cell">
                        {t('server.nOfContainersRunning', { running: pr.running ?? 0, n: pr.containers ?? 0 })}
                      </TableCell>
                      <TableCell className="hidden max-w-0 lg:table-cell">
                        <MonoCell title={[...filesOf(pr), ...(pr.env_files ?? []).map((f) => inDir(pr, f))].join(', ')}>
                          {filesOf(pr).join(', ')}
                          {pr.env_files?.length ? ` · ${t('count.envFile', { n: pr.env_files.length })}` : ''}
                        </MonoCell>
                      </TableCell>
                      <TableCell>
                        {pr.app_id ? (
                          owner ? (
                            <A
                              href={hrefOf('App', owner.id)}
                              data-morph-key={owner.id}
                              className="inline-flex min-w-0 items-center gap-1.5 text-foreground underline-offset-4 hover:underline"
                            >
                              <TYPE_ICON.App aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="truncate">{owner.name}</span>
                            </A>
                          ) : (
                            <span className="text-muted-foreground">{t('server.ownedByAApp')}</span>
                          )
                        ) : mayAdopt ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={(e) => setAdopting({ project: pr, row: e.currentTarget.closest('tr') })}
                          >
                            <LayersIcon aria-hidden="true" />
                            {t('server.adoptAsAApp')}
                          </Button>
                        ) : (
                          <span className="text-muted-foreground">{t('server.notManaged')}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </>
        )}
      </Section>
      <AdoptDialog server={server} project={adopting?.project} row={adopting?.row ?? null} onClose={() => setAdopting(null)} />
    </div>
  );
}

/**
 * Name the app and adopt the project. The button follows the write (working, then sealed); the row the project sat
 * in then wears the new app's key, and the page hands over to the app with that row growing into its header.
 */
function AdoptDialog(p: { server: ServerRecord; project?: ComposeProject; row: HTMLElement | null; onClose: () => void }) {
  // what the dialog shows while it leaves after the project is cleared
  const lastShown = useRef<ComposeProject | undefined>(undefined);
  if (p.project) lastShown.current = p.project;
  const pr = p.project ?? lastShown.current;
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState('');
  // a fresh name each time it opens on a project: the project's own
  useEffect(() => {
    if (p.project) {
      setName(p.project.name);
      setTried(false);
      setRefused('');
    }
  }, [p.project?.name]);
  const apps = useValue(store.lists).App;
  const taken = apps.some((x) => x.name === name.trim());
  const problem = !name.trim() ? t('server.aAppNeedsAName') : taken ? t('server.thereIsAlreadyAApp', { name: name.trim() }) : undefined;
  const w = useWork();
  const adopt = async () => {
    const it = p.project;
    setTried(true);
    if (!it || problem || w.working) return;
    setRefused('');
    const r = await w.run(async () => {
      const made = await write('AdoptApp', { server: p.server.id, project: it.name, name: name.trim() });
      // the new app's page draws its header from the list item: have it before going there
      await store.refreshType('App');
      return made;
    });
    if (!r.ok) {
      setRefused(r.error instanceof ApiError ? r.error.message : String(r.error));
      return;
    }
    toast.success(t('server.nameOwnsName2', { name: r.value.name, name2: it.name }), {
      description: t('server.aAppOnNameReading', { name: p.server.name }),
    });
    const row = p.row;
    if (row) row.dataset.morphKey = r.value.id;
    p.onClose();
    go(hrefOf('App', r.value.id), { from: row });
  };
  return (
    <Dialog open={!!p.project} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('server.adoptNameAsAApp', { name: pr?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('server.theAppOwnsTheRunning')}</DialogDescription>
        </DialogHeader>
        {pr ? (
          <form
            className="grid min-w-0 gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void adopt();
            }}
          >
            <Field invalid={(tried || taken) && !!problem}>
              <FieldLabel>{t('server.appName')}</FieldLabel>
              <Input value={name} onValueChange={(v) => setName(String(v))} autoFocus spellCheck={false} autoComplete="off" />
              {(tried || taken) && problem ? <FieldError match>{problem}</FieldError> : null}
            </Field>
            <Facts
              rows={[
                [t('server.server'), p.server.name],
                [
                  t('server.runsIn'),
                  pr.working_dir ? (
                    <Mono>{pr.working_dir}</Mono>
                  ) : (
                    <span className="text-destructive-text">{t('server.notRecordedComposeSLabels')}</span>
                  ),
                ],
                [t('server.composeFiles'), <Mono key="f">{filesOf(pr).join(', ')}</Mono>],
                [
                  t('server.envFiles'),
                  pr.env_files?.length ? <Mono key="e">{pr.env_files.map((f) => inDir(pr, f)).join(', ')}</Mono> : t('server.none'),
                ],
                [
                  t('server.containers'),
                  t('server.runningOfContainersRunning', { running: pr.running ?? 0, containers: pr.containers ?? 0 }),
                ],
              ]}
            />
            {refused ? (
              <p role="alert" className="text-ui text-destructive-text">
                {refused}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={p.onClose}>
                {t('server.cancel')}
              </Button>
              <Button type="submit" working={w.working} seal={w.seal}>
                <LayersIcon aria-hidden="true" />
                {w.status === 'working' ? t('work.adopting') : w.status === 'done' ? t('server.adopted') : t('server.adopt')}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

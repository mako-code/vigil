/**
 * The Sandboxes list's own parts (pages/ResourceList.tsx draws them for the Sandbox type), from the reads Core already
 * gives: ListMicrosandboxServers (where a sandbox can run, and why not), GetServerMicrosandbox (asked again, fresh),
 * the list's rows and their runs.
 *
 *   SandboxStart  no sandboxes yet: the scene and what a sandbox is, a quick boot (an image from the gallery on a
 *                 server that can run it, at the small size, then its page), where sandboxes can run, the latest runs
 *   SandboxSide   beside the table: what the running ones use, a quick boot, where sandboxes can run, the open alerts
 *                 and the latest runs
 *
 * Where sandboxes can run lists every server this person may put one on: Ready (msb's version, the platform, how many
 * it holds), or why not in Core's words, with what turns it on (the install line, then Check again, which asks the
 * server afresh).
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { StatusMark } from '@/etro/ui/status-mark';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { LayersIcon, RefreshIcon, RocketIcon, SlidersIcon } from '@/etro/ui/icons';
import { read, write } from '../../lib/api';
import { useRead, type Read } from '../../lib/reads';
import { store, useList, useUser, type ListItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { A, go } from '../../lib/router';
import { runExecution } from '../../lib/run';
import { saidOr } from '../../lib/alert-said';
import { TYPE_ICON } from '../../lib/icons';
import { Columns, Facts, Section } from '../../components/page';
import { Scene } from '../../components/Scene';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { Why } from '../../components/why';
import { RowTile } from '../../components/SidePanels';
import { LatestRuns, OpenAlerts } from '../../components/ListBelow';
import type { ListData } from '../../components/ListCells';
import { memWords } from '../../components/ListCells';
import { IMAGES, MSB_INSTALL, SIZES, freeName, platformWords, type MsbServer } from './shape';
import { Msg, t } from '../../i18n';

/** every server this person may put a sandbox on, and whether it can run one */
const useMsbServers = () => useRead(() => read('ListMicrosandboxServers'), []);

/** one server: Ready, or why not and what turns it on */
function ServerRow({ s, onAgain, checking }: { s: MsbServer; onAgain: () => void; checking: boolean }) {
  const status = s.available ? 'healthy' : s.connected ? 'unhealthy' : 'idle';
  const word = s.available ? t('sandbox.ready') : s.connected ? t('sandbox.cannotRunSandboxes') : t('sandbox.notConnected');
  const facts = [s.version ? `msb ${s.version}` : '', platformWords(s), t('count.sandbox', { n: s.sandboxes })].filter(Boolean).join(' · ');
  return (
    <li className="grid min-w-0 gap-2 px-4 py-3" data-msb-server={s.id}>
      <div className="flex min-w-0 items-center gap-3">
        <RowTile icon={TYPE_ICON.Server} />
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <A
              href={`/servers/${s.id}?tab=sandboxes`}
              morph={false}
              className="truncate text-ui font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
            >
              {s.name}
            </A>
            <StatusMark status={status} labels={{ [status]: word }} showLabel />
          </div>
          <span className="min-w-0 text-meta text-pretty [overflow-wrap:anywhere] text-muted-foreground">
            {s.available ? facts : (saidOr(s.reason, s.reason_said) ?? t('sandbox.cannotRunSandboxes'))}
          </span>
        </div>
      </div>
      {/* connected, but no microsandbox that works: what turns it on, then asking again */}
      {s.connected && !s.available ? (
        <div className="ms-12 grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-meta">
          <span className="text-muted-foreground">{t('sandbox.toRunThemHere')}</span>
          <Mono copy={MSB_INSTALL} className="break-all">
            {MSB_INSTALL}
          </Mono>
          <span>
            <Button variant="outline" size="xs" working={checking} disabled={checking} onClick={onAgain}>
              <RefreshIcon aria-hidden="true" />
              {t('server.checkAgain')}
            </Button>
          </span>
        </div>
      ) : null}
    </li>
  );
}

/** Where sandboxes can run: every server this person may put one on, Ready or why not. */
function Readiness({ servers }: { servers: Read<MsbServer[]> }) {
  const [checking, setChecking] = useState<string | null>(null);
  const list = servers.value ?? [];
  const ready = list.filter((s) => s.available).length;
  const again = async (id: string) => {
    setChecking(id);
    // asked afresh (not the few minutes' answer Core keeps), then the list read again
    await read('GetServerMicrosandbox', { server: id, fresh: true }).catch(() => undefined);
    setChecking(null);
    servers.refetch();
  };
  return (
    <Section
      title={t('sandbox.whereSandboxesRun')}
      description={list.length ? t('sandbox.readyOfServers', { ready, n: list.length }) : undefined}
      flush
    >
      {servers.fault ? (
        <div className="p-4">
          <FaultNotice of={servers} />
        </div>
      ) : !servers.value ? (
        <p role="status" className="px-4 py-3 text-ui text-muted-foreground">
          {t('sandbox.askingTheServers')}
        </p>
      ) : !list.length ? (
        <p className="px-4 py-3 text-ui text-muted-foreground">{t('sandbox.noServersYouMayPut')}</p>
      ) : (
        <ul className="divide-y divide-border" aria-label={t('sandbox.whereSandboxesRun')}>
          {list.map((s) => (
            <ServerRow key={s.id} s={s} checking={checking === s.id} onAgain={() => void again(s.id)} />
          ))}
        </ul>
      )}
    </Section>
  );
}

const SMALL = SIZES[0];
/** the gallery's images: the ones it names (any other is the guided flow's) */
const GALLERY = IMAGES.filter((x) => x.value !== 'other');

/**
 * A sandbox in one press: an image from the gallery on a server that can run it, at the small size with the public
 * internet and no ports, then its page with the boot under way. More settings opens New sandbox with the same choices.
 * Only for someone who may add a sandbox (Core says so); with no server that can run one, the button says why.
 */
function QuickBoot({ servers, gallery }: { servers: Read<MsbServer[]>; gallery: boolean }) {
  const user = useUser();
  const sandboxes = useList('Sandbox');
  const [kind, setKind] = useState<string>('alpine');
  const [picked, setPicked] = useState('');
  const [booting, setBooting] = useState(false);
  const [error, setError] = useState('');
  if (!((user?.may_create as string[] | undefined)?.includes('Sandbox') ?? false)) return null;
  const ready = (servers.value ?? []).filter((s) => s.available);
  const server = ready.find((s) => s.id === picked) ?? ready[0];
  const img = GALLERY.find((x) => x.value === kind) ?? GALLERY[0];
  const why = !servers.value ? t('sandbox.askingTheServers') : !server ? t('sandbox.noServerCanRunSandboxes') : undefined;
  const boot = async () => {
    if (!server || booting) return;
    setBooting(true);
    setError('');
    const name = freeName(img.image, (n) => sandboxes.some((s) => s.name === n));
    try {
      const made = await write('CreateSandbox', {
        name,
        config: {
          server_id: server.id,
          image: img.image,
          cpus: SMALL.cpus,
          memory_mib: SMALL.memory_mib,
          root_disk_mib: SMALL.root_disk_mib,
          command: '',
          ports: '',
          network: { enabled: true, allow: [], deny: [] },
        },
      });
      // its page, with the boot under way (its run says how it goes there)
      void runExecution('DeploySandbox', { sandbox: made.id }, made.name ?? name);
      go(`/sandboxes/${made.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBooting(false);
    }
  };
  const more = `/sandboxes/new?image=${img.value}${server ? `&server=${encodeURIComponent(server.id)}` : ''}`;
  const imagePick = (
    <Select<string>
      items={GALLERY.map((x) => ({ value: x.value, label: x.title() }))}
      value={img.value}
      onValueChange={(v) => v && setKind(v)}
    >
      <SelectTrigger size="sm" aria-label={t('sandbox.image')} className="w-auto min-w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {GALLERY.map((x) => (
          <SelectItem key={x.value} value={x.value}>
            {x.title()}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  // a server to choose only when more than one can run sandboxes
  const serverPick =
    ready.length > 1 ? (
      <Select<string>
        items={ready.map((s) => ({ value: s.id, label: s.name }))}
        value={server?.id ?? ''}
        onValueChange={(v) => v && setPicked(v)}
      >
        <SelectTrigger size="sm" aria-label={t('sandbox.server')} className="w-auto min-w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ready.map((s) => (
            <SelectItem key={s.id} value={s.id}>
              {s.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null;
  const go_ = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Why why={why}>
        {/* beside the list, the header's New sandbox is the view's one filled button */}
        <Button variant={gallery ? 'default' : 'outline'} onClick={() => void boot()} working={booting} disabled={booting}>
          <RocketIcon aria-hidden="true" />
          {server
            ? t('sandbox.bootImageOnServer', { image: img.title(), server: server.name })
            : t('sandbox.bootImage', { image: img.title() })}
        </Button>
      </Why>
      <Button variant="ghost" nativeButton={false} render={<A href={more} morph={false} />}>
        <SlidersIcon aria-hidden="true" />
        {t('sandbox.moreSettings')}
      </Button>
    </div>
  );
  const sizeLine = (
    <p className="text-meta text-muted-foreground">
      {t('sandbox.quickBootLine', {
        size: t('sandbox.cpusVcpuMemwordsMemwords2Disk', {
          cpus: SMALL.cpus,
          memWords: memWords(SMALL.memory_mib),
          memWords2: memWords(SMALL.root_disk_mib),
        }),
      })}
    </p>
  );
  const failed = error ? (
    <p role="alert" className="text-ui text-destructive-text">
      {error}
    </p>
  ) : null;
  if (!gallery)
    return (
      <Section title={t('sandbox.bootAnother')}>
        <div className="grid gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {imagePick}
            {serverPick}
          </div>
          {go_}
          {sizeLine}
          {failed}
        </div>
      </Section>
    );
  return (
    <Section title={t('sandbox.bootOneNow')} description={t('sandbox.bootOneNowLine')}>
      <div className="grid gap-4">
        <div
          role="radiogroup"
          aria-label={t('sandbox.image')}
          className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr))]"
        >
          {GALLERY.map((x) => (
            <ImageCard
              key={x.value}
              on={x.value === img.value}
              onPick={() => setKind(x.value)}
              title={x.title()}
              image={x.image}
              line={x.line()}
            />
          ))}
          <A
            href="/sandboxes/new?image=other"
            morph={false}
            className="flex min-w-0 items-start gap-3 rounded-xl border border-dashed border-border bg-card p-3 text-left text-ui outline-none hover:border-mark-edge focus-visible:focus-ring"
          >
            <RowTile icon={LayersIcon} />
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium text-foreground">{t('sandbox.anyImage')}</span>
              <span className="text-meta text-muted-foreground">{t('sandbox.anyOciImageFromDocker')}</span>
            </span>
          </A>
        </div>
        {serverPick ? (
          <div className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
            <span>{t('sandbox.server')}</span>
            {serverPick}
          </div>
        ) : null}
        {go_}
        {sizeLine}
        {failed}
      </div>
    </Section>
  );
}

/** an image of the gallery: a radio card with its name, its reference and what it gives */
function ImageCard(p: { on: boolean; onPick: () => void; title: string; image: string; line: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={p.on}
      onClick={p.onPick}
      data-image={p.image}
      className="flex min-w-0 items-start gap-3 rounded-xl border border-input bg-card p-3 text-left text-ui outline-none hover:border-mark-edge focus-visible:focus-ring aria-checked:border-mark-line aria-checked:bg-selected"
    >
      <RowTile icon={TYPE_ICON.Sandbox} />
      <span className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="font-medium text-foreground">{p.title}</span>
          <span className="truncate font-mono text-meta text-muted-foreground">{p.image}</span>
        </span>
        <span className="text-meta text-pretty text-muted-foreground">{p.line}</span>
      </span>
    </button>
  );
}

/** What the running sandboxes use: how many run, their vCPUs and memory, and on which server. */
function Usage({ items }: { items: ListItem[] }) {
  const servers = useList('Server');
  const up = items.filter((r) => r.state === 'Running');
  const cpus = up.reduce((n, r) => n + (Number(r.info.cpus) || 0), 0);
  const mib = up.reduce((n, r) => n + (Number(r.info.memory_mib) || 0), 0);
  const per = new Map<string, ListItem[]>();
  for (const r of up) {
    const at = r.info.deployed_server_id || r.info.server_id || '';
    per.set(at, [...(per.get(at) ?? []), r]);
  }
  const rows: [ReactNode, ReactNode][] = [
    [t('sandbox.vcpusInUse'), <span className="tabular-nums">{cpus}</span>],
    [t('sandbox.memory'), <span className="tabular-nums">{memWords(mib)}</span>],
    ...[...per].map(([id, rs]): [ReactNode, ReactNode] => [
      servers.find((s) => s.id === id)?.name ?? rs[0]?.info.server_name ?? '—',
      <span className="tabular-nums">
        {t('sandbox.serverUse', {
          n: rs.length,
          cpus: rs.reduce((n, r) => n + (Number(r.info.cpus) || 0), 0),
          mem: memWords(rs.reduce((n, r) => n + (Number(r.info.memory_mib) || 0), 0)),
        })}
      </span>,
    ]),
  ];
  return (
    <Section
      title={t('sandbox.usage')}
      description={<span className="tabular-nums">{t('sandbox.runningOfN', { running: up.length, n: items.length })}</span>}
    >
      <Facts rows={rows} />
    </Section>
  );
}

/** Beside the table: what the running sandboxes use, a quick boot, where sandboxes run, open alerts, the latest runs. */
export function SandboxSide({ items, data }: { items: ListItem[]; data: ListData }) {
  const servers = useMsbServers();
  const alerts = useValue(store.alerts);
  const ids = items.map((r) => r.id);
  return (
    <>
      <Usage items={items} />
      <QuickBoot servers={servers} gallery={false} />
      <Readiness servers={servers} />
      {alerts.some((a) => ids.includes(a.target?.id)) ? (
        <OpenAlerts ids={ids} title={t('parts.openAlertsOnTolowercase', { type: 'Sandbox' })} />
      ) : null}
      <LatestRuns type="Sandbox" data={data} />
    </>
  );
}

/**
 * No sandboxes yet: the scene and what a sandbox is, then a quick boot from the gallery (for someone who may add one),
 * where sandboxes can run, and the latest runs (a sandbox deleted leaves its runs).
 */
export function SandboxStart({ mayCreate, data }: { mayCreate: boolean; data: ListData }) {
  const servers = useMsbServers();
  const none = !!servers.value && servers.value.length > 0 && !servers.value.some((s) => s.available);
  return (
    <section role="region" aria-label={t('parts.noTolowercaseYet', { type: 'Sandbox' })} data-list-start="" data-page-part="1">
      <Columns
        main={
          <>
            <Section>
              <div className="flex flex-wrap items-center gap-6">
                <Scene name="sandboxes" className="w-40 sm:w-52" />
                <div className="grid min-w-0 flex-1 basis-72 gap-2">
                  <span className="text-meta font-medium text-muted-foreground">{t('parts.noTolowercaseYet', { type: 'Sandbox' })}</span>
                  <h2 className="text-display text-2xl text-foreground">
                    {mayCreate ? t('parts.bootYourFirstSandbox') : t('parts.nothingGivenToYouYet')}
                  </h2>
                  <p className="max-w-[70ch] text-body text-pretty text-muted-foreground">
                    {mayCreate
                      ? t('parts.aSandboxIsAMicrovm')
                      : t('parts.whatAnAdminAddsTolowercase', { what: t('parts.aSandboxIsAMicrovm'), type: 'Sandbox' })}
                  </p>
                  <ul className="mt-1 grid max-w-[70ch] gap-1 text-ui text-foreground">
                    <li>{t('parts.onAServerThatRuns')}</li>
                    <li>{t('sandbox.factOwnKernel')}</li>
                    <li>{t('parts.aTerminalInItIs')}</li>
                  </ul>
                </div>
              </div>
            </Section>
            {mayCreate ? (
              none ? (
                <Section title={t('parts.noServerCanRunSandboxes')}>
                  <p className="max-w-[70ch] text-ui text-pretty text-muted-foreground">
                    <Msg
                      k="parts.aSandboxNeedsAServer"
                      values={{ MSB_INSTALL, code: (inner) => <code className="font-mono text-meta break-all">{inner}</code> }}
                    />
                  </p>
                </Section>
              ) : (
                <QuickBoot servers={servers} gallery />
              )
            ) : null}
          </>
        }
        side={
          <>
            <Readiness servers={servers} />
            <LatestRuns type="Sandbox" data={data} />
          </>
        }
      />
    </section>
  );
}

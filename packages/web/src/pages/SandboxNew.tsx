/**
 * A new sandbox (`/sandboxes/new`), start to finish, on one page of folding steps (the creation flows' kit,
 * components/NewFlow.tsx): a server that can run microVMs (the ones that cannot say why), an image (Alpine, Python,
 * Node.js, Ubuntu, or any image), a size (three to pick, or the exact vCPUs, memory and disk), then its name, whether it
 * boots at once, and its command, ports and internet access. "The new sandbox" stands beside the steps. The last button
 * names the outcome ("Create and boot"); the boot runs in place of the steps, its log streaming, and when it lands the
 * summary's head grows into the sandbox's page. `?server=` and `?image=` (the list's quick boot) choose for you; with
 * both, it opens on the size.
 */
import { Token } from '../components/app-parts';
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { Switch } from '@/etro/ui/switch';
import { GlobeIcon, LayersIcon, LockIcon, MemoryChipIcon, PlugIcon, RocketIcon, TerminalIcon } from '@/etro/ui/icons';
import { read, write } from '../lib/api';
import { useList } from '../lib/store';
import { useRead } from '../lib/reads';
import { useQuery } from '../lib/router';
import { saidOr } from '../lib/alert-said';
import { TYPE_ICON } from '../lib/icons';
import {
  Choice,
  Choices,
  FlowMore,
  FlowGate,
  FlowPage,
  FlowSteps,
  NameField,
  RunView,
  Summary,
  useFlowRun,
  useName,
  type FlowStep,
  type Need,
  type SummaryRow,
} from '../components/NewFlow';
import { Notice } from '../components/Notice';
import { FaultNotice } from '../components/FaultNotice';
import { memWords } from '../components/ListCells';
import { IMAGES, MSB_INSTALL, SIZES, freeName, platformWords } from './sandbox/shape';
import { Msg, locale, t } from '../i18n';

/** a size from the three, or one of its own (an exact number changed) */
type SizeId = (typeof SIZES)[number]['value'] | 'custom';

const STEPS = ['server', 'image', 'size', 'review'] as const;
type StepId = (typeof STEPS)[number];

/** One number of the exact size: its label, the field, its unit. */
function SizeField(p: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max?: number;
  step?: number;
  unit?: string;
}) {
  return (
    <Field>
      <FieldLabel>{p.label}</FieldLabel>
      <span className="flex items-center gap-2">
        <NumberField
          locale={locale()}
          value={p.value}
          onValueChange={(v) => p.onChange(v ?? p.min)}
          min={p.min}
          max={p.max}
          step={p.step}
          className="w-40"
        >
          <NumberFieldGroup>
            <NumberFieldDecrement />
            <NumberFieldInput />
            <NumberFieldIncrement />
          </NumberFieldGroup>
        </NumberField>
        {p.unit ? <span className="text-ui text-muted-foreground">{p.unit}</span> : null}
      </span>
    </Field>
  );
}

/** A switch with its words beside it. */
function SwitchRow(p: { on: boolean; onChange: (on: boolean) => void; title: string; line: string }) {
  return (
    <label className="flex max-w-xl cursor-pointer items-start gap-3">
      <Switch checked={p.on} onCheckedChange={p.onChange} className="mt-0.5" />
      <span className="grid gap-0.5">
        <span className="text-ui font-medium">{p.title}</span>
        <span className="text-meta text-pretty text-muted-foreground">{p.line}</span>
      </span>
    </label>
  );
}

export function SandboxNew() {
  return (
    <FlowGate type="Sandbox" page={{ title: t('sandbox.newSandbox'), sub: t('sandbox.aMicrovmFromAnyImage') }}>
      <SandboxFlow />
    </FlowGate>
  );
}

function SandboxFlow() {
  const query = useQuery();
  const [initial] = useState(() => ({ server: query.get('server') ?? '', image: query.get('image') ?? '' }));
  const flow = useFlowRun('Sandbox');
  const servers = useRead(() => read('ListMicrosandboxServers'), [], { fallback: [] });
  const list = servers.value ?? [];
  const asking = servers.value === undefined && !servers.fault;
  const anyAvailable = list.some((s) => s.available);
  // the one chosen while it can run sandboxes, else the first that can
  const [picked, setPicked] = useState(initial.server);
  const serverId = list.some((s) => s.id === picked && s.available) ? picked : (list.find((s) => s.available)?.id ?? '');
  const chosenServer = list.find((s) => s.id === serverId);

  // where to start: the list's empty state names an image (?image=python)
  const [kind, setKind] = useState<string>(IMAGES.some((x) => x.value === initial.image) ? initial.image : 'alpine');
  const [custom, setCustom] = useState('');
  const image = kind === 'other' ? custom.trim() : (IMAGES.find((x) => x.value === kind)?.image ?? 'alpine');

  const [size, setSize] = useState<SizeId>('small');
  const [cpus, setCpus] = useState(1);
  const [memory, setMemory] = useState(512);
  const [disk, setDisk] = useState(4096);
  const pickSize = (v: string) => {
    setSize(v as SizeId);
    const s = SIZES.find((x) => x.value === v);
    if (!s) return;
    setCpus(s.cpus);
    setMemory(s.memory_mib);
    setDisk(s.root_disk_mib);
  };
  const exact = (set: (v: number) => void) => (v: number) => {
    set(v);
    setSize('custom');
  };

  // its name: the image's, numbered (alpine-1, alpine-2), unless one is typed; the one this flow made keeps its name
  const sandboxes = useList('Sandbox');
  const suggested = freeName(image, (n) => sandboxes.some((s) => s.name === n && s.id !== flow.made?.id));
  const name = useName('Sandbox', suggested);
  const [command, setCommand] = useState('');
  const [ports, setPorts] = useState('');
  const [online, setOnline] = useState(true);
  const [deployNow, setDeployNow] = useState(true);
  // a link that names both the server and the image (the list's quick boot, More settings) opens on the size
  const [step, setStep] = useState(() => (initial.server && initial.image ? 2 : 0));

  // something was entered (what a deep link chose is not): leaving asks first
  const [touched, setTouched] = useState(false);
  const touching =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A) => {
      setTouched(true);
      f(...a);
    };
  const dirty = touched || step > 0 || !!name.name;

  const sizeWords = t('sandbox.cpusVcpuMemwordsMemwords2Disk', { cpus, memWords: memWords(memory), memWords2: memWords(disk) });

  // ---------------------------------------------------------------- what is still needed, by step
  const needs: (Need & { why: string })[] = [];
  if (!flow.made) {
    if (!chosenServer?.available)
      needs.push({
        key: 'server',
        step: 'server',
        what: !asking && !anyAvailable ? t('sandbox.aServerThatRunsSandboxes') : t('sandbox.needAServer'),
        why: !anyAvailable ? t('sandbox.noServerCanRunSandboxes') : t('sandbox.chooseAServer'),
      });
    if (!image) needs.push({ key: 'image', step: 'image', what: t('parts.needAnImage'), why: t('sandbox.nameAnImage') });
    if (name.problem) needs.push({ key: 'name', step: 'review', what: name.need, why: name.problem });
  }
  const whyOf = (s: StepId) => needs.find((n) => n.step === s)?.why;
  /** open a step: the first one before it that still wants something, else it */
  const goStep = (id: string) => {
    const i = STEPS.indexOf(id as StepId);
    if (i < 0) return;
    const first = STEPS.findIndex((s, j) => j < i && whyOf(s));
    setStep(first >= 0 ? first : i);
  };

  const create = async () => {
    const config = {
      server_id: serverId,
      image,
      cpus,
      memory_mib: memory,
      root_disk_mib: disk,
      command: command.trim(),
      ports: ports
        .split(/[,\s]+/)
        .filter(Boolean)
        .join('\n'),
      network: { enabled: online, allow: [], deny: [] },
    };
    const s = await write('CreateSandbox', { name: name.final, config });
    name.setMade(s.id);
    return { id: s.id, name: s.name ?? name.final };
  };
  const finish = () => flow.begin(create, deployNow ? (id) => ({ name: 'DeploySandbox', params: { sandbox: id } }) : undefined);

  // ---------------------------------------------------------------- the steps
  const serverStep: FlowStep = {
    id: 'server',
    title: t('sandbox.server'),
    ask: t('sandbox.whereTheMicrovmRunsLinux'),
    done: chosenServer?.name,
    waiting: asking ? t('sandbox.askingTheServers') : undefined,
    why: asking ? undefined : whyOf('server'),
    body: (
      <div className="grid min-w-0 gap-3">
        {/* said plainly in the step, not only in the line under it */}
        {!asking && list.length && !anyAvailable ? (
          <Notice tone="warn">
            <span className="grid gap-0.5">
              <span className="font-medium">{t('sandbox.noServerCanRunSandboxes2')}</span>
              <span>
                <Msg k="sandbox.aSandboxNeedsAServer" values={{ MSB_INSTALL, code: (inner) => <Token>{inner}</Token> }} />
              </span>
            </span>
          </Notice>
        ) : null}
        {list.length ? (
          <Choices label={t('sandbox.server')} value={serverId} onChange={touching(setPicked)} min={300} fit>
            {list.map((s) => (
              <Choice
                key={s.id}
                value={s.id}
                icon={TYPE_ICON.Server}
                title={s.name}
                aside={s.available ? `msb ${s.version ?? '?'}` : undefined}
                line={s.available ? [t('count.sandbox', { n: s.sandboxes }), platformWords(s)].filter(Boolean).join(' · ') : undefined}
                why={s.available ? undefined : (saidOr(s.reason, s.reason_said) ?? t('sandbox.cannotRunSandboxes'))}
              />
            ))}
          </Choices>
        ) : servers.fault ? null : (
          <p className="text-ui text-muted-foreground">{asking ? t('sandbox.askingTheServers') : t('sandbox.noServersYouMayPut')}</p>
        )}
      </div>
    ),
  };
  const imageStep: FlowStep = {
    id: 'image',
    title: t('sandbox.image'),
    ask: t('sandbox.anyOciImageItBoots'),
    done: image ? <span className="font-mono">{image}</span> : undefined,
    why: whyOf('image'),
    body: (
      <div className="grid min-w-0 gap-3">
        <Choices label={t('sandbox.image')} value={kind} onChange={touching(setKind)} min={240}>
          {IMAGES.map((x) => (
            <Choice
              key={x.value}
              value={x.value}
              icon={x.value === 'other' ? LayersIcon : TYPE_ICON.Sandbox}
              title={x.title()}
              aside={x.image ? <span className="font-mono">{x.image}</span> : undefined}
              line={x.line()}
            />
          ))}
        </Choices>
        {kind === 'other' ? (
          <Field className="max-w-md">
            <FieldLabel>{t('sandbox.image')}</FieldLabel>
            <Input
              value={custom}
              onValueChange={(v) => touching(setCustom)(String(v))}
              // i18n-ignore: an image's address
              placeholder="ghcr.io/org/app:tag"
              className="font-mono"
              spellCheck={false}
              autoComplete="off"
              autoFocus
            />
            <FieldDescription>{t('sandbox.nameTagFromDockerHub')}</FieldDescription>
          </Field>
        ) : null}
      </div>
    ),
  };
  const sizeStep: FlowStep = {
    id: 'size',
    title: t('sandbox.size'),
    ask: t('sandbox.vcpusAndMemoryItBoots'),
    done: sizeWords,
    body: (
      <div className="grid min-w-0 gap-3">
        <Choices label={t('sandbox.size')} value={size} onChange={touching(pickSize)} min={200} fit>
          {SIZES.map((x) => (
            <Choice
              key={x.value}
              value={x.value}
              icon={MemoryChipIcon}
              title={x.title()}
              line={t('sandbox.cpusVcpuMemwordsMemwords2Disk', {
                cpus: x.cpus,
                memWords: memWords(x.memory_mib),
                memWords2: memWords(x.root_disk_mib),
              })}
            />
          ))}
        </Choices>
        {/* the exact size, one press away */}
        <FlowMore title={t('sandbox.exactSize')} line={sizeWords} defaultOpen={size === 'custom'}>
          <div className="flex flex-wrap gap-4">
            {/* the unit's own name, the same in every language */}
            <SizeField label="vCPUs" value={cpus} onChange={touching(exact(setCpus))} min={1} max={64} />
            <SizeField
              label={t('sandbox.memory')}
              value={memory}
              onChange={touching(exact(setMemory))}
              min={128}
              step={128}
              unit={t('sandbox.mib')}
            />
            <SizeField
              label={t('sandbox.rootDisk')}
              value={disk}
              onChange={touching(exact(setDisk))}
              min={512}
              step={1024}
              unit={t('sandbox.mib')}
            />
          </div>
        </FlowMore>
      </div>
    ),
  };
  const reviewStep: FlowStep = {
    id: 'review',
    title: t('sandbox.nameAndRun'),
    ask: t('sandbox.nothingIsMadeUntilYou'),
    done: name.final,
    why: whyOf('review'),
    body: (
      <div className="grid min-w-0 gap-4">
        <NameField n={{ ...name, setName: touching(name.setName) }} description={t('sandbox.alsoWhatMsbCallsIt')} />
        <SwitchRow on={deployNow} onChange={touching(setDeployNow)} title={t('sandbox.deployNow')} line={t('sandbox.bootItAsSoonAs')} />
        {/* how it runs keeps a default that works: one press away */}
        <FlowMore
          title={t('sandbox.commandPortsAndNetwork')}
          line={[
            command.trim() ? t('sandbox.itsOwnCommand') : t('sandbox.waitsForCommands'),
            ports.trim() ? t('sandbox.portsPorts', { ports: ports.trim() }) : t('sandbox.noPorts'),
            online ? t('sandbox.thePublicInternet2') : t('sandbox.noWayOut2'),
          ].join(' · ')}
        >
          <div className="grid gap-4">
            <Field className="max-w-xl">
              <FieldLabel>{t('sandbox.command')}</FieldLabel>
              <Input
                value={command}
                onValueChange={(v) => touching(setCommand)(String(v))}
                placeholder={t('sandbox.nothingItBootsAndWaits')}
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
              <FieldDescription>{t('sandbox.itsMainProcessRunWith')}</FieldDescription>
            </Field>
            <Field className="max-w-xl">
              <FieldLabel>{t('sandbox.ports')}</FieldLabel>
              <Input
                value={ports}
                onValueChange={(v) => touching(setPorts)(String(v))}
                placeholder="8000:8000"
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
              <FieldDescription>{t('sandbox.hostGuestSeveralWithCommas')}</FieldDescription>
            </Field>
            <SwitchRow
              on={online}
              onChange={touching(setOnline)}
              title={t('sandbox.outboundInternet')}
              line={t('sandbox.thePublicInternetNotPrivate')}
            />
          </div>
        </FlowMore>
      </div>
    ),
  };

  // ---------------------------------------------------------------- "The new sandbox"
  const rows: SummaryRow[] = [];
  if (chosenServer)
    rows.push({ key: 'server', label: t('sandbox.server'), value: chosenServer.name, step: 'server', icon: TYPE_ICON.Server });
  else
    rows.push({
      key: 'server',
      label: t('sandbox.server'),
      value: t('sandbox.oneThatRunsMicrosandbox'),
      icon: TYPE_ICON.Server,
      later: t('sandbox.step1'),
    });
  if (image) rows.push({ key: 'image', label: t('sandbox.image'), value: <span className="font-mono">{image}</span>, step: 'image' });
  rows.push({ key: 'size', label: t('sandbox.size'), value: sizeWords, step: 'size', icon: MemoryChipIcon });
  rows.push({
    key: 'network',
    label: t('sandbox.network'),
    value: online ? t('sandbox.thePublicInternet') : t('sandbox.noWayOut'),
    step: 'review',
    icon: online ? GlobeIcon : LockIcon,
  });
  if (ports.trim())
    rows.push({
      key: 'ports',
      label: t('sandbox.ports'),
      value: <span className="font-mono">{ports.trim()}</span>,
      step: 'review',
      icon: PlugIcon,
    });
  if (command.trim())
    rows.push({
      key: 'command',
      label: t('sandbox.command'),
      value: <span className="font-mono">{command.trim()}</span>,
      step: 'review',
      icon: TerminalIcon,
    });
  rows.push({
    key: 'deploy',
    label: t('sandbox.onceItIsMade'),
    value: deployNow ? t('sandbox.bootsAtOnce') : t('sandbox.waitsForYouToBoot'),
    step: 'review',
    icon: RocketIcon,
  });

  return (
    <FlowPage
      type="Sandbox"
      title={t('sandbox.newSandbox')}
      sub={t('sandbox.aMicrovmFromAnyImage')}
      phase={flow.phase}
      dirty={dirty && !flow.made}
      side={
        <Summary
          type="Sandbox"
          name={name.final}
          sub={chosenServer ? t('sandbox.sandboxOnName', { name: chosenServer.name }) : t('sandbox.aSandbox')}
          flow={flow}
          rows={rows}
          needs={needs}
          goStep={goStep}
        />
      }
    >
      {flow.phase === 'form' ? (
        <>
          {servers.fault ? <FaultNotice of={servers} /> : null}
          <FlowSteps
            label={t('sandbox.newSandbox')}
            steps={[serverStep, imageStep, sizeStep, reviewStep]}
            step={step}
            onStep={setStep}
            finish={deployNow ? t('sandbox.createAndDeploy') : t('sandbox.createSandbox')}
            onFinish={finish}
          />
        </>
      ) : (
        <RunView
          run={flow}
          type="Sandbox"
          doing={
            flow.phase === 'creating'
              ? t('sandbox.creatingTheSandbox')
              : t('sandbox.bootingImageOnName', { image, name: chosenServer?.name ?? t('sandbox.theServer') })
          }
          done={flow.update ? t('sandbox.runningOpeningTheSandbox') : t('sandbox.madeOpeningTheSandbox')}
          failed={t('sandbox.theDeployFailedTheSandbox')}
          actions={
            flow.phase === 'failed' && flow.made ? (
              <Button variant="outline" onClick={flow.open}>
                {t('sandbox.openTheSandbox')}
              </Button>
            ) : undefined
          }
        />
      )}
    </FlowPage>
  );
}

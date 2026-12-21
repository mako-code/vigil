/**
 * The image flow's step 3 (AppNewImage.tsx): the container, each part with a default that works (its ports, its
 * environment, then volumes, restart, network and command folded under one line), and whether it deploys now.
 */
import { ArrowRightIcon, CloseIcon, GlobeIcon, LockIcon, PlusIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { Switch } from '@/etro/ui/switch';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { EnvironmentEditor } from '../app-new/Environment';
import { cn } from '@/etro/lib/utils';
import { kvId } from '../../components/KeyValueEditor';
import { FlowMore, Part, type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { SelectInput, TextInput } from '../app-new/parts';
import { DeployNow } from '../app-new/ReviewStep';
import { RESTARTS, restartWord, type PortRow, type Restart, type VolRow, type ImageDraft } from './draft';

const PROTOCOLS = [
  { value: 'tcp' as const, label: 'TCP' },
  { value: 'udp' as const, label: 'UDP' },
];

/** host port → container port rows, each checked against the server and the others, public or kept on the server */
function Ports({ d }: { d: ImageDraft }) {
  const { serverName, ports, setPorts, network, portIssue } = d;
  const set = (id: string, patch: Partial<PortRow>) => setPorts(ports.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  return (
    <Part
      title={t('apps.ports')}
      line={
        network === 'host'
          ? t('apps.onTheHostNetworkThe')
          : ports.length
            ? d.offline
              ? t('apps.checkPortsLater')
              : t('apps.hostPortContainerPortChecked', { serverName })
            : t('apps.nonePublishedOtherContainersOn')
      }
      aside={
        <Button variant="ghost" size="sm" onClick={() => setPorts([...ports, { id: kvId(), host: '', container: '', protocol: 'tcp' }])}>
          <PlusIcon aria-hidden="true" />
          {t('apps.addAPort')}
        </Button>
      }
    >
      <ul className="grid gap-3">
        {ports.map((r, i) => {
          const issue = portIssue(r, i);
          return (
            <li key={r.id} className="grid gap-1.5">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
                <TextInput
                  bare
                  label={t('apps.hostPort')}
                  value={r.host}
                  onInput={(v) => set(r.id, { host: v.trim() })}
                  placeholder={t('apps.anyFree')}
                  mono
                  warn={issue?.field === 'host'}
                />
                <ArrowRightIcon aria-hidden="true" className="mt-2 size-4 text-muted-foreground" />
                <TextInput
                  bare
                  label={t('apps.containerPort')}
                  value={r.container}
                  onInput={(v) => set(r.id, { container: v.trim() })}
                  placeholder="80"
                  mono
                  warn={issue?.field === 'container'}
                />
                <div className="col-span-3 flex items-center justify-end gap-2 sm:col-span-1">
                  <Select<'tcp' | 'udp'> items={PROTOCOLS} value={r.protocol} onValueChange={(v) => v && set(r.id, { protocol: v })}>
                    <SelectTrigger aria-label={t('apps.protocol')} className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PROTOCOLS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('apps.removeThisPort')}
                    onClick={() => setPorts(ports.filter((x) => x.id !== r.id))}
                  >
                    <CloseIcon aria-hidden="true" />
                  </Button>
                </div>
              </div>
              {network !== 'host' && r.container.trim() ? (
                <p className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
                  {r.bind
                    ? t('apps.onServernameOnlyBind', { serverName, bind: r.bind })
                    : t('apps.publicEveryAddressOfServername', { serverName })}
                  <Button variant="ghost" size="xs" onClick={() => set(r.id, { bind: r.bind ? undefined : '127.0.0.1' })}>
                    {r.bind ? <GlobeIcon aria-hidden="true" /> : <LockIcon aria-hidden="true" />}
                    {r.bind ? t('apps.makeItPublic') : t('apps.keepItOnTheServer')}
                  </Button>
                </p>
              ) : null}
              {issue ? (
                <p
                  role="alert"
                  className={cn(
                    'flex flex-wrap items-center gap-x-2 text-meta',
                    issue.suggest ? 'text-warning-text' : 'text-destructive-text',
                  )}
                >
                  {issue.text}
                  {issue.suggest ? (
                    <Button variant="ghost" size="xs" onClick={() => set(r.id, { host: String(issue.suggest) })}>
                      {t('apps.useSuggest', { suggest: issue.suggest })}
                    </Button>
                  ) : null}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Part>
  );
}

/** the rest keeps a default that works: one press away, said in a line until then */
function MoreSettings({ d }: { d: ImageDraft }) {
  const { networks, volumes, setVolumes, restart, setRestart, network, setNetwork, command, setCommand, volSource, volIssue, volLines } = d;
  /** what the folded part holds now, in a line: "1 volume · unless stopped · bridge" */
  const moreWords = [
    volLines.length ? t('count.volume', { n: volLines.length }) : t('apps.noVolumes'),
    restart === 'no' ? t('apps.neverRestarts') : t('apps.restartsHow', { how: restart }),
    !network ? t('apps.appsOwnNetworkLower') : t('apps.networkName', { name: network }),
    command.trim() ? t('apps.itsOwnCommand') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const setVol = (id: string, patch: Partial<VolRow>) => setVolumes(volumes.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  // a volume that needs a fix opens the fold by itself (the step opened again for it draws the fold anew)
  const wants = volumes.some((v) => !!volIssue(v) && !!(v.source || v.target || v.auto));
  return (
    <FlowMore title={t('apps.volumesRestartNetworkAndCommand')} line={moreWords} defaultOpen={wants}>
      <div className="grid gap-5">
        <Part
          title={t('apps.volumes')}
          line={volumes.length ? t('apps.aNamedVolumeOrA') : t('apps.noneWhatTheContainerWrites')}
          aside={
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setVolumes([
                  ...volumes,
                  { id: kvId(), source: '', auto: volumes.some((v) => v.auto === 'data') ? undefined : 'data', target: '', ro: false },
                ])
              }
            >
              <PlusIcon aria-hidden="true" />
              {t('apps.addAVolume')}
            </Button>
          }
        >
          <ul className="grid gap-3">
            {volumes.map((v) => {
              const issue = volIssue(v);
              return (
                <li key={v.id} className="grid gap-1.5">
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
                    <TextInput
                      bare
                      label={t('apps.volumeOrFolderOnThe')}
                      value={volSource(v)}
                      onInput={(s) => setVol(v.id, { source: s, auto: undefined })}
                      placeholder={t('apps.dataOrSrvApp')}
                      mono
                    />
                    <ArrowRightIcon aria-hidden="true" className="mt-2 size-4 text-muted-foreground" />
                    <TextInput
                      bare
                      label={t('apps.pathInTheContainer')}
                      value={v.target}
                      onInput={(s) => setVol(v.id, { target: s.trim() })}
                      placeholder={t('apps.data')}
                      mono
                    />
                    <div className="col-span-3 flex items-center justify-end gap-2 sm:col-span-1">
                      <label className="flex items-center gap-2 text-ui">
                        <Switch checked={v.ro} onCheckedChange={(ro) => setVol(v.id, { ro })} />
                        {t('apps.readOnly')}
                      </label>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('apps.removeThisVolume')}
                        onClick={() => setVolumes(volumes.filter((x) => x.id !== v.id))}
                      >
                        <CloseIcon aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  {issue && (v.source || v.target || v.auto) ? (
                    <p role="alert" className="text-meta text-destructive-text">
                      {issue}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Part>
        {/* how it runs, read down */}
        <div className="grid gap-1.5">
          <span className="text-ui font-medium">{t('apps.restart')}</span>
          <SegmentedControl<Restart>
            aria-label={t('apps.restart')}
            value={restart}
            onValueChange={setRestart}
            className="justify-self-start"
          >
            {RESTARTS.map((r) => (
              <SegmentedControlItem key={r} value={r}>
                {restartWord(r)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        <SelectInput
          className="max-w-sm"
          label={t('apps.network')}
          value={network}
          onChange={setNetwork}
          options={[...new Set(['bridge', '', 'host', 'none', ...(d.offline ? [] : (networks.value ?? [])).map((n) => n.name)])].map(
            (n) => ({
              value: n,
              label: n ? n : t('apps.theAppsOwnNetwork'),
            }),
          )}
        />
        <TextInput label={t('apps.command')} value={command} onInput={setCommand} placeholder={t('apps.theImageSOwn')} mono />
      </div>
    </FlowMore>
  );
}

function ContainerBody({ d }: { d: ImageDraft }) {
  return (
    <div className="grid gap-6">
      <Ports d={d} />
      <Part title={t('apps.environment')} line={t('apps.nameInAValueUses')}>
        <EnvironmentEditor data={d.environment} storePastedSecrets />
      </Part>
      <MoreSettings d={d} />
      <DeployNow offline={d.offline} on={d.deployNow} onChange={d.setDeployNow} />
    </div>
  );
}

export const containerStep = (d: ImageDraft): FlowStep => ({
  id: 'container',
  title: t('apps.container'),
  ask: t('apps.eachHasADefaultThat'),
  done: [d.portWords.length ? d.portWords.join(', ') : t('apps.nonePublished'), restartWord(d.restart)].join(' · '),
  body: <ContainerBody d={d} />,
  why: d.whys.container,
  whyShown: d.environment.invalid && d.whys.container === d.environment.why,
});

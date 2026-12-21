/**
 * Settings › Build machines (admins): where a build runs when it is not one of the fleet's servers. A machine is an
 * agent at an address (Core dials it with its key for each build, the key pinned at first contact) or an AWS instance
 * started for each build and terminated after it. The machines as a table in a card; a machine has no page: a press
 * opens it under its row (where it points, what builds run on it, its last use, why it failed; Try it, Change and
 * Remove at its end). A new one, and a change, is a dialog. A build picks its machine in its own settings (Runs on); a
 * machine takes builds an admin set up unless it says any build may run there. Beside the list: what a machine is given.
 */
import { useId, useState, type ReactNode } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Textarea } from '@/etro/ui/textarea';
import { BoltIcon, CheckIcon, CloudIcon, PencilIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, type WriteResult, read, write, ApiError } from '../../lib/api';
import { ago } from '../../lib/format';
import { A } from '../../lib/router';
import { useRead } from '../../lib/reads';
import { TYPE_ICON } from '../../lib/icons';
import { Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import { machineKindWords, refreshBuildMachines } from '../../components/RunsOn';
import {
  act,
  AdminOnly,
  Chip,
  ItemTable,
  NameCell,
  SettingsPage,
  Tile,
  useChoice,
  useOnFinished,
  useSettingsFact,
  type Opened,
} from './kit';
import { SwitchRow } from './switch-row';
import { fmt, t } from '../../i18n';

type Kind = Machine['kind'];
type Machine = Extract<ReadResult<'ListBuildMachines'>[number], { state: string }>;
type Tried = WriteResult<'TestBuildMachine'>;

const NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const instanceWords = (m: Extract<Machine, { kind: 'aws' }>) => t('settings.bmInstanceIn', { type: m.instance_type, region: m.region });
const where = (m: Machine) => (m.kind === 'agent' ? m.address || '—' : instanceWords(m));
const lastUsed = (m: Machine) => (m.last_used_at ? ago(m.last_used_at) : t('settings.notYet'));

export function BuildsPage() {
  return (
    <AdminOnly title={t('settings.buildMachines')}>
      <Machines />
    </AdminOnly>
  );
}

function Machines() {
  const list = useRead(async () => (await read('ListBuildMachines')).filter((m) => 'state' in m), [], { fallback: [] });
  useSettingsFact('machines', list.fault ? undefined : list.value?.length);
  // a change made elsewhere (another admin, the CLI) is read in as it finishes
  useOnFinished(['CreateBuildMachine', 'UpdateBuildMachine', 'DeleteBuildMachine'], list.refetch);
  const all = list.value ?? [];
  const choice = useChoice();
  // the dialog: a new machine or a change of one; `n` starts its form afresh each time it opens
  const [editing, setEditing] = useState<{ open: boolean; machine?: Machine; n: number }>({ open: false, n: 0 });
  const edit = (machine?: Machine) => setEditing((e) => ({ open: true, machine, n: e.n + 1 }));
  // what the last Try it said of each machine: an AWS machine keeps no error of its own
  const [tried, setTried] = useState<Record<string, Tried>>({});
  const { ask, Asking } = useAsk();
  const changed = (name?: string) => {
    list.refetch();
    refreshBuildMachines();
    if (name) choice.choose(name);
  };
  const remove = async (m: Machine) => {
    const ok = await ask({
      title: t('settings.removeName', { name: m.name }),
      body: m.builds ? t('settings.bmStillUsed', { n: m.builds }) : t('settings.bmRemoveLine'),
      confirm: t('settings.bmRemove'),
      cancel: t('settings.bmKeepMachine'),
      danger: true,
    });
    if (!ok) return;
    choice.choose(null);
    await act(() => write('DeleteBuildMachine', { name: m.name }), t('settings.bmRemoved', { name: m.name }));
    changed();
  };
  const whyFailed = (m: Machine) => m.last_error || (tried[m.name]?.ok === false ? tried[m.name]!.message : undefined);
  const opened = (m: Machine): Opened => {
    const why = whyFailed(m);
    const facts: [ReactNode, ReactNode][] = [[t('settings.bmKind'), machineKindWords(m.kind)]];
    if (m.kind === 'agent') facts.push([t('settings.address'), m.address ? <Mono copy={m.address}>{m.address}</Mono> : '—']);
    else {
      facts.push([t('settings.bmInstance'), instanceWords(m)], [t('settings.bmImage'), <Mono>{m.ami_id || '—'}</Mono>]);
      if (!m.aws_credentials)
        facts.push([t('settings.bmCredentials'), <span className="text-warning-text">{t('settings.bmNoCredentials')}</span>]);
    }
    facts.push(
      [
        t('settings.bmAgentKey'),
        m.public_key ? <Mono copy={m.public_key}>{`${m.public_key.slice(0, 24)}…`}</Mono> : t('settings.bmKeyFirstContact'),
      ],
      [t('settings.bmWhoMayUse'), m.any_build ? t('settings.bmAnyBuildLine') : t('settings.bmAdminsLine')],
      [t('settings.bmColBuilds'), m.builds ? t('count.build', { n: m.builds }) : t('settings.none')],
      [t('settings.bmColLastUsed'), lastUsed(m)],
    );
    // Core's own words (English): the agent's error, or what EC2 said to the last try
    if (why)
      facts.push([
        t('settings.whyItFailed'),
        <span lang="en" className="text-destructive-text">
          {why}
        </span>,
      ]);
    return {
      label: t('settings.bmTheMachine', { name: m.name }),
      facts,
      actions: (
        <MachineActions
          machine={m}
          onTried={(r) => {
            setTried((x) => ({ ...x, [m.name]: r }));
            list.refetch();
          }}
          onChange={() => edit(m)}
          onRemove={() => void remove(m)}
        />
      ),
    };
  };
  return (
    <SettingsPage
      title={t('settings.buildMachines')}
      description={t('settings.bmSub')}
      actions={
        <Button onClick={() => edit()}>
          <PlusIcon aria-hidden="true" />
          {t('settings.bmNew')}
        </Button>
      }
      side={<About />}
    >
      <ItemTable<Machine>
        label={t('settings.bmMachines')}
        title={t('settings.bmMachines')}
        facts={list.value && !list.fault ? (all.length ? t('settings.bmCount', { n: all.length }) : t('settings.noneYet2')) : undefined}
        columns={[
          { label: t('settings.bmColMachine') },
          { label: t('settings.bmColWhere'), wide: true },
          { label: t('settings.bmColBuilds'), wide: true, num: true },
          { label: t('settings.bmColLastUsed'), wide: true },
        ]}
        rows={all}
        keyOf={(m) => m.name}
        of={list}
        choice={choice}
        opened={opened}
        empty={
          list.loading && !list.value ? (
            t('settings.bmReading')
          ) : (
            <span className="grid gap-0.5">
              <span className="font-medium text-foreground">{t('settings.bmEmptyTitle')}</span>
              <span>{t('settings.bmEmptyLine')}</span>
            </span>
          )
        }
        cells={(m, open) => [
          <NameCell
            lead={
              <Tile
                icon={m.kind === 'aws' ? CloudIcon : TYPE_ICON.Build}
                tone={whyFailed(m) ? 'fail' : m.state === 'Ok' ? 'mark' : undefined}
              />
            }
            name={m.name}
            open={open}
            onOpen={() => choice.toggle(m.name)}
            beside={
              whyFailed(m) ? (
                <Chip tone="fail">{t('settings.bmFailedLastTime')}</Chip>
              ) : m.any_build ? (
                <Chip tone="quiet">{t('settings.bmAnyBuild')}</Chip>
              ) : null
            }
            sub={
              <>
                {m.description || machineKindWords(m.kind)}
                {/* on a phone the Where column goes: where it points comes under its name */}
                <span className="sm:hidden"> · {where(m)}</span>
              </>
            }
          />,
          <span className={cn('block truncate', m.kind === 'agent' && 'font-mono text-meta')} title={where(m)}>
            {where(m)}
          </span>,
          fmt().int(m.builds),
          lastUsed(m),
        ]}
      />
      <MachineDialog
        open={editing.open}
        key={editing.n}
        machine={editing.machine}
        onClose={() => setEditing((e) => ({ ...e, open: false }))}
        onSaved={(name) => {
          setEditing((e) => ({ ...e, open: false }));
          setTried((x) => {
            const { [name]: _gone, ...rest } = x;
            return rest;
          });
          changed(name);
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

/** An open machine's actions: Try it (its words follow the try), Change, Remove. */
function MachineActions({
  machine,
  onTried,
  onChange,
  onRemove,
}: {
  machine: Machine;
  onTried: (r: Tried) => void;
  onChange: () => void;
  onRemove: () => void;
}) {
  const w = useWork();
  const tryIt = () =>
    void w.run(async () => {
      let r: Tried;
      try {
        r = await write('TestBuildMachine', { name: machine.name });
      } catch (e) {
        r = { ok: false, message: e instanceof ApiError ? e.message : String(e) };
      }
      onTried(r);
      if (!r.ok) throw new Error(r.message);
    });
  return (
    <>
      <Button variant="outline" size="sm" working={w.working} seal={w.seal} onClick={tryIt}>
        <BoltIcon aria-hidden="true" />
        {w.status === 'working'
          ? t('settings.bmTrying')
          : w.status === 'done'
            ? t('settings.bmAnswered')
            : w.status === 'failed'
              ? t('settings.bmNoAnswer')
              : t('settings.bmTry')}
      </Button>
      <Button variant="ghost" size="sm" onClick={onChange}>
        <PencilIcon aria-hidden="true" />
        {t('settings.bmChange')}
      </Button>
      <Button variant="ghost" size="sm" onClick={onRemove}>
        <TrashIcon aria-hidden="true" />
        {t('settings.remove')}
      </Button>
    </>
  );
}

/** What a build machine is given, and where a build picks it. */
function About() {
  return (
    <Section title={t('settings.bmWhatItGets')}>
      <div className="grid gap-3 text-ui text-muted-foreground">
        <p>{t('settings.bmWhatItGetsLine')}</p>
        <p>{t('settings.bmPickInBuild')}</p>
        <A href="/builds" className={buttonVariants({ variant: 'outline', size: 'sm', className: 'justify-self-start' })}>
          {t('settings.bmOpenBuilds')}
        </A>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- the dialog

/** The dialog's fields, as typed (numbers and the security groups as text until saved). */
interface Form {
  kind: Kind;
  name: string;
  description: string;
  any_build: boolean;
  public_key: string;
  insecure_tls: boolean;
  address: string;
  region: string;
  instance_type: string;
  disk_gb: string;
  agent_port: string;
  ami_id: string;
  subnet_id: string;
  key_pair_name: string;
  security_group_ids: string;
  user_data: string;
  assign_public_ip: boolean;
  reach_by_public_ip: boolean;
  tls: boolean;
}
/** a new machine starts here (Core's defaults for each kind) */
const DEFAULTS: Form = {
  kind: 'agent',
  name: '',
  description: '',
  any_build: false,
  public_key: '',
  insecure_tls: false,
  address: '',
  region: 'us-east-1',
  instance_type: 'c5.2xlarge',
  disk_gb: '20',
  agent_port: '8461',
  ami_id: '',
  subnet_id: '',
  key_pair_name: '',
  security_group_ids: '',
  user_data: '',
  assign_public_ip: true,
  reach_by_public_ip: false,
  tls: false,
};
function formOf(m?: Machine): Form {
  if (!m) return DEFAULTS;
  const form = {
    ...DEFAULTS,
    kind: m.kind,
    name: m.name,
    description: m.description,
    any_build: m.any_build,
    public_key: m.public_key,
    insecure_tls: m.insecure_tls,
  };
  if (m.kind === 'agent') return { ...form, address: m.address };
  return {
    ...form,
    region: m.region,
    instance_type: m.instance_type,
    disk_gb: String(m.disk_gb),
    agent_port: String(m.agent_port),
    ami_id: m.ami_id,
    subnet_id: m.subnet_id,
    key_pair_name: m.key_pair_name,
    security_group_ids: m.security_group_ids.join(', '),
    user_data: m.user_data,
    assign_public_ip: m.assign_public_ip,
    reach_by_public_ip: m.reach_by_public_ip,
    tls: m.tls,
  };
}

/** what Core is sent: the kind's own fields only */
function bodyOf(f: Form) {
  const base = {
    kind: f.kind,
    description: f.description,
    any_build: f.any_build,
    public_key: f.public_key.trim(),
    insecure_tls: f.insecure_tls,
  };
  if (f.kind === 'agent') return { ...base, address: f.address.trim() };
  return {
    ...base,
    region: f.region.trim(),
    instance_type: f.instance_type.trim(),
    disk_gb: Number(f.disk_gb) || 20,
    ami_id: f.ami_id.trim(),
    subnet_id: f.subnet_id.trim(),
    key_pair_name: f.key_pair_name.trim(),
    assign_public_ip: f.assign_public_ip,
    reach_by_public_ip: f.reach_by_public_ip,
    security_group_ids: f.security_group_ids
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean),
    user_data: f.user_data,
    agent_port: Number(f.agent_port) || 8461,
    tls: f.tls,
  };
}

/** A new machine, or a change of one: its kind and where it points (its name stays once it is made). */
function MachineDialog({
  open,
  machine,
  onClose,
  onSaved,
}: {
  open: boolean;
  machine?: Machine;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [f, setF] = useState<Form>(() => formOf(machine));
  const [error, setError] = useState('');
  const w = useWork();
  const kindLabel = useId();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    setError('');
  };
  const text = (k: keyof Form) => (v: unknown) => set(k, String(v) as never);
  const name = machine?.name ?? f.name.trim();
  const nameIssue = !machine && f.name && !NAME.test(f.name) ? t('settings.bmNameRule') : '';
  // why it cannot be saved yet: the first thing missing
  const why =
    !machine && !f.name.trim()
      ? t('settings.bmNeedsName')
      : nameIssue
        ? nameIssue
        : f.kind === 'aws'
          ? f.region.trim()
            ? undefined
            : t('settings.bmNeedsRegion')
          : f.address.trim()
            ? undefined
            : t('settings.bmNeedsAddress');
  const save = () => {
    if (why || w.working) return;
    void w.run(async () => {
      try {
        if (machine) await write('UpdateBuildMachine', { name, machine: bodyOf(f) });
        else await write('CreateBuildMachine', { name, machine: bodyOf(f) });
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
        throw e;
      }
      onSaved(name);
    });
  };
  const toggle = (k: 'insecure_tls' | 'any_build' | 'assign_public_ip' | 'reach_by_public_ip' | 'tls', label: string, line?: string) => (
    <SwitchRow label={label} line={line} checked={f[k]} onChange={(v) => set(k, v)} />
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{machine ? t('settings.bmChangeName', { name: machine.name }) : t('settings.bmNew')}</DialogTitle>
          <DialogDescription>{t('settings.bmDialogLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {machine ? null : (
            <Field invalid={!!nameIssue}>
              <FieldLabel>{t('settings.bmName')}</FieldLabel>
              <Input
                value={f.name}
                onValueChange={text('name')}
                placeholder="aws-large" // i18n-ignore: an example name
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!!nameIssue || undefined}
              />
              {nameIssue ? (
                <p role="alert" className="text-meta text-destructive-text">
                  {nameIssue}
                </p>
              ) : (
                <FieldDescription>{t('settings.bmNameLine')}</FieldDescription>
              )}
            </Field>
          )}
          <div className="grid gap-2">
            <span id={kindLabel} className="text-ui font-medium text-foreground">
              {t('settings.bmKind')}
            </span>
            <SegmentedControl<Kind>
              aria-labelledby={kindLabel}
              value={f.kind}
              onValueChange={(v) => set('kind', v)}
              className="justify-self-start"
            >
              <SegmentedControlItem value="agent">{t('build.machineAgent')}</SegmentedControlItem>
              <SegmentedControlItem value="aws">{t('build.machineAws')}</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <Field>
            <FieldLabel>{t('settings.bmDescription')}</FieldLabel>
            <Input value={f.description} onValueChange={text('description')} placeholder={t('settings.bmDescriptionHint')} />
          </Field>
          {f.kind === 'agent' ? (
            <Field>
              <FieldLabel>{t('settings.address')}</FieldLabel>
              <Input
                value={f.address}
                onValueChange={text('address')}
                placeholder="wss://build.example.com:8461" // i18n-ignore: an address
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
              />
              <FieldDescription>{t('settings.bmAddressLine')}</FieldDescription>
            </Field>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <MonoField label={t('settings.bmRegion')} value={f.region} onInput={text('region')} placeholder="eu-central-1" />
                <MonoField
                  label={t('settings.bmInstanceType')}
                  value={f.instance_type}
                  onInput={text('instance_type')}
                  placeholder="c5.2xlarge"
                />
              </div>
              <MonoField
                label={t('settings.bmImage')}
                value={f.ami_id}
                onInput={text('ami_id')}
                placeholder="ami-0123456789abcdef0"
                line={t('settings.bmImageLine', { port: f.agent_port || '8461' })}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <MonoField label={t('settings.bmDisk')} value={f.disk_gb} onInput={text('disk_gb')} numeric />
                <MonoField label={t('settings.bmAgentPort')} value={f.agent_port} onInput={text('agent_port')} numeric />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <MonoField label={t('settings.bmSubnet')} value={f.subnet_id} onInput={text('subnet_id')} placeholder="subnet-0abc" />
                <MonoField label={t('settings.bmKeyPair')} value={f.key_pair_name} onInput={text('key_pair_name')} />
              </div>
              <MonoField
                label={t('settings.bmSecurityGroups')}
                value={f.security_group_ids}
                onInput={text('security_group_ids')}
                placeholder="sg-0abc"
              />
              <Field>
                <FieldLabel>{t('settings.bmUserData')}</FieldLabel>
                <Textarea
                  value={f.user_data}
                  onValueChange={text('user_data')}
                  minRows={3}
                  maxRows={10}
                  className="font-mono"
                  spellCheck={false}
                />
              </Field>
              {toggle('assign_public_ip', t('settings.bmPublicIp'))}
              {toggle('reach_by_public_ip', t('settings.bmReachPublic'))}
              {toggle('tls', t('settings.bmTls'))}
            </>
          )}
          <MonoField label={t('settings.bmAgentKey')} value={f.public_key} onInput={text('public_key')} line={t('settings.bmKeyLine')} />
          {toggle('insecure_tls', t('settings.bmInsecure'), t('settings.bmInsecureLine'))}
          {toggle('any_build', t('settings.bmAnyBuildSwitch'), t('settings.bmAnyBuildSwitchLine'))}
          {error ? (
            <p role="alert" lang="en" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Why why={w.working ? undefined : why}>
            <Button working={w.working} seal={w.seal} onClick={save}>
              {machine ? <CheckIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
              {w.status === 'working'
                ? t('work.saving')
                : w.status === 'done'
                  ? t('settings.saved')
                  : w.status === 'failed'
                    ? t('settings.notSaved')
                    : machine
                      ? t('settings.bmSave')
                      : t('settings.bmAdd')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A field whose value is a name or an id (mono, never spell-checked), with its line under it. */
function MonoField({
  label,
  value,
  onInput,
  placeholder,
  line,
  numeric,
}: {
  label: string;
  value: string;
  onInput: (v: unknown) => void;
  placeholder?: string;
  line?: string;
  numeric?: boolean;
}) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        value={value}
        onValueChange={onInput}
        placeholder={placeholder}
        inputMode={numeric ? 'numeric' : undefined}
        className="font-mono"
        spellCheck={false}
        autoComplete="off"
      />
      {line ? <FieldDescription>{line}</FieldDescription> : null}
    </Field>
  );
}

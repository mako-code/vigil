/**
 * Settings › Onboarding keys (admins): an agent started with one dials Core and adds its own server, no inbound port
 * needed. The keys as a table in a card (each its name, whether it works, when it ends, the servers it added). A key
 * has no page: a press opens it under its row (a switch that turns it off, when it ends, what new servers get: a
 * server's settings to copy, tags, privileged; the servers it added; Delete at its end, asked first). Then the servers
 * keys added (when any) and the latest changes to keys; beside them, how a server joins. A key is shown once, as it is
 * made, with the docker run that starts such an agent (the same command Connect a server gives); after that only its
 * name and use remain.
 */
import { Token } from '../../components/app-parts';
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { KeyRoundIcon, PlusIcon, ServerIcon, TerminalIcon, TrashIcon } from '@/etro/ui/icons';
import { read, write } from '../../lib/api';
import { ago, dateTime } from '../../lib/format';
import { A } from '../../lib/router';
import { useRead } from '../../lib/reads';
import { store, useList } from '../../lib/store';
import { agentImage, outboundAgentCommand, type CoreForAgent } from '../../lib/agent-command';
import { Section } from '../../components/page';
import { TagChips } from '../../components/ListCells';
import { TagPicker } from '../../components/TagPicker';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import {
  act,
  AdminOnly,
  Chip,
  CodeBlock,
  ItemTable,
  LatestChanges,
  LinkChips,
  NameCell,
  SettingsPage,
  Tile,
  useChoice,
  useOnFinished,
  useOptimistic,
  useSettingsFact,
  type Opened,
} from './kit';
import { SwitchRow } from './switch-row';
import { Msg, t } from '../../i18n';

// ---------------------------------------------------------------- what Core answers
interface OnboardingKey {
  id: string;
  name: string;
  enabled: boolean;
  /** when it stops working (ms); 0: never */
  expires: number;
  created_at: number;
  tags?: string[];
  privileged?: boolean;
  /** a server whose settings each new server starts from ('' none) */
  copy_settings_of?: string;
  /** the servers it added: their ids */
  onboarded?: string[];
}
/** a key just made: the only time its secret is there */
interface MadeKey extends OnboardingKey {
  key: string;
}
/** a server a key added, as the page shows it */
interface Added {
  key: string;
  id: string;
  name: string;
  /** its page, while it is in the fleet */
  href?: string;
}

const DAY = 86_400_000;
/** "works for": days, 0 until it is deleted */
const WORKS_FOR = ['1', '7', '30', '90', '0'] as const;
type WorksFor = (typeof WORKS_FOR)[number];
const worksForWords: Record<WorksFor, () => string> = {
  '1': () => t('settings.aDay'),
  '7': () => t('settings.aWeek'),
  '30': () => t('settings.ays'),
  '90': () => t('settings.ays2'),
  '0': () => t('settings.untilItIsDeleted'),
};
/** the "copy settings of" choice for none */
const NONE = '-';

const expired = (k: OnboardingKey) => !!k.expires && k.expires < Date.now();
const works = (k: OnboardingKey) => k.enabled && !expired(k);

export function OnboardingPage() {
  return (
    <AdminOnly title={t('settings.onboardingKeys')}>
      <Onboarding />
    </AdminOnly>
  );
}

function Onboarding() {
  const servers = useList('Server');
  // a server a key added comes into the fleet: the keys are read again, so "Servers it added" follows
  const keys = useRead(() => read('ListOnboardingKeys'), [servers.length], { fallback: [] });
  useSettingsFact('keys', keys.fault ? undefined : keys.value?.length);
  // a key made elsewhere (Connect a server, the importer, another admin) joins the list
  useOnFinished(['CreateOnboardingKey'], keys.refetch);
  const core = useRead(() => read('GetCoreInfo'), []);
  const all = keys.value ?? [];
  const choice = useChoice();
  const { ask, Asking } = useAsk();
  // the New key dialog; `n` starts its form afresh each time it opens
  const [making, setMaking] = useState({ open: false, n: 0 });
  // the key just made, shown once; it leaves once its dialog has closed
  const [made, setMade] = useState<{ open: boolean; key: MadeKey | null }>({ open: false, key: null });

  const addedBy = (k: OnboardingKey): Added[] =>
    (k.onboarded ?? []).map((id) => {
      const s = servers.find((x) => x.id === id);
      return {
        key: k.name,
        id,
        name: s?.name ?? (id || t('settings.aServer')),
        href: s ? `/servers/${s.id}` : undefined,
      };
    });
  const added = all.flatMap(addedBy);

  const remove = async (k: OnboardingKey) => {
    const ok = await ask({
      title: t('settings.deleteName', { name: k.name }),
      body: t('settings.agentsThatHaveNotUsed'),
      confirm: t('settings.deleteKey'),
      cancel: t('settings.keepTheOnboardingKey'),
      danger: true,
    });
    if (!ok) return;
    choice.choose(null);
    keys.mutate((l) => l?.filter((x) => x.id !== k.id));
    await act(() => write('DeleteOnboardingKey', { id: k.id }), t('settings.deletedName', { name: k.name }));
    keys.refetch();
  };

  const opened = (k: OnboardingKey): Opened => {
    const by = addedBy(k);
    return {
      label: t('settings.theKeyName', { name: k.name }),
      facts: [
        [t('settings.works'), <WorksSwitch k={k} onChanged={keys.refetch} />],
        [
          t('settings.ends'),
          k.expires ? (expired(k) ? t('settings.endedAgo', { ago: ago(k.expires) }) : dateTime(k.expires)) : t('settings.never'),
        ],
        [t('settings.made'), ago(k.created_at)],
        [
          t('settings.newServersCopy'),
          k.copy_settings_of
            ? (store.nameOf('Server', k.copy_settings_of) ?? t('settings.aServer'))
            : t('settings.nothingTheyStartFromDefaults'),
        ],
        [t('settings.theirTags'), k.tags?.length ? <TagChips ids={k.tags} /> : t('settings.none')],
        [t('settings.privileged'), k.privileged ? t('settings.yesMayReKeyA') : t('settings.no')],
        [
          t('settings.serversItAdded'),
          by.length ? (
            <LinkChips
              label={t('settings.serversNameAdded', { name: k.name })}
              items={by.map((o) => ({ key: o.id || o.name, href: o.href, icon: ServerIcon, name: o.name }))}
            />
          ) : (
            t('settings.noneYet')
          ),
        ],
      ],
      actions: (
        <Button variant="ghost" size="sm" onClick={() => void remove(k)}>
          <TrashIcon aria-hidden="true" />
          {t('settings.deleteKey')}
        </Button>
      ),
    };
  };

  return (
    <SettingsPage
      title={t('settings.onboardingKeys')}
      description={t('settings.anAgentStartedWithA')}
      actions={
        <Button onClick={() => setMaking((m) => ({ open: true, n: m.n + 1 }))}>
          <PlusIcon aria-hidden="true" />
          {t('settings.newOnboardingKey')}
        </Button>
      }
      side={<HowAServerJoins />}
    >
      <ItemTable<OnboardingKey>
        label={t('settings.onboardingKeys')}
        title={t('settings.onboardingKeys')}
        facts={keys.value && !keys.fault && all.length ? t('count.onboardingKey', { n: all.length }) : undefined}
        columns={[{ label: t('settings.colKey') }, { label: t('settings.colEnds') }, { label: t('settings.colServersAdded'), wide: true }]}
        rows={all}
        keyOf={(k) => k.id}
        of={keys}
        choice={choice}
        opened={opened}
        empty={
          keys.loading && !keys.value ? (
            t('settings.readingKeys')
          ) : (
            <span className="grid gap-0.5">
              <span className="font-medium text-foreground">{t('settings.obEmptyTitle')}</span>
              <span>{t('settings.obEmptyLine', { button: t('server.connectAServer') })}</span>
            </span>
          )
        }
        cells={(k, open) => [
          <NameCell
            lead={<Tile icon={KeyRoundIcon} tone={!works(k) ? undefined : k.privileged ? 'warn' : 'mark'} />}
            name={k.name}
            open={open}
            onOpen={() => choice.toggle(k.id)}
            beside={
              <>
                {!works(k) ? (
                  <Chip tone={expired(k) ? 'fail' : 'quiet'}>{expired(k) ? t('settings.ended') : t('settings.off')}</Chip>
                ) : null}
                {k.privileged && works(k) ? <Chip tone="warn">{t('settings.privileged')}</Chip> : null}
              </>
            }
          />,
          k.expires
            ? expired(k)
              ? t('settings.endedAgo2', { ago: ago(k.expires) })
              : t('parts.endsAt', { at: dateTime(k.expires) })
            : t('parts.neverEnds'),
          k.onboarded?.length ? t('settings.nServersAdded', { n: k.onboarded.length }) : t('settings.noneAdded'),
        ]}
      />
      {added.length ? <AddedByKeys added={added} /> : null}
      <LatestChanges title={t('settings.latestChangesToKeys')} match={{ has: ['OnboardingKey'] }} />
      <NewKey
        key={making.n}
        open={making.open}
        onClose={() => setMaking((m) => ({ ...m, open: false }))}
        onMade={(k) => {
          setMaking((m) => ({ ...m, open: false }));
          setMade({ open: true, key: k });
          keys.refetch();
        }}
      />
      <Made
        made={made.key}
        open={made.open}
        core={core.value}
        onClose={() => setMade((m) => ({ ...m, open: false }))}
        onGone={() => setMade({ open: false, key: null })}
      />
      <Asking />
    </SettingsPage>
  );
}

/** Whether a key works: it turns at once, and says so; Core's refusal turns it back. */
function WorksSwitch({ k, onChanged }: { k: OnboardingKey; onChanged: () => void }) {
  const [on, setOn] = useOptimistic(k.enabled);
  const turn = async (enabled: boolean) => {
    setOn(enabled);
    const r = await act(
      () => write('UpdateOnboardingKey', { id: k.id, enabled }),
      enabled ? t('settings.nameWorksAgain', { name: k.name }) : t('settings.nameNoLongerWorks', { name: k.name }),
    );
    if (r === undefined) setOn(k.enabled);
    onChanged();
  };
  return <Switch aria-label={t('settings.nameWorks', { name: k.name })} checked={!!on} onCheckedChange={(v) => void turn(v)} />;
}

/** How a server joins: make a key, start the agent with it, its server appears. */
function HowAServerJoins() {
  const steps = [
    { icon: KeyRoundIcon, title: t('settings.onboardStep1'), line: t('settings.onboardStep1Sub') },
    { icon: TerminalIcon, title: t('settings.onboardStep2'), line: t('settings.onboardStep2Sub') },
    { icon: ServerIcon, title: t('settings.onboardStep3'), line: t('settings.onboardStep3Sub') },
  ];
  return (
    <Section title={t('settings.howAServerJoins')} flush>
      <ol className="divide-y divide-border">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3 px-5 py-3">
            <Tile icon={s.icon} tone={i === 0 ? 'mark' : undefined} />
            <span className="grid min-w-0 gap-0.5">
              <span className="text-meta text-muted-foreground">{t('settings.stepN', { n: i + 1 })}</span>
              <span className="text-ui font-medium text-foreground">{s.title}</span>
              <span className="text-meta text-muted-foreground">{s.line}</span>
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** The servers keys added (the first ten), each opening its page. */
function AddedByKeys({ added }: { added: Added[] }) {
  return (
    <Section title={t('settings.addedByKeys')} description={t('count.server', { n: added.length })} flush>
      <ul className="divide-y divide-border">
        {added.slice(0, 10).map((o) => (
          <li key={`${o.key}:${o.id || o.name}`} className="flex min-w-0 items-center gap-3 px-5 py-2.5">
            <Tile icon={ServerIcon} size="sm" />
            <span className="grid min-w-0 gap-0.5">
              {o.href ? (
                <A
                  href={o.href}
                  data-morph-key={o.id}
                  className="truncate rounded-sm font-medium text-foreground hover:underline focus-visible:focus-ring"
                >
                  {o.name}
                </A>
              ) : (
                <span className="truncate font-medium text-foreground">{o.name}</span>
              )}
              <span className="truncate text-meta text-muted-foreground">{t('settings.withKey', { key: o.key })}</span>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** A new key: its name, how long it works, what new servers start from (a server's settings, tags), privileged. */
function NewKey({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (k: MadeKey) => void }) {
  const servers = useList('Server');
  const [name, setName] = useState('');
  const [worksFor, setWorksFor] = useState<WorksFor>('30');
  const [copy, setCopy] = useState(NONE);
  const [tags, setTags] = useState<string[]>([]);
  const [privileged, setPrivileged] = useState(false);
  const w = useWork();
  const copies = [
    { value: NONE, label: t('settings.noneStartFromDefaults') },
    ...servers.map((s) => ({ value: s.id, label: s.template ? t('settings.nameTemplate', { name: s.name }) : s.name })),
  ];
  const make = () => {
    if (w.working) return;
    void w.run(async () => {
      const days = Number(worksFor);
      const k = await act(() =>
        write('CreateOnboardingKey', {
          name: name.trim() || t('settings.onboardingKey'),
          expires: days ? Date.now() + days * DAY : 0,
          privileged,
          copy_settings_of: copy === NONE ? '' : copy,
          tags,
        }),
      );
      if (!k) throw new Error('CreateOnboardingKey');
      onMade(k);
    });
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.newOnboardingKey')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel>{t('settings.name')}</FieldLabel>
            <Input
              value={name}
              onValueChange={(v) => setName(String(v))}
              placeholder={t('settings.edgeHosts')}
              autoComplete="off"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  make();
                }
              }}
            />
          </Field>
          <Field>
            <FieldLabel>{t('settings.worksFor')}</FieldLabel>
            <Select<WorksFor>
              items={WORKS_FOR.map((v) => ({ value: v, label: worksForWords[v]() }))}
              value={worksFor}
              onValueChange={(v) => v !== null && setWorksFor(v)}
            >
              <SelectTrigger aria-label={t('settings.worksFor')} className="w-full max-w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WORKS_FOR.map((v) => (
                  <SelectItem key={v} value={v}>
                    {worksForWords[v]()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t('settings.newServersCopy')}</FieldLabel>
            <Select<string> items={copies} value={copy} onValueChange={(v) => v !== null && setCopy(v)}>
              <SelectTrigger aria-label={t('settings.newServersCopy')} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {copies.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>{t('settings.theirSettingsStartAsThis')}</FieldDescription>
          </Field>
          <TagPicker label={t('settings.newServersTags')} value={tags} onChange={setTags} />
          <SwitchRow label={t('settings.privileged')} line={t('settings.mayAlsoReKeyA')} checked={privileged} onChange={setPrivileged} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button working={w.working} seal={w.seal} onClick={make}>
            {t('settings.makeKey')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The key just made, shown this once: the key, the name its server takes, and the command that starts the agent with
 * it on the host (the one Connect a server gives).
 */
function Made({
  made,
  open,
  core,
  onClose,
  onGone,
}: {
  made: MadeKey | null;
  open: boolean;
  core: CoreForAgent | undefined;
  onClose: () => void;
  onGone: () => void;
}) {
  const [as, setAs] = useState('my-server');
  const command = made
    ? outboundAgentCommand({
        head: t('settings.dockerRunDNameVigil'),
        core_address: (core?.public_url || location.origin).replace(/^http/, 'ws').replace(/\/+$/, ''),
        key: made.key,
        name: as || 'my-server',
        public_key: core?.public_key,
        image: agentImage(core),
      })
    : '';
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} onOpenChangeComplete={(o) => !o && onGone()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('settings.nameIsReady', { name: made?.name ?? t('settings.theKey') })}</DialogTitle>
          <DialogDescription>{t('settings.thisIsTheOnlyTime')}</DialogDescription>
        </DialogHeader>
        {made ? (
          <div className="grid min-w-0 gap-4">
            <Field>
              <FieldLabel>{t('settings.onboardingKey')}</FieldLabel>
              <span className="flex min-w-0 items-center gap-2">
                <Input value={made.key} readOnly className="font-mono" spellCheck={false} />
                <CopyButton
                  value={made.key}
                  size="icon-sm"
                  variant="outline"
                  aria-label={t('parts.copy')}
                  copiedLabel={t('parts.copied')}
                  failedLabel={t('login.copyFailed')}
                />
              </span>
            </Field>
            <Field>
              <FieldLabel>{t('settings.theServerSName')}</FieldLabel>
              <Input value={as} onValueChange={(v) => setAs(String(v))} className="font-mono" spellCheck={false} autoComplete="off" />
              <FieldDescription>{t('settings.whatTheNewServerIs')}</FieldDescription>
            </Field>
            <CodeBlock label={t('settings.dockerRunCommand')}>{command}</CodeBlock>
            <p className="text-meta text-muted-foreground">
              <Msg k="settings.buildTheImageOnceFrom" values={{ code: (inner) => <Token>{inner}</Token> }} />
            </p>
          </div>
        ) : null}
        <DialogFooter>
          <CopyButton value={command} variant="outline" copiedLabel={t('settings.copied')} failedLabel={t('login.copyFailed')}>
            {t('settings.copyTheCommand')}
          </CopyButton>
          <Button onClick={onClose}>{t('settings.done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

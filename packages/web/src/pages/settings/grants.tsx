/**
 * What a person or a group may do (Core: permissions.ts), as the user and group pages show and change it:
 *
 *   <TypeMatrix label all onSave />     every resource of a type: types down (in their three groups), levels and the
 *                                       specific permissions across. A level holds the ones below it; a specific
 *                                       stands alone and only where it means something. With `onSave` a save bar
 *                                       saves one GrantOnType per type that changed; with `onDraft` the page keeps
 *                                       the draft (a role being edited)
 *   <ResourceGrants target disabled? /> grants on single resources (or \pattern\ names), each applied as it is made
 *   <ThroughGroups user />              what someone's groups give them
 *   grantCount(all), grantLine(all)     how many types a set of grants reaches, and the grants in a line of words
 */
import { Fragment, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/etro/ui/combobox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { Toggle } from '@/etro/ui/toggle';
import { GroupIcon, LockIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { RESOURCE_TYPES, SPECIFIC_PERMISSIONS, type PermissionLevel, type ResourceType, type SpecificPermission } from '@vigil/shared';
import { read, write, type ReadResult } from '../../lib/api';
import { TYPE_ICON } from '../../lib/icons';
import { kindName, kindNames } from '../../lib/kinds';
import { hrefOf } from '../../lib/paths';
import { useRead } from '../../lib/reads';
import { secretGrantHref, secretLevelWord } from '../../lib/secret-grants';
import { A } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { Section } from '../../components/page';
import { SaveBar, useDraft } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { Why } from '../../components/why';
import { act, useOnFinished } from './kit';
import { type Group, type Person } from './people';
import { Row, RowList } from './rows';
import { TYPE_GROUP_TYPES } from './type-groups';
import { fmt, t } from '../../i18n';

export type Grant = { level: PermissionLevel; specific: SpecificPermission[] };
export type TypeGrants = Partial<Record<ResourceType, Grant>>;
type UserTarget = { type: 'User' | 'UserGroup'; id: string };

const LEVELS = ['View', 'Operate', 'Manage'] as const;
const RANK: Record<PermissionLevel, number> = { None: 0, View: 1, Operate: 2, Manage: 3 };
const byRank = (n: number): PermissionLevel => (['None', 'View', 'Operate', 'Manage'] as const)[Math.max(0, Math.min(3, n))]!;
const rankOf = (l: PermissionLevel | undefined) => RANK[l ?? 'None'];

/** a level in the person's words */
export const levelWord = (l: PermissionLevel) =>
  l === 'Manage' ? t('settings.levelManage') : l === 'Operate' ? t('settings.levelOperate') : t('settings.levelView');
const SPECIFIC_WORD: Record<SpecificPermission, () => string> = {
  Terminal: () => t('settings.terminal'),
  Attach: () => t('settings.attach'),
  Inspect: () => t('settings.inspect'),
  Logs: () => t('settings.logs'),
  Processes: () => t('settings.processes'),
};
const SPECIFIC_HINT: Record<SpecificPermission, () => string> = {
  Terminal: () => t('settings.terminalHint'),
  Attach: () => t('settings.attachHint'),
  Inspect: () => t('settings.inspectHint'),
  Logs: () => t('settings.logsHint'),
  Processes: () => t('settings.seeTheProcessesOnA'),
};
const LEVEL_HINT: Record<(typeof LEVELS)[number], () => string> = {
  View: () => t('settings.seeItAndItsRuns'),
  Operate: () => t('settings.runItDeployStartStop'),
  Manage: () => t('settings.changeAndDeleteIt'),
};
const SPECIFIC_ON: Record<SpecificPermission, ResourceType[]> = {
  Terminal: ['Server', 'App', 'Sandbox'],
  Attach: ['Server', 'Swarm', 'Build'],
  Inspect: ['Server', 'Swarm', 'App', 'Sandbox'],
  Logs: ['Server', 'Swarm', 'App', 'Sandbox'],
  Processes: ['Server'],
};
const SPECIFIC_WHY: Record<SpecificPermission, () => string> = {
  Terminal: () => t('settings.terminalTargets'),
  Attach: () => t('settings.attachTargets'),
  Inspect: () => t('settings.inspectTargets'),
  Logs: () => t('settings.logsTargets'),
  Processes: () => t('settings.onlyServersHaveProcesses'),
};
const specificsFor = (it: ResourceType) => SPECIFIC_PERMISSIONS.filter((s) => SPECIFIC_ON[s].includes(it));
const GROUP_LABEL = { infra: () => t('settings.infrastructure'), apps: () => t('settings.apps'), auto: () => t('settings.automation') };

/** How many types a set of grants reaches. */
export const grantCount = (all: TypeGrants | undefined) =>
  Object.values(all ?? {}).filter((g) => g && (g.level !== 'None' || g.specific.length)).length;

/** Grants on whole types in a line of words ("Apps: View, Logs; Servers: View"), or undefined when there are none. */
export const grantLine = (all: TypeGrants | undefined) => {
  const xs = RESOURCE_TYPES.map((it) => [it, all?.[it]] as const)
    .filter(([, g]) => g && (g.level !== 'None' || g.specific.length))
    .map(
      ([it, g]) =>
        `${kindNames(it)}: ${[g!.level === 'None' ? '' : levelWord(g!.level), ...g!.specific.map((s) => SPECIFIC_WORD[s]())].filter(Boolean).join(', ')}`,
    );
  return xs.length ? xs.join('; ') : undefined;
};

const sameGrant = (a?: Grant, b?: Grant) =>
  (a?.level ?? 'None') === (b?.level ?? 'None') &&
  JSON.stringify([...(a?.specific ?? [])].sort()) === JSON.stringify([...(b?.specific ?? [])].sort());

/** a level's box turned on lifts the type to it; turned off drops the type below it */
function withLevel(g: Grant | undefined, l: (typeof LEVELS)[number], on: boolean): Grant {
  const level = on ? l : byRank(RANK[l] - 1);
  return { level, specific: g?.specific ?? [] };
}
function withSpecific(g: Grant | undefined, s: SpecificPermission, on: boolean): Grant {
  const had = g?.specific ?? [];
  return { level: g?.level ?? 'None', specific: on ? [...new Set([...had, s])] : had.filter((x) => x !== s) };
}
const tidy = (all: TypeGrants): TypeGrants =>
  Object.fromEntries(Object.entries(all).filter(([, g]) => g && (g.level !== 'None' || g.specific.length))) as TypeGrants;

/** the columns of the grid: the three levels, then the specific permissions */
type Col = { kind: 'level'; id: (typeof LEVELS)[number] } | { kind: 'specific'; id: SpecificPermission };
const COLS: Col[] = [
  ...LEVELS.map((id) => ({ kind: 'level' as const, id })),
  ...SPECIFIC_PERMISSIONS.map((id) => ({ kind: 'specific' as const, id })),
];
const colWord = (c: Col) => (c.kind === 'level' ? levelWord(c.id) : SPECIFIC_WORD[c.id]());
const colHint = (c: Col) => (c.kind === 'level' ? LEVEL_HINT[c.id]() : SPECIFIC_HINT[c.id]());
/** whether a type holds a column, and the type's grant with it turned on or off */
const holds = (g: Grant | undefined, c: Col) => (c.kind === 'level' ? rankOf(g?.level) >= RANK[c.id] : !!g?.specific.includes(c.id));
const turned = (g: Grant | undefined, c: Col, on: boolean) => (c.kind === 'level' ? withLevel(g, c.id, on) : withSpecific(g, c.id, on));
/** why a column means nothing on a type (a specific where it does not apply), or undefined */
const offWhy = (it: ResourceType, c: Col) => (c.kind === 'specific' && !SPECIFIC_ON[c.id].includes(it) ? SPECIFIC_WHY[c.id]() : undefined);

/** the arrow keys move between the grid's boxes (a row's ends with Home and End) */
function moveInGrid(e: KeyboardEvent<HTMLTableElement>) {
  const box = (e.target as HTMLElement).closest<HTMLElement>('[data-r][data-c]');
  if (!box) return;
  const r = Number(box.dataset.r);
  const c = Number(box.dataset.c);
  const step: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-r][data-c]')];
  let next: HTMLElement | undefined;
  if (e.key === 'Home' || e.key === 'End') {
    const row = all.filter((b) => Number(b.dataset.r) === r);
    next = e.key === 'Home' ? row[0] : row.at(-1);
  } else if (step[e.key]) {
    const [dr, dc] = step[e.key]!;
    // the nearest box that way: along the row, or down (up) the column to the next row that has one
    for (let i = 1; i < 40 && !next; i++) next = all.find((b) => Number(b.dataset.r) === r + dr * i && Number(b.dataset.c) === c + dc * i);
  } else return;
  if (!next) return;
  e.preventDefault();
  next.focus();
}

/**
 * The grid itself: types down in their groups, levels and specifics across. A group's head row has a box per column
 * that sets the whole group (mixed while only some hold it); a changed box is marked; the type's name stays in view
 * while the grid scrolls sideways; the arrow keys move between boxes.
 */
function Grid({
  label,
  value,
  saved,
  onChange,
  lockedWhy,
  compact,
}: {
  label: string;
  value: TypeGrants;
  saved: TypeGrants;
  onChange: (next: TypeGrants) => void;
  lockedWhy?: string;
  compact?: boolean;
}) {
  // the first column stays in view; on a phone it is narrow and its names wrap, so more columns fit beside it
  const sticky =
    'sticky left-0 z-[1] bg-card max-md:w-36 max-md:min-w-36 max-md:whitespace-normal max-md:hyphens-auto max-md:[overflow-wrap:anywhere]';
  let row = 0;
  return (
    <>
      {/* flush in its card, as the other tables in a card: no box of its own inside the card's */}
      <Table caption={label} data-permission-matrix="" onKeyDown={moveInGrid} containerClassName="rounded-none border-0 bg-transparent">
        <TableHeader>
          <TableRow>
            <TableHead className={cn('align-bottom', sticky)}>{t('settings.resources')}</TableHead>
            {COLS.map((c) => (
              <TableHead key={c.id} className="min-w-20 align-top text-center whitespace-normal max-md:min-w-16" title={colHint(c)}>
                <span className="grid justify-items-center gap-0.5 py-1">
                  <span className="text-ui font-medium text-foreground">{colWord(c)}</span>
                  {compact ? null : <span className="text-meta font-normal text-muted-foreground max-md:hidden">{colHint(c)}</span>}
                </span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {TYPE_GROUP_TYPES.map((g) => {
            const groupRow = row++;
            return (
              <Fragment key={g.id}>
                <TableRow className="hover:bg-transparent" data-group={g.id}>
                  <TableHead scope="rowgroup" className={cn('pt-3 pb-1 [tbody_&]:text-meta [tbody_&]:text-muted-foreground', sticky)}>
                    <span className="block font-medium text-foreground">{GROUP_LABEL[g.id]()}</span>
                    <span>{t('settings.gridAllTypes', { n: g.types.length })}</span>
                  </TableHead>
                  {COLS.map((c, ci) => {
                    const types = g.types.filter((it) => !offWhy(it, c));
                    if (!types.length) return <TableCell key={c.id} />;
                    const n = types.filter((it) => holds(value[it], c)).length;
                    return (
                      <TableCell key={c.id} className="pt-3 pb-1 text-center">
                        <Checkbox
                          data-r={groupRow}
                          data-c={ci}
                          checked={n === types.length}
                          indeterminate={n > 0 && n < types.length}
                          disabled={!!lockedWhy}
                          title={lockedWhy}
                          aria-label={t('settings.gridGroupBox', { group: g.id, what: colWord(c) })}
                          onCheckedChange={() => {
                            // a mixed or empty group turns on for every type; a full one turns off
                            const on = n < types.length;
                            const next = { ...value };
                            // Filling a mixed column must not lower a stronger grant.
                            for (const it of types) if (!on || !holds(next[it], c)) next[it] = turned(next[it], c, on);
                            onChange(tidy(next));
                          }}
                        />
                      </TableCell>
                    );
                  })}
                </TableRow>
                {g.types.map((it) => {
                  const r = row++;
                  const now = value[it];
                  const was = saved[it];
                  return (
                    <TableRow key={it} data-type={it}>
                      <TableHead scope="row" className={cn('pl-9! [tbody_&]:font-normal', sticky)}>
                        {kindNames(it)}
                      </TableHead>
                      {COLS.map((c, ci) => {
                        const why = offWhy(it, c);
                        const on = holds(now, c);
                        const changed = !why && on !== holds(was, c);
                        return (
                          <TableCell
                            key={c.id}
                            className={cn('text-center', changed && 'bg-mark/10')}
                            data-changed={changed ? '' : undefined}
                          >
                            {why ? (
                              <span title={why} className="text-muted-foreground">
                                <span aria-hidden="true">–</span>
                                <span className="sr-only">{why}</span>
                              </span>
                            ) : (
                              <Checkbox
                                data-r={r}
                                data-c={ci}
                                checked={on}
                                disabled={!!lockedWhy}
                                onCheckedChange={(v) => onChange(tidy({ ...value, [it]: turned(now, c, !!v) }))}
                                aria-label={t('settings.gridBox', { type: it, what: colWord(c) })}
                                title={lockedWhy}
                              />
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      {/* on a phone the heads say their word only: what each column means is said under the grid, at full width */}
      <dl
        data-grid-legend=""
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-border px-5 py-3 text-meta md:hidden"
      >
        {COLS.map((c) => (
          <div key={c.id} className="contents">
            <dt className="font-medium text-foreground">{colWord(c)}</dt>
            <dd className="text-muted-foreground">{colHint(c)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Compare the grants that will be written, including removals and independent permissions like Logs. */
function GrantReview({ changed, saved, value }: { changed: ResourceType[]; saved: TypeGrants; value: TypeGrants }) {
  const describe = (grant?: Grant) => {
    const words = grant ? grant.specific.map((s) => SPECIFIC_WORD[s]()) : [];
    if (grant && grant.level !== 'None') words.unshift(levelWord(grant.level));
    return words.length ? fmt().list(words) : t('settings.none');
  };
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>{t('settings.reviewGrants')}</DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.reviewGrants')}</DialogTitle>
          <DialogDescription>{t('settings.reviewGrantsLine')}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3 text-ui">
          {changed.map((it) => (
            <li key={it} className="grid gap-0.5">
              <span className="font-medium">{kindNames(it)}</span>
              <span className="text-muted-foreground">
                {t('settings.grantChange', { before: describe(saved[it]), after: describe(value[it]) })}
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t('settings.backToGrants')}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Permissions on every resource of a type. With `onSave`, the save bar says whether anything changed and saves the
 * types that did (the draft is kept across reads, Cmd/Ctrl-S saves); with `onDraft`, the page keeps the draft and
 * saves it with its own button (a role being edited). `lockedWhy`: no box can change, for that reason.
 */
export function TypeMatrix(p: {
  label: string;
  all: TypeGrants;
  lockedWhy?: string;
  onSave?: (changed: [ResourceType, Grant][]) => Promise<unknown>;
  onDraft?: (all: TypeGrants) => void;
  compact?: boolean;
}) {
  const savedKey = JSON.stringify(p.all ?? {});
  const saved = useMemo(() => ({ all: tidy(p.all ?? {}) }), [savedKey]);
  const d = useDraft<{ all: TypeGrants }>(saved);
  const [local, setLocal] = useState<TypeGrants>(() => tidy(p.all ?? {}));
  const value = p.onSave ? (d.draft.all ?? {}) : local;
  const changed = TYPE_GROUP_TYPES.flatMap((group) => group.types).filter((it) => !sameGrant(value[it], saved.all[it]));
  const change = (next: TypeGrants) => {
    if (p.onSave) d.set('all', next);
    else {
      setLocal(next);
      p.onDraft?.(structuredClone(next));
    }
  };
  return (
    <>
      {p.lockedWhy ? <p className="px-5 pt-3 text-ui text-muted-foreground">{p.lockedWhy}</p> : null}
      <Grid label={p.label} value={value} saved={saved.all} onChange={change} lockedWhy={p.lockedWhy} compact={p.compact} />
      {p.onSave ? (
        // at rest the bar sits inside the card it saves, clear of its edge
        <div className="pb-4">
          <SaveBar
            dirty={changed.length > 0}
            count={changed.length}
            review={<GrantReview changed={changed} saved={saved.all} value={value} />}
            onReset={d.reset}
            conflict={d.conflictBar}
            onSave={async () => {
              await p.onSave!(changed.map((it) => [it, value[it] ?? { level: 'None', specific: [] }]));
            }}
          />
        </div>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ grants on single resources

type DirectGrant = ReadResult<'ListGrantsOf'>[number];
type SecretGrant = Extract<DirectGrant, { resource_target: { type: 'Secrets' } }>;
const isSecretGrant = (g: DirectGrant): g is SecretGrant => g.resource_target.type === 'Secrets';
const isPattern = (id: string) => id.length > 2 && id.startsWith('\\') && id.endsWith('\\');

/** Grants on single resources (or \regex\ name patterns): each change applies at once. `disabled`: why none can be added now. */
export function ResourceGrants({ target, disabled }: { target: UserTarget; disabled?: string }) {
  const r = useRead(() => read('ListGrantsOf', { user_target: target }), [target.type, target.id]);
  const [adding, setAdding] = useState(false);
  useOnFinished(['SetSecretGrant', 'DeleteSecretGrant'], r.refetch);
  const rows: Exclude<DirectGrant, SecretGrant>[] = [];
  const paths: SecretGrant[] = [];
  for (const grant of r.value ?? []) {
    if (isSecretGrant(grant)) paths.push(grant);
    else rows.push(grant);
  }
  const set = async (rt: { type: ResourceType; id: string }, permission: Grant) => {
    const ok = await act(() => write('GrantOnResource', { user_target: target, resource_target: rt, permission }));
    r.refetch();
    return ok !== undefined;
  };
  return (
    <>
      <Section
        title={t('settings.singleResources')}
        description={r.value ? (rows.length ? t('count.grant', { n: rows.length }) : t('settings.noneYetAGrantOn')) : undefined}
        flush
        actions={
          <Why why={disabled}>
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden="true" />
              {t('settings.addAGrant')}
            </Button>
          </Why>
        }
      >
        {r.fault ? (
          <div className="p-4">
            <FaultNotice of={r} />
          </div>
        ) : !r.value ? (
          <p role="status" className="px-5 py-3 text-ui text-muted-foreground">
            {t('settings.readingGrants')}
          </p>
        ) : rows.length ? (
          <RowList label={t('settings.grants')}>
            {rows.map((g) => {
              const it = g.resource_target;
              const pattern = isPattern(it.id);
              const name = g.resource_name ?? it.id;
              return (
                <Row
                  key={g.id}
                  data-row={g.id}
                  // the name and its type are short: they give way (down to 8rem) so the level and the toggles share their line
                  className="[&>span:nth-child(2)]:basis-32"
                  lead={<RowTile icon={TYPE_ICON[it.type]} />}
                  title={
                    pattern ? (
                      <code className="font-mono">{it.id}</code>
                    ) : (
                      <A href={hrefOf(it.type, it.id)} morph={false} className="font-medium hover:underline focus-visible:focus-ring">
                        {name}
                      </A>
                    )
                  }
                  line={[
                    pattern ? t('settings.typelabelMatching', { type: it.type }) : kindName(it.type),
                    g.level === 'None' && t('settings.noDirectLevel'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  end={
                    <>
                      <SegmentedControl<PermissionLevel>
                        size="sm"
                        className="shrink-0"
                        aria-label={t('settings.levelOnName', { name })}
                        value={g.level}
                        onValueChange={(level) => void set(it, { level, specific: g.specific })}
                      >
                        {LEVELS.map((l) => (
                          <SegmentedControlItem key={l} value={l}>
                            {levelWord(l)}
                          </SegmentedControlItem>
                        ))}
                      </SegmentedControl>
                      <span className="flex max-w-full flex-wrap items-center gap-1">
                        {specificsFor(it.type).length ? (
                          <span role="group" aria-label={t('settings.alsoOnName', { name })} className="contents">
                            {specificsFor(it.type).map((s) => (
                              <Toggle
                                key={s}
                                size="sm"
                                variant="outline"
                                pressed={g.specific.includes(s)}
                                onPressedChange={(on) => void set(it, withSpecific(g, s, on))}
                              >
                                {SPECIFIC_WORD[s]()}
                              </Toggle>
                            ))}
                          </span>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('settings.removeTheGrantOnName', { name })}
                          title={t('settings.removeTheGrantOnName', { name })}
                          onClick={() => void set(it, { level: 'None', specific: [] })}
                        >
                          <TrashIcon aria-hidden="true" />
                        </Button>
                      </span>
                    </>
                  }
                />
              );
            })}
          </RowList>
        ) : null}
      </Section>
      {/* outside the card: a card with no grants is its header alone */}
      <AddGrant
        open={adding}
        onClose={() => setAdding(false)}
        onAdd={async (rt, perm) => {
          if (await set(rt, perm)) setAdding(false);
        }}
      />
      {!r.fault && paths.length > 0 && <SecretPathGrants grants={paths} />}
    </>
  );
}

function SecretPathGrants({ grants }: { grants: SecretGrant[] }) {
  return (
    <Section title={t('settings.secretPathGrants')} description={t('settings.secretPathGrantsLine')} flush>
      <RowList label={t('settings.secretPathGrants')}>
        {grants.map((g) => {
          const pattern = g.resource_target.id;
          const access = [g.level !== 'None' && secretLevelWord(g.level), g.specific.includes('Reveal') && t('secrets.reveal')]
            .filter(Boolean)
            .join(' · ');
          return (
            <Row
              key={g.id}
              data-row={g.id}
              lead={<RowTile icon={LockIcon} />}
              title={
                <A href={secretGrantHref(pattern)} morph={false} className="font-mono break-all hover:underline focus-visible:focus-ring">
                  {pattern}
                </A>
              }
              line={access}
            />
          );
        })}
      </RowList>
    </Section>
  );
}

type Pick = { value: string; label: string };

function AddGrant(p: {
  open: boolean;
  onClose: () => void;
  onAdd: (rt: { type: ResourceType; id: string }, perm: Grant) => Promise<void>;
}) {
  const id = useId();
  const lists = useValue(store.lists);
  const [type, setType] = useState<ResourceType>('App');
  const [chosen, setChosen] = useState<Pick | null>(null);
  const [typed, setTyped] = useState('');
  const [level, setLevel] = useState<(typeof LEVELS)[number]>('View');
  const [specific, setSpecific] = useState<SpecificPermission[]>([]);
  const [busy, setBusy] = useState(false);
  const options = useMemo<Pick[]>(() => lists[type].filter((r) => !r.template).map((r) => ({ value: r.id, label: r.name })), [lists, type]);
  const types = RESOURCE_TYPES.map((it) => ({ value: it, label: kindName(it) }));
  // a resource chosen from the list, or the words typed (a \pattern\, or a name Core finds)
  const target = chosen?.value ?? typed.trim();
  const reset = () => {
    setType('App');
    setChosen(null);
    setTyped('');
    setLevel('View');
    setSpecific([]);
  };
  const add = async () => {
    if (!target || busy) return;
    setBusy(true);
    await p.onAdd({ type, id: target }, { level, specific });
    setBusy(false);
  };
  return (
    <Dialog
      open={p.open}
      onOpenChange={(o) => {
        if (!o) p.onClose();
      }}
      onOpenChangeComplete={(o) => {
        if (!o) reset();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.addAGrant')}</DialogTitle>
          <DialogDescription>{t('settings.onOneResourceOrOn')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-type`}>{t('settings.type')}</Label>
            <Select<ResourceType>
              items={types}
              value={type}
              onValueChange={(v) => {
                if (!v) return;
                setType(v);
                setChosen(null);
                setTyped('');
                setSpecific([]);
              }}
            >
              <SelectTrigger id={`${id}-type`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {types.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-target`}>{t('settings.resourceOrPattern')}</Label>
            <Combobox<Pick>
              items={options}
              value={chosen}
              onValueChange={(v) => setChosen((v as Pick | null) ?? null)}
              onInputValueChange={(v) => {
                setTyped(v);
                if (chosen && v !== chosen.label) setChosen(null);
              }}
              itemToStringLabel={(o: Pick) => o.label}
            >
              <ComboboxInput
                id={`${id}-target`}
                placeholder={t('settings.aVOrName', { type })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !chosen && typed.trim()) {
                    e.preventDefault();
                    void add();
                  }
                }}
              />
              <ComboboxContent>
                <ComboboxEmpty>{t('settings.noMatchPressEnterTo')}</ComboboxEmpty>
                <ComboboxList>
                  {(o: Pick) => (
                    <ComboboxItem key={o.value} value={o}>
                      {o.label}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
          <div className="grid gap-1.5">
            <span className="text-ui font-medium text-foreground">{t('settings.level')}</span>
            <SegmentedControl<(typeof LEVELS)[number]>
              size="sm"
              aria-label={t('settings.level')}
              value={level}
              onValueChange={setLevel}
              className="justify-self-start"
            >
              {LEVELS.map((l) => (
                <SegmentedControlItem key={l} value={l}>
                  {levelWord(l)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
          {specificsFor(type).length ? (
            <div className="grid gap-1.5">
              <span className="text-ui font-medium text-foreground">{t('settings.also')}</span>
              <span role="group" aria-label={t('settings.also')} className="flex flex-wrap gap-1">
                {specificsFor(type).map((s) => (
                  <Toggle
                    key={s}
                    size="sm"
                    variant="outline"
                    pressed={specific.includes(s)}
                    onPressedChange={(on) => setSpecific((cur) => (on ? [...new Set([...cur, s])] : cur.filter((x) => x !== s)))}
                  >
                    {SPECIFIC_WORD[s]()}
                  </Toggle>
                ))}
              </span>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!target} working={busy} onClick={() => void add()}>
            {t('settings.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ through groups

/** What someone's groups give them: each group a row (its page a press away) with how many types it grants. */
export function ThroughGroups({ user, groups }: { user: Person; groups: Group[] }) {
  const mine = groups.filter((g) => g.everyone || g.users.includes(user.id));
  return (
    <Section title={t('settings.throughTheirGroups')} description={t('count.group', { n: mine.length })} flush>
      <RowList label={t('settings.throughTheirGroups')}>
        {mine.length ? (
          mine.map((g) => (
            <li key={g.id}>
              <A
                href={`/settings/groups/${g.id}`}
                data-morph-key={g.id}
                className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
              >
                <RowTile icon={GroupIcon} />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-foreground">{g.name}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {g.everyone ? t('settings.holdsEveryone') : t('count.member', { n: g.users.length })}
                  </span>
                </span>
                <span className="text-meta text-muted-foreground">
                  {grantCount(g.all as TypeGrants) ? t('count.type', { n: grantCount(g.all as TypeGrants) }) : t('settings.noTypes')}
                </span>
              </A>
            </li>
          ))
        ) : (
          <Row lead={<RowTile icon={GroupIcon} />} title={t('settings.inNoGroup')} line={t('settings.whatTheyMayDoIs')} />
        )}
      </RowList>
    </Section>
  );
}

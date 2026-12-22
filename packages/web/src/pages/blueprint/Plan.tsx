/**
 * What a blueprint's files would change (its plan), as its Overview and New blueprint show it:
 *
 *   the files' errors at file:line:col (nothing is applied until they are fixed), then their warnings
 *   the counts: four figures (to create, update, delete, deploy) on the page, a line of counts in New blueprint
 *   each change in its group (resources, secrets, user groups): + added, ~ changed, − removed, the place in the files
 *     and the fields that change; a change opened shows its diff under its row (the document now beside the files'),
 *     and a way to the resource
 *   the deploys that follow the changes
 *   or, with nothing waiting, that everything matches (and what the files declare that it does not manage)
 *
 * The diff is CodeDiff (components/CodeEditor), not Etro's diff-view: CodeDiff's words are messages and it reads YAML
 * as YAML, while diff-view says its toolbar and its "Show N unchanged lines" in English only.
 */
// i18n-dynamic: err.sync.
import { useState } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  ExternalIcon,
  InfoIcon,
  KeyRoundIcon,
  MinusCircleIcon,
  MinusIcon,
  PencilIcon,
  PlusCircleIcon,
  PlusIcon,
  RocketIcon,
  ShieldIcon,
  UsersIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { A } from '../../lib/router';
import { hrefOf, isResourceType } from '../../lib/paths';
import { list } from '../../lib/format';
import { kindWord } from '../../lib/kinds';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { CodeDiff, CodeEditor } from '../../components/CodeEditor';
import { locale, t, tk } from '../../i18n';
import { placeOf, type BlueprintConfig, type Change, type Plan, type Problem } from './model';
import { Titled } from '../../components/AutomateKit';

type Kind = Change['kind'];

/** a change's mark: added in the success ink (the one place green means "added"), changed in ink, removed in red */
const KIND: Record<Kind, { icon: Icon; word: () => string; tile: string; ink: string }> = {
  Create: {
    icon: PlusIcon,
    word: () => t('blueprint.create'),
    tile: cn('bg-success/14 text-success-text'),
    ink: cn('text-success-text'),
  },
  Update: { icon: PencilIcon, word: () => t('blueprint.update'), tile: cn('bg-muted text-foreground'), ink: cn('text-foreground') },
  Delete: {
    icon: MinusIcon,
    word: () => t('blueprint.delete'),
    tile: cn('bg-destructive/12 text-destructive-text'),
    ink: cn('text-destructive-text'),
  },
};

const typeIcon = (it: string): Icon =>
  isResourceType(it) ? TYPE_ICON[it] : it === 'Secret' ? KeyRoundIcon : it === 'Role' ? ShieldIcon : UsersIcon;
const typeWord = (it: string) =>
  isResourceType(it)
    ? kindWord(it)
    : it === 'UserGroup'
      ? t('blueprint.userGroupWord')
      : it === 'Role'
        ? t('blueprint.roleWord')
        : t('blueprint.secretWord');

/** "3 secrets and 1 user group": what the files declare of kinds the blueprint does not manage (Core's `unmanaged`) */
export function unmanagedWords(u: { resources?: number; secrets?: number; user_groups?: number } | undefined): string {
  return list(
    [
      u?.resources ? t('count.resource', { n: u.resources }) : '',
      u?.secrets ? t('count.secret', { n: u.secrets }) : '',
      u?.user_groups ? t('count.userGroup', { n: u.user_groups }) : '',
    ].filter(Boolean),
  );
}

/** A card's title with its quiet facts beside it. */

/** Problems in the files: where (file:line:col, in mono) and what, in the reader's language. */
function ProblemList({ items }: { items: Problem[] }) {
  return (
    <ul className="mt-1.5 grid gap-1">
      {items.map((x, i) => (
        <li key={i} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          {placeOf(x) ? <code className="font-mono text-meta text-muted-foreground">{placeOf(x)}</code> : null}
          <span>{tk(x.code, x.params)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One figure of the plan: its label with its icon, the count, and what it comes to. */
function Figure({ label, icon: I, n, sub }: { label: string; icon: Icon; n: number; sub: string }) {
  return (
    <Stat className="p-4">
      <StatLabel className="flex items-center gap-1.5">
        <I aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </StatLabel>
      <StatValue value={n} locale={locale()} className="text-2xl" />
      <p className="text-meta text-muted-foreground">{sub}</p>
    </Stat>
  );
}

/**
 * What the files would change: (with `figures`) the counts as figures, then each change in its group; problems first.
 * `sync` is the blueprint's record (its config and its plan); `onEdit` opens its files.
 */
export function Pending(p: { sync: { config?: Partial<BlueprintConfig>; info?: Plan }; onEdit: () => void; figures?: boolean }) {
  const info: Plan = p.sync.info ?? {};
  const c = p.sync.config ?? {};
  const unmanaged = unmanagedWords(info.unmanaged);
  const groups = [
    { id: 'resources', title: t('blueprint.resources'), items: info.resource_changes ?? [] },
    { id: 'secrets', title: t('blueprint.variables'), items: info.secret_changes ?? [] },
    { id: 'groups', title: t('blueprint.userGroups'), items: info.group_changes ?? [] },
  ].filter((g) => g.items.length);
  const all = groups.flatMap((g) => g.items);
  const counts: Record<Kind, number> = {
    Create: all.filter((d) => d.kind === 'Create').length,
    Update: all.filter((d) => d.kind === 'Update').length,
    Delete: all.filter((d) => d.kind === 'Delete').length,
  };
  const deploys = (info.pending_deploy?.log ?? '').split('\n').filter(Boolean);
  const problems = info.problems ?? [];
  const errors = problems.filter((x) => x.level === 'error');
  const warnings = problems.filter((x) => x.level !== 'error');
  const anything = groups.length > 0 || deploys.length > 0;
  return (
    <div className="grid min-w-0 gap-5">
      {info.plan_error ? (
        // what went wrong and where, together: the files' own problems at file:line:col in the reader's language, or
        // anything else (a git failure) as Core said it
        <div role="alert">
          <Notice
            icon={AlertCircleIcon}
            tone="fail"
            action={
              <Button variant="ghost" size="xs" onClick={p.onEdit}>
                {t('blueprint.openTheFiles')}
              </Button>
            }
          >
            <b className="font-semibold">{t('blueprint.theFilesCouldNotBeRead')}</b>
            {errors.length ? (
              <ProblemList items={errors} />
            ) : (
              <pre className="mt-1.5 font-mono text-meta whitespace-pre-wrap [overflow-wrap:anywhere]">{info.plan_error}</pre>
            )}
          </Notice>
        </div>
      ) : null}
      {warnings.length ? (
        <Notice icon={InfoIcon} tone="warn">
          <b className="font-semibold">{t('blueprint.warningsInFiles', { n: warnings.length })}</b>
          <ProblemList items={warnings} />
        </Notice>
      ) : null}
      {!anything ? (
        info.plan_error ? null : (
          <AllClear unmanaged={unmanaged} deleteMode={!!c.delete} />
        )
      ) : (
        <>
          {p.figures ? (
            <div role="group" aria-label={t('blueprint.whatTheSyncWouldDo')} className="@container">
              <div className="grid grid-cols-2 gap-3 @[44rem]:grid-cols-4">
                <Figure
                  label={t('blueprint.toCreate')}
                  icon={PlusCircleIcon}
                  n={counts.Create}
                  sub={counts.Create ? t('blueprint.newInTheFiles') : t('blueprint.nothingNew')}
                />
                <Figure
                  label={t('blueprint.toUpdate')}
                  icon={PencilIcon}
                  n={counts.Update}
                  sub={counts.Update ? t('blueprint.differFromTheFiles') : t('blueprint.nothingDiffers')}
                />
                <Figure
                  label={t('blueprint.toDelete')}
                  icon={MinusCircleIcon}
                  n={counts.Delete}
                  sub={
                    c.delete
                      ? counts.Delete
                        ? t('blueprint.missingFromTheFiles')
                        : t('blueprint.deleteModeIsOn')
                      : t('blueprint.deleteModeIsOff')
                  }
                />
                <Figure
                  label={t('blueprint.toDeploy2')}
                  icon={RocketIcon}
                  n={deploys.length}
                  sub={deploys.length ? t('blueprint.afterTheChanges') : t('blueprint.noneAfterTheChanges')}
                />
              </div>
            </div>
          ) : (
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui">
              {(['Create', 'Update', 'Delete'] as const)
                .filter((k) => counts[k])
                .map((k) => {
                  const I = KIND[k].icon;
                  return (
                    <span key={k} className={cn('inline-flex items-center gap-1.5', KIND[k].ink)}>
                      <I aria-hidden="true" className="size-4" />
                      {t('blueprint.nToKind', { n: counts[k], kind: k })}
                    </span>
                  );
                })}
              {deploys.length ? (
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <RocketIcon aria-hidden="true" className="size-4" />
                  {t('blueprint.nToDeploy', { n: deploys.length })}
                </span>
              ) : null}
            </p>
          )}
          {groups.map((g) => (
            <Section key={g.id} title={<Titled title={g.title} facts={t('count.change', { n: g.items.length })} />} flush>
              <ChangeList items={g.items} />
            </Section>
          ))}
          {deploys.length ? (
            <Section
              title={<Titled title={t('blueprint.deploysAfterTheChanges')} facts={t('count.deploy', { n: deploys.length })} />}
              flush
            >
              <ul className="grid divide-y divide-border">
                {deploys.map((l) => (
                  <li key={l} className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui">
                    <RocketIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate text-foreground">{l}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Nothing waits: everything matches, or the files declare what it does not manage (left out, and said). */
function AllClear({ unmanaged, deleteMode }: { unmanaged: string; deleteMode: boolean }) {
  const I = unmanaged ? InfoIcon : CheckCircleIcon;
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-5 text-card-foreground">
      <span
        aria-hidden="true"
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-md',
          unmanaged ? 'bg-info/10 text-info-text' : 'bg-success/10 text-success-text',
        )}
      >
        <I className="size-5" />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="text-title">
          {unmanaged ? t('blueprint.theFilesDeclareUnmanagedThat', { unmanaged }) : t('blueprint.everythingMatchesTheFiles')}
        </span>
        <span className="text-ui text-muted-foreground">
          {unmanaged
            ? t('blueprint.turnThemOnUnderWhat')
            : deleteMode
              ? t('blueprint.deleteModeIsOnResources')
              : t('blueprint.resourcesMissingFromTheFiles')}
        </span>
      </span>
    </div>
  );
}

const keyOf = (d: Change) => `${d.kind}:${d.target.type}:${d.name}`;

/**
 * A group's changes, each a row that opens its diff under it. A short plan opens its first change to an existing
 * resource (else its first change), so what changes shows at once.
 */
function ChangeList({ items }: { items: Change[] }) {
  const [open, setOpen] = useState<string | null>(() => {
    const first = items.length <= 4 ? (items.find((d) => d.kind === 'Update') ?? items[0]) : undefined;
    return first ? keyOf(first) : null;
  });
  return (
    <div className="grid divide-y divide-border">
      {items.map((d) => (
        <ChangeRow key={keyOf(d)} d={d} open={open === keyOf(d)} toggle={() => setOpen(open === keyOf(d) ? null : keyOf(d))} />
      ))}
    </div>
  );
}

function ChangeRow({ d, open, toggle }: { d: Change; open: boolean; toggle: () => void }) {
  const k = KIND[d.kind];
  const Sign = k.icon;
  const TypeI = typeIcon(d.target.type);
  const changes = d.changes ?? [];
  const place = placeOf(d);
  const link = d.kind !== 'Delete' && d.target.id && isResourceType(d.target.type);
  return (
    <div data-kind={d.kind}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className={cn(
          'etro-press flex w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left outline-none [--etro-press-scale:0.995] focus-visible:focus-ring-inset',
          'transition-colors duration-(--etro-dur-fade) ease-out hover:bg-accent',
          open && 'bg-selected',
        )}
      >
        {/* the change's mark: + added, ~ changed, − removed */}
        <span role="img" aria-label={k.word()} className={cn('mt-1.5 grid size-5 shrink-0 place-items-center rounded-sm', k.tile)}>
          <Sign aria-hidden="true" className="size-3.5" />
        </span>
        <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <TypeI className="size-4" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <b className="min-w-0 truncate text-ui font-semibold text-foreground">{d.name}</b>
            <span className="text-meta text-muted-foreground">{typeWord(d.target.type)}</span>
            <span className={cn('text-meta font-medium', k.ink)}>{k.word()}</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
            {place ? <span className="font-mono">{place}</span> : null}
            {changes.length ? (
              <>
                {changes.slice(0, 5).map((x) => (
                  <code key={x} className="rounded-sm bg-muted px-1 font-mono text-foreground">
                    {x.replace(/^config\./, '')}
                  </code>
                ))}
                {changes.length > 5 ? <span className="tabular-nums">+{changes.length - 5}</span> : null}
              </>
            ) : (
              <span>
                {d.kind === 'Create'
                  ? t('blueprint.newEveryFieldFromThe')
                  : d.kind === 'Delete'
                    ? t('blueprint.notInTheFiles')
                    : t('blueprint.changedWord')}
              </span>
            )}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            'mt-2 size-4 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none',
            open && 'rotate-90',
          )}
        />
      </button>
      {open ? (
        <div className="grid gap-2 px-4 pt-1 pb-4">
          {d.kind === 'Update' && d.current !== undefined ? (
            <CodeDiff a={d.current} b={d.proposed ?? ''} lang="yaml" aLabel={t('blueprint.nowWord')} bLabel={t('blueprint.inTheFiles')} />
          ) : (
            <CodeEditor
              label={t('blueprint.nameAsYaml', { name: d.name })}
              lang="yaml"
              value={d.proposed ?? d.current ?? d.log}
              readOnly
              minHeight={80}
            />
          )}
          {link ? (
            <div className="flex justify-end">
              <A
                href={hrefOf(d.target.type, d.target.id)}
                data-morph-key={d.target.id}
                className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
              >
                <ExternalIcon aria-hidden="true" />
                {t('blueprint.openName', { name: d.name })}
              </A>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

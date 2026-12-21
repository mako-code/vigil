/**
 * One user (admins), as a resource page: the header drawn at once from what the users list
 * read (the morph target), with what they are, the states of their account as chips (refused by the directory, locked
 * out, two-step due, two-step on) and how they sign in as its facts line. Its actions: Let them sign in (the one filled
 * button, while they wait), Unlock (while locked out), and More: admin powers, a password, a two-step reset (asks first),
 * handing the super admin role or what they hold to someone else, deactivating (asks for a reason first: sessions, API
 * keys and grants end at once) and deleting (refused while they hold things: handed on first, or deleted anyway).
 * What this admin may not do to them is left out; what waits on something else stays, saying why (Core's account rules:
 * deactivateUser, mustStay; the same refusals are said in Core's words).
 *
 * Tabs: Access (the permission grid, saved with its bar; what they may add), Resources (grants on single resources),
 * Groups and roles (a switch each; a role is bound, never copied), Holdings (what runs as them), API keys (a service
 * user's) or Sessions (a person's: each a row of Core's, signed out one or all at once), Activity (their last two weeks).
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import {
  ArrowLeftRightIcon,
  BanIcon,
  BoltIcon,
  BuildingIcon,
  CheckCircleIcon,
  ClockIcon,
  AwardIcon,
  GroupIcon,
  HammerIcon,
  IdCardIcon,
  KeyIcon,
  KeyRoundIcon,
  LockIcon,
  LogInIcon,
  PlusIcon,
  ServerIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TrashIcon,
  UnlockIcon,
  XCircleIcon,
} from '@/etro/ui/icons';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import type { ResourceType, UserHoldings } from '@vigil/shared';
import { type ReadResult, read, write } from '../../lib/api';
import { usePasswordRule } from '../../lib/sign-in-info';
import { ago, dateTime, opWords } from '../../lib/format';
import { kindName } from '../../lib/kinds';
import { hrefOf } from '../../lib/paths';
import { useRead } from '../../lib/reads';
import { A, go, setQuery, useTab } from '../../lib/router';
import { runFailed } from '../../lib/runs';
import { store, useUser, type UpdateItem } from '../../lib/store';
import { Columns, Facts, Page, ResourceHeader, Section, TabBody } from '../../components/page';
import { MoreButton, type MenuItem } from '../../components/ResourceMenu';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { RowTile } from '../../components/SidePanels';
import { RunRow } from '../../components/AutomateKit';
import { TextField } from '../../components/ConfigForm';
import { Why } from '../../components/why';
import { keyAccessWord, keyScopeWords, keyWhereWords, MakeKeyDialog, type MadeKey } from '../../components/KeyScope';
import { Sessions } from '../../components/Sessions';
import { HowToCall } from '../../components/HowToCall';
import { refreshFacts } from '../../shell/settings-pages';
import { act, AdminOnly } from './kit';
import { signInAgain } from '../../lib/sign-in-again';
import { SignInAgain } from '../../components/SignInAgain';
import { NO_STRONG_ASKS, StrongProofFields, useStrongProof } from '../../components/StrongProof';
import { ResourceGrants, ThroughGroups, TypeMatrix, grantCount, type Grant, type TypeGrants } from './grants';
import { loginLabel, RoleChip, useKnownUser, UserAvatar, type Group, type Person } from './people';
import { capabilityWords, type Role } from './roles';
import { CopyValue, DialogField, Row, RowList, SwitchRow, dots } from './rows';
import { Msg, locale, t } from '../../i18n';

type Tab = 'access' | 'resources' | 'groups' | 'holdings' | 'keys' | 'sessions' | 'activity';
type Ask = null | 'delete' | 'password' | 'deactivate' | 'transfer' | 'handover';

export function UserPage({ id }: { id: string }) {
  return (
    <AdminOnly title={t('settings.user')}>
      <User id={id} />
    </AdminOnly>
  );
}

function User({ id }: { id: string }) {
  const me = useUser();
  const known = useKnownUser(id);
  const r = useRead(() => read('FindUser', { user: id }), [id]);
  // the header draws from what the list read, then from the full record
  const u = r.value ?? known;
  const holdings = useRead(() => read('ListUserHoldings', { user: id }), [id]);
  const people = useRead(() => read('ListUsers', {}), []);
  const tabs: Tab[] = ['access', 'resources', 'groups', 'holdings', u?.service_user ? 'keys' : 'sessions', 'activity'];
  const tab = useTab(tabs);
  const { ask: askFirst, Asking } = useAsk();
  const [asking, setAsking] = useState<Ask>(null);
  const isAdmin = !!(u?.admin || u?.super_admin);
  const canChange = !!u && !u.super_admin && (!u.admin || !!me?.super_admin);
  const mine = u?.id === me?.id;
  const x = r.value;
  const changed = (next?: Person) => {
    if (next && typeof next === 'object' && 'id' in next) r.mutate(next);
    else r.refetch();
    refreshFacts(true);
  };

  const toggleAdmin = async () => {
    if (!x) return;
    if (!x.admin) {
      const yes = await askFirst({
        title: t('settings.grantAdminTitle', { username: x.username }),
        body: t('settings.grantAdminLine'),
        confirm: t('settings.makeAdmin'),
      });
      if (!yes) return;
    }
    const next = await act(
      () => write('UpdateUserAdmin', { user: x.id, admin: !x.admin }),
      x.admin ? t('settings.usernameIsNoLongerAn', { username: x.username }) : t('settings.usernameIsAnAdmin', { username: x.username }),
    );
    if (next) changed(next);
  };
  const enable = async () => {
    if (!x) return;
    const next = await act(() => write('ReactivateUser', { user: id }), t('settings.usernameCanSignIn', { username: x.username }));
    if (next) changed(next);
  };
  const unlock = async () => {
    if (!x) return;
    const next = await act(() => write('UnlockUser', { user: id }), t('security.unlockedUsername', { username: x.username }));
    if (next !== undefined) r.refetch();
  };
  const reset2fa = async () => {
    if (!x) return;
    const yes = await askFirst({
      title: t('settings.resetUsernameSTwoStep', { username: x.username }),
      body: t('settings.theirAuthenticatorAndPasskeysStop'),
      confirm: t('settings.reset'),
    });
    if (!yes) return;
    const next = await act(() => write('ResetUserTwoFactor', { user: x.id }), t('settings.twoStepSignInIs'));
    if (next) changed(next);
  };

  // only what this admin may do to this person (what they may not do is left out, never greyed); what waits on
  // something else (enabling them first, not deleting yourself) stays, saying why
  const menu: MenuItem[] = !x
    ? []
    : [
        ...(me?.super_admin && !x.super_admin && !x.service_user
          ? [
              {
                label: x.admin ? t('settings.removeAdmin') : t('settings.makeAdmin'),
                icon: AwardIcon,
                disabled: !x.enabled,
                why: x.enabled ? undefined : t('settings.enableThemFirst'),
                onSelect: () => void toggleAdmin(),
              },
            ]
          : []),
        ...(!x.service_user && !x.logins?.includes('Ldap') && (canChange || mine)
          ? [{ label: t('settings.setAPassword'), icon: KeyRoundIcon, onSelect: () => setAsking('password') }]
          : []),
        ...(x.two_factor?.length && canChange
          ? [{ label: t('settings.resetTwoStepSignIn'), icon: ShieldIcon, onSelect: () => void reset2fa() }]
          : []),
        // the super admin hands the role to another admin (who needs two-step sign-in for it)
        ...(me?.super_admin && !mine && x.admin && !x.super_admin && !x.service_user
          ? [
              {
                label: t('security.handOverSuperAdmin'),
                icon: AwardIcon,
                // what Core's handover asks: a second step that counts for the security policy (`two_step_ok`)
                disabled: !x.enabled || !x.two_step_ok,
                why: !x.enabled
                  ? t('settings.enableThemFirst')
                  : x.two_step_ok
                    ? undefined
                    : x.two_step?.has.length
                      ? t('security.theyNeedTwoStepThatCounts')
                      : t('security.theyNeedTwoStep'),
                onSelect: () => setAsking('handover'),
              },
            ]
          : []),
        ...(holdings.value?.total && canChange
          ? [{ label: t('security.handOverWhatTheyHold'), icon: ArrowLeftRightIcon, onSelect: () => setAsking('transfer') }]
          : []),
        { label: '', separator: true },
        ...(x.enabled && canChange && !x.super_admin
          ? [
              {
                label: t('security.deactivate'),
                icon: BanIcon,
                danger: true,
                disabled: mine,
                why: mine ? t('settings.notYourself') : undefined,
                onSelect: () => setAsking('deactivate'),
              },
            ]
          : []),
        ...(x.super_admin || (x.admin && !me?.super_admin)
          ? []
          : [
              {
                label: t('settings.deleteUser'),
                icon: TrashIcon,
                danger: true,
                disabled: mine,
                why: mine ? t('settings.notYourself') : undefined,
                onSelect: () => {
                  holdings.refetch();
                  setAsking('delete');
                },
              },
            ]),
      ];

  const tabWords: Record<Tab, string> = {
    access: t('settings.access'),
    resources: t('settings.resources'),
    groups: t('security.groupsAndRoles'),
    holdings: t('security.holdings'),
    keys: t('settings.apiKeys'),
    sessions: t('audit.sessions'),
    activity: t('settings.activity'),
  };
  const counts: Partial<Record<Tab, number>> = {
    groups: (x?.groups?.length ?? 0) + (x?.roles?.length ?? 0) || undefined,
    holdings: holdings.value?.total || undefined,
  };

  return (
    <Page kind="resource">
      <ResourceHeader
        morphKey={id}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            {u ? <UserAvatar user={u} size="lg" /> : null}
            <span className="truncate">{u?.username ?? ' '}</span>
          </span>
        }
        titleText={u?.username ?? t('settings.user')}
        chips={u ? <UserChips u={u} /> : undefined}
        facts={
          u ? (
            // the facts stand apart by their gap, as every header's do: no separator to hang at a line's end or start the next
            <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-ui text-muted-foreground">
              {[
                u.service_user
                  ? u.service_description || t('settings.serviceUser2')
                  : (u.logins ?? []).map(loginLabel).join(', ') || t('settings.noSignInYet'),
                !u.service_user && (u.passkeys ?? []).length ? t('count.passkey', { n: u.passkeys.length }) : undefined,
                u.display_name,
                u.email,
                u.managed_by ? t('security.provisionedBySso') : undefined,
                u.deactivated_at ? t('security.deactivatedAgo', { ago: ago(u.deactivated_at) }) : undefined,
                !u.service_user && (u.last_seen ? t('settings.lastSeenAgo', { ago: ago(u.last_seen) }) : t('settings.notSeenYet')),
                u.created_at ? t('settings.sinceDatetime', { dateTime: dateTime(u.created_at) }) : undefined,
              ]
                .filter(Boolean)
                .map((fact, i) => (
                  <span key={i} className="min-w-0 break-words">
                    {fact}
                  </span>
                ))}
            </span>
          ) : undefined
        }
        actions={
          <>
            {x && !x.enabled && !x.service_user && canChange ? (
              <Button onClick={() => void enable()}>
                <LogInIcon aria-hidden="true" />
                {t('settings.letThemSignIn')}
              </Button>
            ) : null}
            {x?.locked_until ? (
              <Button variant="outline" onClick={() => void unlock()}>
                <UnlockIcon aria-hidden="true" />
                {t('security.unlock')}
              </Button>
            ) : null}
            <MoreButton size="icon" items={menu} />
          </>
        }
        tabs={tabs.map((it) => ({ id: it, label: tabWords[it], count: counts[it] }))}
        tab={tab}
        onTabChange={(it) => setQuery({ tab: it === 'access' ? null : it })}
      />
      {r.fault ? (
        <div className="px-5 pt-5">
          <FaultNotice of={r} />
        </div>
      ) : null}
      {x ? (
        <TabBody tab={tab}>
          {tab === 'access' ? (
            <Access user={x} canChange={canChange} onChanged={changed} />
          ) : tab === 'resources' ? (
            <Columns
              main={
                <ResourceGrants
                  target={{ type: 'User', id: x.id }}
                  disabled={isAdmin ? t('settings.adminsCanDoEverythingAlready') : !x.enabled ? t('settings.enableThemFirst') : undefined}
                />
              }
              side={<HowGrantsAdd />}
            />
          ) : tab === 'groups' ? (
            <Groups user={x} onChanged={() => changed()} />
          ) : tab === 'holdings' ? (
            <Holdings h={holdings.value} of={holdings} mayTransfer={canChange} onTransfer={() => setAsking('transfer')} />
          ) : tab === 'keys' ? (
            <ServiceKeys user={x} />
          ) : tab === 'sessions' ? (
            <Sessions user={{ id: x.id, username: x.username }} mayRevoke={canChange || mine} />
          ) : (
            <Activity user={x} />
          )}
        </TabBody>
      ) : !r.fault ? (
        <p role="status" className="px-5 pt-5 text-ui text-muted-foreground">
          {t('settings.readingTheirAccess')}
        </p>
      ) : null}
      {x ? (
        <UserDialogs
          user={x}
          asking={asking}
          close={() => setAsking(null)}
          holdings={holdings.value}
          rehold={holdings.refetch}
          others={(people.value ?? []).filter((p) => p.id !== x.id && p.enabled)}
          me={me}
          onChanged={changed}
        />
      ) : null}
      <Asking />
    </Page>
  );
}

/** the states of their account, as chips beside the name */
function UserChips({ u }: { u: Person }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-user-chips="">
      <RoleChip user={u} />
      {u.directory_refused ? (
        <Badge variant="destructive" title={u.directory_refused_why}>
          <BanIcon aria-hidden="true" />
          {t('settings.refusedByTheDirectory')}
        </Badge>
      ) : null}
      {u.locked_until ? (
        <Badge variant="warning" title={t('security.lockedUntil', { at: dateTime(u.locked_until) })}>
          <LockIcon aria-hidden="true" />
          {t('security.lockedOut')}
        </Badge>
      ) : null}
      {u.two_step_due ? (
        <Badge
          variant={u.two_step_due <= Date.now() ? 'warning' : 'outline'}
          title={t('security.twoStepDueBy', { at: dateTime(u.two_step_due), counts: u.two_step.counts })}
        >
          <ClockIcon aria-hidden="true" />
          {t('security.twoStepDue')}
        </Badge>
      ) : null}
      {u.two_step?.has.length ? (
        <Badge
          variant="outline"
          data-user-two-step={u.two_step.has.join('_')}
          title={t('settings.twoStepWith', { has: u.two_step.has.join('_') })}
        >
          <ShieldCheckIcon aria-hidden="true" />
          {t('settings.twoStepOn')}
        </Badge>
      ) : null}
    </span>
  );
}

// ------------------------------------------------------------------ access: the grid (its own save bar), then what they may add (at once)
function Access({ user, canChange, onChanged }: { user: Person; canChange: boolean; onChanged: (u?: Person) => void }) {
  const isAdmin = !!(user.admin || user.super_admin);
  const setRight = async (k: 'create_servers' | 'create_builds', v: boolean) => {
    const next = await act(() => write('UpdateUserCreateRights', { user: user.id, [k]: v }), t('parts.saved'));
    if (next) onChanged(next);
  };
  const grid = isAdmin ? (
    // an admin may do everything: one line and the way to roles, not a grid of locks
    <Section
      title={t('settings.everyResourceOfAType')}
      actions={
        <A href="/settings/groups" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('settings.groupsAndRoles')}
        </A>
      }
    >
      <p className="text-ui text-muted-foreground">{t('settings.adminsCanDoEverything')}</p>
    </Section>
  ) : (
    <Section
      title={t('settings.everyResourceOfAType')}
      description={!user.enabled ? t('settings.enableThemFirst') : t('count.typeGranted', { n: grantCount(user.all as TypeGrants) })}
      flush
    >
      <TypeMatrix
        label={t('settings.whatUsernameMayDo', { username: user.username })}
        all={(user.all ?? {}) as TypeGrants}
        lockedWhy={!user.enabled ? t('settings.enableThemFirst') : undefined}
        onSave={async (list: [ResourceType, Grant][]) => {
          for (const [it, g] of list)
            await write('GrantOnType', { user_target: { type: 'User', id: user.id }, resource_type: it, permission: g });
          onChanged();
        }}
      />
    </Section>
  );
  // the grid takes the page's width (it is wide); what they may add and what a service user is for under it
  return (
    <div className="grid min-w-0 gap-5">
      {grid}
      <div className="grid min-w-0 gap-5 min-[1080px]:grid-cols-2">
        {/* an admin may add anything: nothing to choose */}
        {!isAdmin ? (
          <Section title={t('settings.base')} description={canChange ? undefined : t('settings.onlyASuperAdminChanges')} flush>
            <RowList label={t('settings.base')}>
              <SwitchRow
                icon={ServerIcon}
                title={t('settings.mayAddServers')}
                line={t('settings.theyGetWriteOnThe')}
                checked={!!user.may_create_servers}
                onChange={(v) => void setRight('create_servers', v)}
                label={t('settings.mayAddServers')}
                disabled={!canChange}
                why={t('settings.onlyASuperAdminChanges')}
              />
              <SwitchRow
                icon={HammerIcon}
                title={t('settings.mayAddBuilds')}
                line={t('settings.theyGetWriteOnThe2')}
                checked={!!user.may_create_builds}
                onChange={(v) => void setRight('create_builds', v)}
                label={t('settings.mayAddBuilds')}
                disabled={!canChange}
                why={t('settings.onlyASuperAdminChanges')}
              />
            </RowList>
          </Section>
        ) : null}
        {user.service_user ? <ServiceDescription user={user} onChanged={onChanged} /> : null}
      </div>
    </div>
  );
}

function ServiceDescription({ user, onChanged }: { user: Person; onChanged: (u?: Person) => void }) {
  const id = useId();
  const [text, setText] = useState(user.service_description ?? '');
  const save = async () => {
    const next = await act(() => write('UpdateServiceUserDescription', { user: user.username, description: text }), t('parts.saved'));
    if (next) onChanged(next);
  };
  return (
    <Section title={t('settings.whatItIsFor')}>
      <DialogField label={t('settings.whatItIsFor')} id={id} line={t('settings.pressEnterToSave')}>
        <TextField id={id} value={text} onInput={setText} onEnter={() => void save()} />
      </DialogField>
    </Section>
  );
}

/** how grants on types, single resources and groups add up (beside the grants) */
function HowGrantsAdd() {
  const code = (inner: ReactNode) => <code className="font-mono">{inner}</code>;
  return (
    <Section title={t('settings.howGrantsAddUp')}>
      <Facts
        className="grid-cols-1 sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)]"
        rows={[
          [t('settings.levels'), t('settings.writeIncludesExecuteExecuteIncludes')],
          [t('settings.specifics'), t('settings.terminalAttachInspectLogsAnd')],
          [t('settings.patterns'), <Msg key="p" k="settings.aNameBetweenBackslashesLike" values={{ code }} />],
          [t('settings.together'), t('settings.someoneHasTheMostThat')],
          [t('settings.inherited'), t('settings.appsAndDeploymentsTakeTerminal')],
        ]}
      />
    </Section>
  );
}

// ------------------------------------------------------------------ groups and roles
function Groups({ user, onChanged }: { user: Person; onChanged: () => void }) {
  const groups = useRead(() => read('ListUserGroups', {}), []);
  const roles = useRead(() => read('ListRoles'), []);
  const isIn = (g: Group) => g.everyone || g.users.includes(user.id);
  const isAdmin = !!(user.admin || user.super_admin);
  const set = async (g: Group, member: boolean) => {
    await act(
      () => write(member ? 'AddUserToUserGroup' : 'RemoveUserFromUserGroup', { user_group: g.id, user: user.id }),
      member ? t('settings.addedToName', { name: g.name }) : t('settings.removedFromName', { name: g.name }),
    );
    groups.refetch();
    onChanged();
  };
  const holds = (r: Role) => (r.bindings ?? []).some((b) => b.subject.type === 'User' && b.subject.id === user.id);
  /** the groups of theirs a role is bound to (it is theirs through them, whatever the switch says) */
  const through = (r: Role) =>
    (r.bindings ?? [])
      .filter((b) => b.subject.type === 'UserGroup' && (groups.value ?? []).some((g) => g.id === b.subject.id && isIn(g)))
      .map((b) => b.subject_name ?? '');
  const bind = async (r: Role, on: boolean) => {
    await act(
      () => write(on ? 'BindRole' : 'UnbindRole', { role: r.id, user_target: { type: 'User', id: user.id } }),
      on
        ? t('settings.gaveUsernameTheRoleName', { username: user.username, name: r.name })
        : t('security.tookRoleFrom', { username: user.username, name: r.name }),
    );
    roles.refetch();
    onChanged();
  };
  const gs = groups.value ?? [];
  const rs = roles.value ?? [];
  const allLink = (words: string) => (
    <A href="/settings/groups" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
      {words}
    </A>
  );
  return (
    <Columns
      main={
        <>
          <Section
            title={t('settings.theirGroups')}
            description={
              groups.value
                ? gs.length
                  ? t('settings.inFiltercountOfT', { filterCount: gs.filter(isIn).length, t: t('count.group', { n: gs.length }) })
                  : t('settings.noneYetAGroupGrants')
                : undefined
            }
            actions={allLink(t('settings.allGroups'))}
            flush
          >
            {groups.fault ? (
              <div className="p-3">
                <FaultNotice of={groups} />
              </div>
            ) : !groups.value ? (
              <p role="status" className="px-4 py-3 text-ui text-muted-foreground">
                {t('settings.readingGroups')}
              </p>
            ) : gs.length ? (
              <RowList label={t('settings.groups')}>
                {gs.map((g) => (
                  <SwitchRow
                    key={g.id}
                    icon={g.everyone ? BuildingIcon : GroupIcon}
                    title={g.name}
                    line={`${g.everyone ? t('settings.holdsEveryone') : t('count.member', { n: g.users.length })} · ${t('count.typeGranted', { n: grantCount(g.all as TypeGrants) })}`}
                    checked={isIn(g)}
                    onChange={(v) => void set(g, v)}
                    label={t('settings.usernameIsInName', { username: user.username, name: g.name })}
                    disabled={g.everyone}
                    why={g.everyone ? t('settings.everyoneIsInThisGroup') : undefined}
                  />
                ))}
              </RowList>
            ) : null}
          </Section>
          <Section
            title={t('settings.roles')}
            description={
              roles.value
                ? rs.length
                  ? t('security.rolesHeld', { held: rs.filter((r) => holds(r) || through(r).length).length, n: rs.length })
                  : t('settings.noneYetMakeThemOn')
                : undefined
            }
            actions={allLink(t('security.allRoles'))}
            flush
          >
            {roles.fault ? (
              <div className="p-3">
                <FaultNotice of={roles} />
              </div>
            ) : (
              <RowList label={t('settings.roles')}>
                {rs.map((r) => (
                  <SwitchRow
                    key={r.id}
                    icon={IdCardIcon}
                    title={r.name}
                    line={dots([
                      r.description || t('count.grant', { n: grantCount(r.all) + r.targets.length }),
                      (r.capabilities ?? []).map(capabilityWords).join(', '),
                      through(r).length ? t('security.throughGroups', { groups: through(r).join(', ') }) : '',
                    ])}
                    checked={holds(r)}
                    onChange={(v) => void bind(r, v)}
                    label={t('security.usernameHoldsRole', { username: user.username, name: r.name })}
                    disabled={isAdmin || !user.enabled}
                    why={isAdmin ? t('settings.adminsCanDoEverythingAlready') : !user.enabled ? t('settings.enableThemFirst') : undefined}
                  />
                ))}
              </RowList>
            )}
          </Section>
        </>
      }
      side={gs.some(isIn) ? <ThroughGroups user={user} groups={gs} /> : undefined}
    />
  );
}

// ------------------------------------------------------------------ what they hold
function Holdings({
  h,
  of,
  mayTransfer,
  onTransfer,
}: {
  h: UserHoldings | undefined;
  of: Parameters<typeof FaultNotice>[0]['of'];
  mayTransfer: boolean;
  onTransfer: () => void;
}) {
  const also: [ReactNode, ReactNode][] = h
    ? ([
        [t('settings.tags'), h.tags.length ? h.tags.map((x) => x.name).join(', ') : undefined],
        [t('settings.serviceUsers'), h.service_users.length ? h.service_users.map((x) => x.username).join(', ') : undefined],
        [t('security.openInvitations'), h.invitations.length ? h.invitations.map((x) => x.username).join(', ') : undefined],
        [t('settings.apiKeys'), h.api_keys ? t('security.keysGoWithThem', { n: h.api_keys }) : undefined],
      ].filter(([, v]) => v !== undefined) as [ReactNode, ReactNode][])
    : [];
  return (
    <Columns
      main={
        <Section
          title={t('security.runsAsThem')}
          description={h?.resources.length ? t('security.nResources', { n: h.resources.length }) : undefined}
          actions={
            h?.total && mayTransfer ? (
              <Button variant="outline" size="sm" onClick={onTransfer}>
                <ArrowLeftRightIcon aria-hidden="true" />
                {t('security.handOver')}
              </Button>
            ) : undefined
          }
          flush
        >
          <FaultNotice of={of} />
          <RowList label={t('security.runsAsThem')}>
            {h?.resources.length ? (
              h.resources.map((x) => (
                <li key={`${x.type}:${x.id}`}>
                  <A
                    href={hrefOf(x.type, x.id)}
                    morph={false}
                    className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                  >
                    <RowTile icon={BoltIcon} />
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-foreground">{x.name}</span>
                      <span className="truncate text-meta text-muted-foreground">
                        {x.limited_key ? t('security.kindSavedWithKey', { type: x.type }) : kindName(x.type)}
                      </span>
                    </span>
                  </A>
                </li>
              ))
            ) : (
              <Row
                lead={<RowTile icon={CheckCircleIcon} />}
                title={h ? t('security.nothingRunsAsThem') : t('parts.reading')}
                line={t('security.runsAsThemLine')}
              />
            )}
          </RowList>
        </Section>
      }
      side={
        also.length ? (
          <Section title={t('security.alsoTheirs')}>
            <Facts rows={also} />
          </Section>
        ) : undefined
      }
    />
  );
}

// ------------------------------------------------------------------ a service user's API keys
type KeyRow = ReadResult<'ListApiKeysForServiceUser'>[number];
function ServiceKeys({ user }: { user: Person }) {
  const keys = useRead(() => read('ListApiKeysForServiceUser', { user: user.id }), [user.id]);
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<MadeKey | null>(null);
  const { ask, Asking } = useAsk();
  const revoke = async (k: KeyRow) => {
    const yes = await ask({
      title: t('settings.revokeName', { name: k.name || t('settings.theKey2') }),
      body: t('settings.callsSignedWithItFail'),
      confirm: t('settings.revoke'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DeleteApiKeyForServiceUser', { key: k.key }), t('settings.revokedName', { name: k.name }));
    keys.refetch();
  };
  const list = keys.value ?? [];
  // the keys beside how a key is sent (the curl call, as the service user)
  return (
    <Columns
      main={
        <>
          {made ? (
            <Section
              title={t('settings.nameIsMade', { name: made.name })}
              description={keyScopeWords(made)}
              actions={
                <Button variant="ghost" size="sm" onClick={() => setMade(null)}>
                  {t('security.done')}
                </Button>
              }
            >
              <div className="grid gap-3" data-made-key="">
                <CopyValue value={made.secret} label={t('settings.nameSecret', { name: made.name })} />
                <Facts rows={[[t('settings.key'), <code className="font-mono">{made.key}</code>]]} />
                <p className="text-meta text-muted-foreground">{t('settings.thisIsTheOnlyTime2', { key: made.key })}</p>
              </div>
            </Section>
          ) : null}
          <Section
            title={t('settings.keys')}
            description={dots([keys.value ? t('count.apiKey', { n: list.length }) : '', t('settings.chooseWhatItMayDo')])}
            actions={
              <Button variant="outline" size="sm" onClick={() => setMaking(true)}>
                <PlusIcon aria-hidden="true" />
                {t('settings.newKey')}
              </Button>
            }
            flush
          >
            {keys.fault ? (
              <div className="p-3">
                <FaultNotice of={keys} />
              </div>
            ) : (
              <RowList label={t('settings.keys')}>
                {list.length ? (
                  list.map((k) => (
                    <Row
                      key={k.key}
                      data-row={k.key}
                      lead={<RowTile icon={KeyIcon} />}
                      title={
                        <span className="flex flex-wrap items-center gap-2">
                          {k.name}
                          <span className="text-meta text-muted-foreground">{keyAccessWord(k)}</span>
                        </span>
                      }
                      line={dots([
                        t('settings.onKeywherewords', { keyWhereWords: keyWhereWords(k) }),
                        k.key,
                        k.last_used_at ? t('settings.usedAgo', { ago: ago(k.last_used_at) }) : t('settings.neverUsed'),
                        k.expires
                          ? k.expires < Date.now()
                            ? t('settings.endedAgo2', { ago: ago(k.expires) })
                            : t('parts.endsAt', { at: dateTime(k.expires) })
                          : t('parts.neverEnds'),
                        t('settings.madeAgo', { ago: ago(k.created_at) }),
                      ])}
                      end={
                        <Button variant="ghost" size="sm" onClick={() => void revoke(k)}>
                          {t('settings.revoke')}
                        </Button>
                      }
                    />
                  ))
                ) : (
                  <Row
                    lead={<RowTile icon={KeyIcon} />}
                    title={keys.loading ? t('settings.readingKeys') : t('settings.noKeysYet')}
                    line={t('settings.aKeyIsHowThis')}
                  />
                )}
              </RowList>
            )}
          </Section>
          <MakeKeyDialog
            open={making}
            onClose={() => setMaking(false)}
            access="Operate"
            name=""
            forUser={user.id}
            onMade={(k) => {
              setMaking(false);
              setMade(k);
              keys.refetch();
            }}
          />
          <Asking />
        </>
      }
      side={<HowToCall who={user.username} />}
    />
  );
}

// ------------------------------------------------------------------ what they did
function Activity({ user }: { user: Person }) {
  const runs = useRead(() => read('ListActivity', { operator: user.id, limit: 400 }), [user.id]);
  const all = runs.value ?? [];
  const latest = all.slice(0, 60);
  // what they did most, by kind of run
  const kinds = useMemo(() => {
    const m = new Map<string, { n: number; failed: number }>();
    for (const u of latest) {
      const k = m.get(u.operation) ?? { n: 0, failed: 0 };
      k.n++;
      if (runFailed(u)) k.failed++;
      m.set(u.operation, k);
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8);
  }, [latest]);
  const failed = latest.filter(runFailed).length;
  return (
    <Columns
      main={
        <Section
          title={t('settings.whatTheyRanAndChanged')}
          description={
            latest.length
              ? t('settings.theLastT', { t: t('count.run', { n: latest.length }) })
              : runs.loading
                ? t('settings.reading2')
                : t('settings.nothingYetEveryRunAnd')
          }
          flush
        >
          {runs.fault ? (
            <div className="p-3">
              <FaultNotice of={runs} />
            </div>
          ) : (
            <div role="list" aria-label={t('settings.runs')} className="grid divide-y divide-border">
              {latest.map((x) => (
                <div role="listitem" key={x.id}>
                  <RunRow
                    u={x}
                    morph
                    on={x.target.type === 'System' ? t('settings.settings') : (store.nameOf(x.target.type, x.target.id) ?? x.target.type)}
                    line={ago(x.start_ts)}
                  />
                </div>
              ))}
            </div>
          )}
        </Section>
      }
      side={
        latest.length ? (
          <>
            <TheirDays user={user} runs={all} />
            <Section title={t('settings.byKind')} description={failed ? t('settings.failedFailed', { failed }) : undefined} flush>
              <RowList label={t('settings.byKind')}>
                {kinds.map(([op, k]) => (
                  <Row
                    key={op}
                    lead={<RowTile icon={k.failed ? XCircleIcon : CheckCircleIcon} tone={k.failed ? 'fail' : undefined} />}
                    title={`${opWords(op)}: ${k.n}`}
                    line={k.failed ? t('settings.failedFailed', { failed: k.failed }) : undefined}
                  />
                ))}
              </RowList>
            </Section>
          </>
        ) : undefined
      }
    />
  );
}

/** their last two weeks: how many runs and changes a day, the failed part in red */
function TheirDays({ user, runs }: { user: Person; runs: UpdateItem[] }) {
  const lang = locale();
  const days = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const out = Array.from({ length: 14 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() - 13 + i);
      return {
        start: d.getTime(),
        n: 0,
        failed: 0,
        label: i === 13 ? t('settings.today') : d.toLocaleDateString(lang, { weekday: 'short' }),
        long: d.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' }),
      };
    });
    for (const u of runs)
      for (let i = 13; i >= 0; i--)
        if (u.start_ts >= out[i]!.start) {
          out[i]!.n++;
          if (runFailed(u)) out[i]!.failed++;
          break;
        }
    return out;
  }, [runs, lang]);
  const total = days.reduce((a, d) => a + d.n, 0);
  const failed = days.reduce((a, d) => a + d.failed, 0);
  const most = Math.max(1, ...days.map((d) => d.n));
  return (
    <Section
      title={t('settings.theirLastTwoWeeks')}
      description={
        total
          ? `${t('count.runAndChange', { n: total })}${failed ? t('settings.failedFailed2', { failed }) : t('settings.noneFailed')}`
          : t('settings.nothingIn14Days')
      }
    >
      <div
        role="list"
        aria-label={t('settings.whatUsernameRanAndChanged', { username: user.username })}
        className="grid grid-cols-14 items-end gap-1"
      >
        {days.map((d) => (
          <div
            key={d.start}
            role="listitem"
            title={`${d.long}: ${t('count.runOrChange', { n: d.n })}${d.failed ? t('settings.failedFailed2', { failed: d.failed }) : ''}`}
            className="grid justify-items-center gap-1"
          >
            <span className="text-meta text-muted-foreground tabular-nums">{d.n || ''}</span>
            <span className="flex h-16 w-full items-end">
              <span
                className={cn('flex w-full flex-col justify-end overflow-hidden rounded-sm', d.n ? 'bg-muted-foreground/50' : 'bg-border')}
                style={{ height: d.n ? `${Math.max(8, (d.n / most) * 100)}%` : '2px' }}
              >
                {d.failed ? <span className="w-full bg-destructive" style={{ height: `${(d.failed / d.n) * 100}%` }} /> : null}
              </span>
            </span>
            <span className="truncate text-meta text-muted-foreground">{d.label}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ the dialogs of the More menu
function UserDialogs({
  user,
  asking,
  close,
  holdings,
  rehold,
  others,
  me,
  onChanged,
}: {
  user: Person;
  asking: Ask;
  close: () => void;
  holdings: UserHoldings | undefined;
  rehold: () => void;
  others: Person[];
  me: Pick<Person, 'id' | 'totp_enabled'> | null;
  onChanged: (u?: Person) => void;
}) {
  const id = useId();
  const [to, setTo] = useState('');
  const [force, setForce] = useState(false);
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  // handing the super admin role on asks for everything the account has, together (StrongProof.tsx): Core says what
  // that is, read as the dialog opens
  const handover = useRead(() => read('GetSuperAdminHandover', {}), asking === 'handover' ? [] : null);
  const proof = useStrongProof(handover.value?.asks ?? NO_STRONG_ASKS, asking === 'handover');
  useEffect(() => {
    if (!asking) return;
    setTo('');
    setForce(false);
    setReason('');
    setPassword('');
  }, [asking]);
  const rule = usePasswordRule(password);
  const options = others.map((x) => ({ value: x.id, label: x.username }));
  const held = holdings?.total ?? 0;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  // what Hand over still waits for, said on it: Core's word on what is asked, then what of it is not there yet
  const handoverWaits = handover.value ? proof.missing : t('security.proofStillLoading');
  /**
   * Hand the super admin role on, proven with everything the account has: what was typed, and a touch of its key
   * where that is the second step (`touch`: in place of a code). An account with none of them sends nothing: its
   * sign-in of the last ten minutes is the proof.
   */
  const handOver = (touch: boolean) =>
    run(async () => {
      let proofSent: { password?: string; code?: string; assertion?: object };
      try {
        proofSent = await proof.collect(touch);
      } catch (e) {
        // the touch was cancelled or took too long, or Core handed out no challenge
        toast.error(t('profile.theKeyDidNotConfirm'), {
          description: (e as Error).name === 'NotAllowedError' ? t('profile.itWasCancelledOrTook') : String((e as Error).message ?? e),
        });
        return;
      }
      const ok = await act(
        () => write('TransferSuperAdmin', { to: user.id, ...proofSent }),
        t('security.superAdminHandedOver', { username: user.username }),
      );
      if (ok !== undefined) {
        close();
        if (me) store.patchUser(me.id, { super_admin: false });
        onChanged();
      } else if (signInAgain()) close(); // asked to sign in again, in that dialog
    });
  const pickTo = (opts: { value: string; label: string }[], withNobody: boolean) => {
    const items = withNobody ? [{ value: '', label: t('security.nobody2') }, ...opts] : opts;
    return (
      <DialogField label={t('security.handThemTo')} id={`${id}-to`} line={t('security.handOverNote')}>
        <Select<string>
          items={items}
          value={to}
          onValueChange={(v) => {
            setTo(v ?? '');
            setForce(false);
          }}
        >
          <SelectTrigger id={`${id}-to`} className="w-full">
            <SelectValue placeholder={t('security.nobody2')} />
          </SelectTrigger>
          <SelectContent>
            {items.map((o) => (
              <SelectItem key={o.value || 'nobody'} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </DialogField>
    );
  };
  const frame = (open: boolean, title: string, description: string, body: ReactNode, main: ReactNode, name: string) => (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md" data-dialog={name}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {body ? <div className="grid gap-4">{body}</div> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('settings.cancel')}
          </Button>
          {main}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return (
    <>
      {frame(
        asking === 'delete',
        t('settings.deleteUsername', { username: user.username }),
        held ? t('security.deleteHoldsLine', { n: held, resources: holdings!.resources.length }) : t('settings.theirSessionsApiKeysGrants'),
        held ? (
          <>
            {pickTo(options, true)}
            <label className="flex items-center justify-between gap-3 text-ui text-foreground">
              <span>{t('security.deleteAnyway')}</span>
              <Switch
                aria-label={t('security.deleteAnyway')}
                checked={force}
                onCheckedChange={(v) => {
                  setForce(v);
                  if (v) setTo('');
                }}
              />
            </label>
          </>
        ) : null,
        <Button
          data-dialog-main=""
          variant="destructive"
          disabled={!!held && !to && !force}
          working={busy}
          onClick={() =>
            void run(async () => {
              const ok = await act(
                () => write('DeleteUser', { user: user.id, ...(to ? { transfer_to: to } : {}), ...(force ? { force: true } : {}) }),
                t('settings.deletedUsername', { username: user.username }),
              );
              if (ok !== undefined) {
                close();
                refreshFacts(true);
                go('/settings/users', { force: true });
              } else rehold();
            })
          }
        >
          {t('settings.deleteUser')}
        </Button>,
        'delete',
      )}
      {frame(
        asking === 'deactivate',
        t('security.deactivateUsername', { username: user.username }),
        t('security.deactivateLine'),
        <DialogField label={t('security.reasonOptional')} id={`${id}-why`} line={t('security.reasonLine')}>
          <TextField id={`${id}-why`} value={reason} onInput={setReason} placeholder={t('security.reasonPlaceholder')} />
        </DialogField>,
        <Button
          data-dialog-main=""
          variant="destructive"
          working={busy}
          onClick={() =>
            void run(async () => {
              const next = await act(
                () => write('DeactivateUser', { user: user.id, reason: reason.trim() }),
                t('security.deactivatedUsername', { username: user.username }),
              );
              if (next) {
                close();
                onChanged(next);
              }
            })
          }
        >
          {t('security.deactivate')}
        </Button>,
        'deactivate',
      )}
      {frame(
        asking === 'transfer',
        t('security.handOverTitle', { username: user.username }),
        t('security.handOverLine'),
        pickTo(options, false),
        <Button
          data-dialog-main=""
          disabled={!to}
          working={busy}
          onClick={() =>
            void run(async () => {
              const r = await act(() => write('TransferUserHoldings', { from: user.id, to }));
              if (r) {
                close();
                const words = t('security.handedOver', { n: r.transferred.length, left: r.left.length });
                if (r.left.length) toast.info(words);
                else toast.success(words);
                rehold();
              }
            })
          }
        >
          {t('security.handOver')}
        </Button>,
        'transfer',
      )}
      {frame(
        asking === 'handover',
        t('security.handOverSuperAdminTo', { username: user.username }),
        t('security.handOverSuperAdminLine'),
        handover.fault ? (
          <FaultNotice of={handover} />
        ) : (
          <StrongProofFields proof={proof} busy={busy} onTouch={() => void handOver(true)} />
        ),
        // never disabled for what is missing: it says what it waits for
        <Why why={busy ? undefined : handoverWaits}>
          <Button data-dialog-main="" variant="destructive" working={busy} onClick={() => void handOver(false)}>
            {t('security.handOver')}
          </Button>
        </Why>,
        'handover',
      )}
      {frame(
        asking === 'password',
        t('settings.aNewPasswordForUsername', { username: user.username }),
        t('settings.theyAreSignedOutEverywhere'),
        <DialogField label={t('settings.newPassword')} id={`${id}-pw`} line={rule.hint}>
          <TextField id={`${id}-pw`} type="password" value={password} onInput={setPassword} autoComplete="new-password" />
        </DialogField>,
        <Why why={rule.problem}>
          <Button
            data-dialog-main=""
            working={busy}
            onClick={() =>
              void run(async () => {
                const ok = await act(() => write('SetUserPassword', { user: user.id, password }), t('settings.passwordSet'));
                if (ok !== undefined) {
                  close();
                  onChanged();
                }
              })
            }
          >
            {t('settings.setPassword')}
          </Button>
        </Why>,
        'password',
      )}
      {/* handing the role on by an account with no password and no second step asks for a fresh sign-in here */}
      <SignInAgain />
    </>
  );
}

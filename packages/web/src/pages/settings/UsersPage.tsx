/**
 * Settings › Users (admins): everyone who can sign in and the service users that call the API, as a table in a card
 * with its filters (People, Service users, Waiting, Invited: kept in the address as `show`) and a search. A row says
 * who they are, what they are, how they sign in, two-step sign-in and when they were last seen, or that they wait to be
 * let in, were deactivated, or are locked out after wrong sign-ins; the people invited who have not come yet are rows
 * too (until when their link works; withdrawing it asks first). A press on a row opens the person's page, growing into
 * its header. Invite is the page's one filled button: a single-use link, shown once.
 *
 * Above the table, when there are any: the accounts a first sign-in through a provider made, waiting for approval (Approve,
 * Deny asks first). Beside it: how people sign in, what to do next on a small install, and the latest changes to people
 * and access.
 */
import { useEffect, useId, useMemo, useState, type MouseEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { Toggle } from '@/etro/ui/toggle';
import {
  BracesIcon,
  CheckIcon,
  FingerprintIcon,
  KeyRoundIcon,
  MailIcon,
  SitemapIcon,
  ShieldCheckIcon,
  TrashIcon,
  UserPlusIcon,
} from '@/etro/ui/icons';
import type { Invitation } from '@vigil/shared';
import { aheadAnswer, read, write } from '../../lib/api';
import { usePasswordRule } from '../../lib/sign-in-info';
import { ago, dateTime } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A, go, setQuery, useQuery } from '../../lib/router';
import { providerName } from '../../lib/sign-in';
import { useUser } from '../../lib/store';
import { Section } from '../../components/page';
import { RowTile } from '../../components/SidePanels';
import { TextField } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { refreshFacts } from '../../shell/settings-pages';
import { act, AdminOnly, Chip, LatestChanges, SettingsPage } from './kit';
import { loginLabel, rememberUsers, roleWord, UserAvatar, type Group, type Person } from './people';
import { CopyValue, DialogField, Row, RowList, dots } from './rows';
import { t } from '../../i18n';

const POLL_MS = 10_000;

type Filter = 'all' | 'people' | 'service' | 'waiting' | 'invited';
const FILTERS: Filter[] = ['people', 'service', 'waiting', 'invited'];
/** the writes that change who signs in and what they may do */
const PEOPLE_OPS = [
  'User',
  'Permission',
  'Role',
  'ApiKey',
  'TwoFactor',
  'Password',
  'Invitation',
  'Holdings',
  'SuperAdmin',
  'SignIn',
  'Login',
];
const filterWord = (f: Filter) =>
  f === 'people'
    ? t('settings.people')
    : f === 'service'
      ? t('settings.serviceUsers')
      : f === 'invited'
        ? t('security.invited')
        : t('settings.waiting');

export function UsersPage() {
  return (
    <AdminOnly title={t('settings.users')}>
      <Users />
    </AdminOnly>
  );
}

function Users() {
  const me = useUser();
  const q = useQuery();
  const show = q.get('show') as Filter | null;
  const filter: Filter = show && FILTERS.includes(show) ? show : 'all';
  const [needle, setNeedle] = useState('');
  // a fresh load of this page asked for them ahead (routes.tsx): its first draw has them
  // read again while the page is looked at: an invitation is accepted, an account locked, somewhere else
  const users = useRead(() => read('ListUsers', {}), [], { initial: aheadAnswer('ListUsers', {}), pollMs: POLL_MS, keepOnFailure: true });
  const invitations = useRead(() => read('ListInvitations', {}), [], {
    initial: aheadAnswer('ListInvitations', {}),
    pollMs: POLL_MS,
    keepOnFailure: true,
  });
  const groups = useRead(() => read('ListUserGroups', {}), [], { initial: aheadAnswer('ListUserGroups', {}) });
  const [making, setMaking] = useState<false | 'person' | 'service'>(false);
  const [inviting, setInviting] = useState(false);
  const { ask, Asking } = useAsk();
  useEffect(() => {
    rememberUsers(users.value);
  }, [users.value]);

  const all = users.value ?? [];
  const people = all.filter((u) => !u.service_user);
  const service = all.filter((u) => u.service_user);
  // waiting: signed up (or came in by single sign-on) and not yet let in; someone an admin deactivated is not waiting
  const waiting = people.filter((u) => !u.enabled && !u.deactivated_at);
  const invited = (invitations.value ?? []).filter((i) => i.state === 'open');
  const count: Record<Filter, number> = {
    all: all.length,
    people: people.length,
    service: service.length,
    waiting: waiting.length,
    invited: invited.length,
  };
  /** made by a first sign-in through a provider, waiting for an admin */
  const pending = people.filter((u) => !u.enabled && u.pending_approval);
  const n = needle.trim().toLowerCase();
  const shown = all
    .filter((u) =>
      filter === 'invited'
        ? false
        : filter === 'people'
          ? !u.service_user
          : filter === 'service'
            ? u.service_user
            : filter === 'waiting'
              ? !u.enabled && !u.service_user && !u.deactivated_at
              : true,
    )
    .filter((u) => !n || u.username.toLowerCase().includes(n) || (u.email ?? '').toLowerCase().includes(n));
  const shownInvited =
    filter === 'service' || filter === 'waiting'
      ? []
      : invited.filter((i) => !n || i.username.toLowerCase().includes(n) || i.email.toLowerCase().includes(n));

  const decided = () => {
    users.refetch();
    refreshFacts(true);
  };
  const approve = async (u: Person) => {
    await act(() => write('ApproveUser', { user: u.id }), t('settings.usApproved', { name: u.username }));
    decided();
  };
  const deny = async (u: Person) => {
    const yes = await ask({
      title: t('settings.usDenyTitle', { name: u.username }),
      body: t('settings.usDenyBody'),
      confirm: t('settings.usDeny'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DenyUser', { user: u.id }), t('settings.usDenied', { name: u.username }));
    decided();
  };
  const withdraw = async (i: Invitation) => {
    const yes = await ask({
      title: t('security.withdrawInvitationFor', { username: i.username }),
      body: t('security.withdrawBody'),
      confirm: t('security.withdraw'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('RevokeInvitation', { id: i.id }), t('security.invitationWithdrawn'));
    invitations.refetch();
    users.refetch();
  };

  /** a press anywhere on a person's row opens their page, growing from the row (not on a link or a control in it) */
  const openRow = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button, input, [role="switch"]')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    if (!tr || window.getSelection()?.toString()) return;
    const href = `/settings/users/${tr.dataset.rowId}`;
    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank', 'noopener');
    go(href, { from: tr });
  };

  const empty =
    shown.length + shownInvited.length
      ? undefined
      : users.loading && !users.value
        ? t('settings.readingUsers')
        : n
          ? t('settings.nobodySNameOrEmail', { q: needle })
          : filter === 'waiting'
            ? t('settings.nobodyIsWaitingToBe')
            : filter === 'invited'
              ? t('security.nobodyIsInvited')
              : t('settings.noOneHere');

  return (
    <SettingsPage
      title={t('settings.users')}
      chips={waiting.length ? <Chip tone="warn">{t('settings.waitingcountWaiting', { waitingCount: waiting.length })}</Chip> : undefined}
      description={t('settings.peopleAndServiceUsersHow')}
      actions={
        <>
          <Button variant="outline" onClick={() => setMaking('person')}>
            <UserPlusIcon aria-hidden="true" />
            {t('settings.newUser')}
          </Button>
          <Button onClick={() => setInviting(true)}>
            <MailIcon aria-hidden="true" />
            {t('security.invite')}
          </Button>
        </>
      }
      side={
        <>
          {users.value ? <SignInWays users={people} /> : null}
          {users.value && people.length <= 2 ? (
            <NextSteps enrolled={!!(me?.totp_enabled || me?.passkeys?.length)} onNew={setMaking} />
          ) : null}
          <LatestChanges title={t('settings.latestChangesToPeopleAnd')} match={{ has: PEOPLE_OPS }} />
        </>
      }
    >
      {pending.length ? (
        <Section title={t('settings.usWaitingTitle')} description={t('settings.usWaitingFacts', { n: pending.length })} flush>
          <RowList label={t('settings.usWaitingTitle')}>
            {pending.map((u) => (
              <Row
                key={u.id}
                lead={<UserAvatar user={u} size="lg" />}
                title={
                  <A
                    href={`/settings/users/${u.id}`}
                    data-morph-key={u.id}
                    className="font-medium hover:underline focus-visible:focus-ring"
                  >
                    {u.display_name ? `${u.display_name} (${u.username})` : u.username}
                  </A>
                }
                line={dots([
                  u.email,
                  t('settings.usWaitingThrough', {
                    provider: providerName(u.pending_approval?.provider ?? ''),
                    ago: ago(u.pending_approval?.at),
                  }),
                ])}
                end={
                  <>
                    <Button variant="ghost" size="sm" onClick={() => void deny(u)}>
                      {t('settings.usDeny')}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void approve(u)}>
                      <CheckIcon aria-hidden="true" />
                      {t('settings.usApprove')}
                    </Button>
                  </>
                }
              />
            ))}
          </RowList>
        </Section>
      ) : null}

      <Section flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <span role="group" aria-label={t('settings.show')} className="flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <Toggle
                key={f}
                size="sm"
                variant="outline"
                pressed={filter === f}
                onPressedChange={() => setQuery({ show: filter === f ? null : f })}
                data-filter={f}
              >
                {filterWord(f)}
                {users.value ? <span className="text-muted-foreground tabular-nums">{count[f]}</span> : null}
              </Toggle>
            ))}
          </span>
          <SearchInput
            size="sm"
            shortcut={null}
            value={needle}
            onValueChange={(v) => setNeedle(String(v))}
            onClear={() => setNeedle('')}
            placeholder={t('settings.findAUser')}
            aria-label={t('settings.findAUser')}
            className="min-w-48 flex-1 sm:max-w-80"
          />
          {n ? <span className="text-meta text-muted-foreground tabular-nums">{t('count.user', { n: shown.length })}</span> : null}
        </div>
        {users.fault ? (
          <div className="p-3">
            <FaultNotice of={users} />
          </div>
        ) : null}
        {invitations.fault ? (
          <div className="p-3">
            <FaultNotice of={invitations} />
          </div>
        ) : null}
        {empty ? (
          <p className="px-4 py-4 text-ui text-muted-foreground">{empty}</p>
        ) : (
          <div onClick={openRow}>
            <Table caption={t('settings.users')} containerClassName="rounded-none border-0 bg-transparent">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('settings.user')}</TableHead>
                  <TableHead>{t('settings.colRole')}</TableHead>
                  <TableHead className="max-md:hidden">{t('settings.colSignsInWith')}</TableHead>
                  <TableHead className="max-md:hidden">{t('settings.colTwoStep')}</TableHead>
                  <TableHead className="max-lg:hidden">{t('settings.colLastSeen')}</TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">{t('ui.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownInvited.map((i) => (
                  <TableRow key={`inv-${i.id}`} data-invitation={i.id}>
                    <TableCell className="h-12">
                      <span className="flex min-w-0 items-center gap-3">
                        <RowTile icon={MailIcon} />
                        <span className="grid min-w-0">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">{i.username}</span>
                            <Chip tone="quiet">{t('security.invited')}</Chip>
                          </span>
                          <span className="truncate text-meta text-muted-foreground">
                            {i.email || t('security.invitedBy', { by: i.created_by_name ?? '', ago: ago(i.created_at) })}
                          </span>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {i.admin ? t('settings.admin') : t('settings.member')}
                    </TableCell>
                    <TableCell className="text-muted-foreground max-md:hidden">
                      {t('security.linkEnds', { in: ago(i.expires_at) })}
                    </TableCell>
                    <TableCell className="max-md:hidden" />
                    <TableCell className="max-lg:hidden" />
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('security.withdrawInvitationFor', { username: i.username })}
                        title={t('security.withdrawInvitationFor', { username: i.username })}
                        onClick={() => void withdraw(i)}
                      >
                        <TrashIcon aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {shown.map((u) => (
                  <UserRow key={u.id} u={u} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {users.value ? (
          <p className="border-t border-border px-4 py-2.5 text-meta text-muted-foreground">
            {t('settings.nOfMUsers', { n: shown.length, m: all.length })}
          </p>
        ) : null}
      </Section>

      <NewUserDialog
        kind={making}
        onClose={() => setMaking(false)}
        onMade={(u) => {
          setMaking(false);
          users.refetch();
          refreshFacts(true);
          go(`/settings/users/${u.id}`);
        }}
      />
      <InviteDialog
        open={inviting}
        groups={(groups.value ?? []).filter((g) => !g.everyone)}
        mayMakeAdmin={!!me?.super_admin}
        onClose={() => setInviting(false)}
        onMade={() => invitations.refetch()}
      />
      <Asking />
    </SettingsPage>
  );
}

/** one person's row: a press opens their page (the row grows into its header) */
function UserRow({ u }: { u: Person }) {
  /** what a row says beside the name when the account is not simply in use: one chip, the most pressing */
  const chip =
    u.service_user && !u.enabled
      ? { tone: 'quiet' as const, word: t('settings.off') }
      : u.deactivated_at
        ? { tone: 'quiet' as const, word: t('security.deactivated') }
        : !u.enabled
          ? { tone: 'warn' as const, word: u.pending_approval ? t('settings.usWaitsForApproval') : t('settings.waiting') }
          : u.locked_until
            ? { tone: 'warn' as const, word: t('security.lockedOut'), title: t('security.lockedUntil', { at: dateTime(u.locked_until) }) }
            : u.two_step_due
              ? {
                  tone: u.two_step_due <= Date.now() ? ('warn' as const) : ('quiet' as const),
                  word: t('security.twoStepDue'),
                  title: t('security.twoStepDueBy', { at: dateTime(u.two_step_due), counts: u.two_step.counts }),
                }
              : undefined;
  const sub = u.service_user
    ? u.ci_user
      ? t('settings.ciUserLine')
      : u.service_description || t('settings.callsTheApiWithIts')
    : u.display_name ||
      u.email ||
      (u.deactivated_at
        ? t('security.deactivatedAgo', { ago: ago(u.deactivated_at) })
        : !u.enabled
          ? t('settings.signedUpAgo', { ago: ago(u.created_at) })
          : undefined);
  return (
    <TableRow data-row-id={u.id} data-morph-key={u.id} className="cursor-pointer">
      {/* narrower on a phone, so the role beside it stays on one line without the table scrolling */}
      <TableCell className="h-12 max-w-0 w-[40%] min-w-40 sm:min-w-52">
        <span className="flex min-w-0 items-center gap-3">
          <UserAvatar user={u} />
          <span className="grid min-w-0">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <A
                href={`/settings/users/${u.id}`}
                className="truncate font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  go(`/settings/users/${u.id}`, { from: e.currentTarget.closest('tr') });
                }}
              >
                {u.username}
              </A>
              {chip ? (
                <span title={chip.title}>
                  <Chip tone={chip.tone}>{chip.word}</Chip>
                </span>
              ) : null}
            </span>
            {sub ? <span className="truncate text-meta text-muted-foreground">{sub}</span> : null}
          </span>
        </span>
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">{roleWord(u)}</TableCell>
      <TableCell className="text-muted-foreground max-md:hidden">
        {u.service_user ? t('settings.apiKeysOnly') : (u.logins ?? []).map(loginLabel).join(', ') || t('settings.noSignInYet2')}
      </TableCell>
      <TableCell className="text-muted-foreground max-md:hidden">
        {/* on when a sign-in asks them for a second step (Core's one answer, `two_step`); when the security policy asks
            them for more than they have, the chip beside their name says it is due */}
        {u.service_user ? (
          ''
        ) : u.two_step?.has.length ? (
          <span data-user-two-step={u.two_step.has.join('_')} title={t('settings.twoStepWith', { has: u.two_step.has.join('_') })}>
            {t('settings.on')}
          </span>
        ) : (
          <span data-user-two-step="none">{t('settings.off')}</span>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground max-lg:hidden">
        {u.service_user ? '' : u.last_seen ? ago(u.last_seen) : t('settings.never')}
      </TableCell>
      <TableCell />
    </TableRow>
  );
}

/** a small install's next steps: someone else to sign in, a service user for CI, two-step sign-in for yourself */
function NextSteps({ enrolled, onNew }: { enrolled: boolean; onNew: (kind: 'person' | 'service') => void }) {
  const row = (icon: typeof UserPlusIcon, title: string, line: string, onClick?: () => void, href?: string) => {
    const inner = (
      <>
        <RowTile icon={icon} />
        <span className="grid min-w-0 flex-1 gap-0.5 text-left">
          <span className="text-foreground">{title}</span>
          <span className="text-meta text-muted-foreground">{line}</span>
        </span>
      </>
    );
    const cls = 'flex w-full min-w-0 items-center gap-3 px-5 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring';
    return (
      <li>
        {href ? (
          <A href={href} morph={false} className={cls}>
            {inner}
          </A>
        ) : (
          <button type="button" className={cls} onClick={onClick}>
            {inner}
          </button>
        )}
      </li>
    );
  };
  return (
    <Section title={t('settings.next')} flush>
      <ul className="grid divide-y divide-border">
        {row(UserPlusIcon, t('settings.newUser'), t('settings.theySignInWithA'), () => onNew('person'))}
        {row(BracesIcon, t('settings.newServiceUser'), t('settings.forCiOrAScript'), () => onNew('service'))}
        {!enrolled
          ? row(ShieldCheckIcon, t('settings.turnOnTwoStepSign'), t('settings.aCodeOrAPasskey'), undefined, '/profile?section=two-step')
          : null}
      </ul>
    </Section>
  );
}

/** How the people here sign in: a row per way, with how many use it, and how many have two-step sign-in on. */
function SignInWays({ users }: { users: Person[] }) {
  const n = (k: string) => users.filter((u) => (u.logins ?? []).includes(k)).length;
  // each sign-in provider someone has an identity at, by its name
  const through = [...new Set(users.flatMap((u) => (u.identities ?? []).map((i) => i.provider_name)))];
  const ways = [
    { k: 'Local', icon: KeyRoundIcon },
    { k: 'Ldap', icon: SitemapIcon },
    { k: 'Passkey', icon: FingerprintIcon },
    ...through.map((k) => ({ k, icon: ShieldCheckIcon })),
  ].filter((w) => w.k === 'Local' || n(w.k) > 0);
  const twoStep = users.filter((u) => u.two_step?.has.length).length;
  return (
    <Section title={t('settings.howPeopleSignIn')} description={t('count.person', { n: users.length })} flush>
      <RowList label={t('settings.howPeopleSignIn')}>
        {ways.map((w) => (
          <Row
            key={w.k}
            lead={<RowTile icon={w.icon} />}
            title={loginLabel(w.k)}
            line={t('settings.nOfUserscountOtherPeople', { n: n(w.k), usersCount: users.length })}
          />
        ))}
        <Row
          lead={<RowTile icon={ShieldCheckIcon} />}
          title={t('settings.twoStepSignIn')}
          line={t(twoStep < users.length ? 'settings.eachSetsItUpOn' : 'settings.onForTwostepOfUserscount', {
            twoStep,
            usersCount: users.length,
          })}
        />
      </RowList>
    </Section>
  );
}

/** A new person (a password they sign in with) or a new service user (API keys only, never signs in). */
function NewUserDialog({
  kind: opened,
  onClose,
  onMade,
}: {
  kind: false | 'person' | 'service';
  onClose: () => void;
  onMade: (u: Person) => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<'person' | 'service'>('person');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  // each opening starts as the kind it was opened for
  useEffect(() => {
    if (opened) setKind(opened);
  }, [opened]);
  const rule = usePasswordRule(password);
  const ready = !!name.trim() && (kind === 'service' || !rule.problem);
  const make = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const u =
      kind === 'person'
        ? await act(() => write('CreateLocalUser', { username: name.trim(), password }), t('settings.madeName', { name: name.trim() }))
        : await act(
            () => write('CreateServiceUser', { username: name.trim(), description }),
            t('settings.madeTheServiceUserName', { name: name.trim() }),
          );
    setBusy(false);
    if (u) {
      setName('');
      setPassword('');
      setDescription('');
      onMade(u);
    }
  };
  return (
    <Dialog open={!!opened} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" data-dialog="new-user">
        <DialogHeader>
          <DialogTitle>{t('settings.newUser')}</DialogTitle>
          <DialogDescription>{kind === 'person' ? t('settings.theySignInWithThis') : t('settings.aServiceUserHasNo')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <SegmentedControl<'person' | 'service'> aria-label={t('settings.kind')} value={kind} onValueChange={setKind} className="w-full">
            <SegmentedControlItem value="person">{t('settings.aPerson')}</SegmentedControlItem>
            <SegmentedControlItem value="service">{t('settings.aService')}</SegmentedControlItem>
          </SegmentedControl>
          <DialogField label={t('settings.username')} id={`${id}-name`}>
            <TextField
              id={`${id}-name`}
              value={name}
              onInput={setName}
              autoComplete="off"
              placeholder={kind === 'person' ? t('settings.ada') : 'ci-deployer'}
              autoFocus
            />
          </DialogField>
          {kind === 'person' ? (
            <DialogField label={t('settings.password')} id={`${id}-pw`} line={rule.hint}>
              <TextField
                id={`${id}-pw`}
                type="password"
                value={password}
                onInput={setPassword}
                autoComplete="new-password"
                onEnter={() => void make()}
              />
            </DialogField>
          ) : (
            <DialogField label={t('settings.whatItIsFor')} id={`${id}-what`}>
              <TextField
                id={`${id}-what`}
                value={description}
                onInput={setDescription}
                placeholder={t('settings.deploysFromCi')}
                onEnter={() => void make()}
              />
            </DialogField>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!ready} working={busy} onClick={() => void make()}>
            {t('settings.makeKind', { kind })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Option = { value: string; label: string };
const HOURS = ['24', '72', '168'] as const;
const hoursWord = (h: (typeof HOURS)[number]) =>
  h === '24' ? t('security.oneDay') : h === '72' ? t('security.threeDays') : t('security.sevenDays');

/**
 * Invite someone: the account's name, their email for the record, the groups they join, how long the link works, and
 * (a super admin) whether they come as an admin. Core answers with the link once: the dialog then shows only that, to
 * copy and send. Nothing is mailed.
 */
function InviteDialog(p: { open: boolean; groups: Group[]; mayMakeAdmin: boolean; onClose: () => void; onMade: () => void }) {
  const id = useId();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [admin, setAdmin] = useState(false);
  const [hours, setHours] = useState<(typeof HOURS)[number]>('72');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: string; invitation: Invitation } | null>(null);
  useEffect(() => {
    if (!p.open) return;
    setName('');
    setEmail('');
    setChosen([]);
    setAdmin(false);
    setHours('72');
    setMade(null);
  }, [p.open]);
  const options = useMemo<Option[]>(() => p.groups.map((g) => ({ value: g.id, label: g.name })), [p.groups]);
  const picked = useMemo(() => options.filter((o) => chosen.includes(o.value)), [options, chosen]);
  const hourOptions = HOURS.map((h) => ({ value: h, label: hoursWord(h) }));
  const ready = /^[\w.@+-]{1,64}$/.test(name.trim());
  const make = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const r = await act(() =>
      write('CreateInvitation', {
        username: name.trim(),
        email: email.trim() || undefined,
        groups: chosen,
        admin: admin || undefined,
        expires_hours: Number(hours),
      }),
    );
    setBusy(false);
    if (r) {
      setMade(r);
      p.onMade();
    }
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="sm:max-w-md" data-dialog="invite">
        <DialogHeader>
          <DialogTitle>
            {made ? t('security.invitationFor', { username: made.invitation.username }) : t('security.inviteSomeone')}
          </DialogTitle>
          <DialogDescription>{made ? t('security.sendThemThisLink') : t('security.inviteLine')}</DialogDescription>
        </DialogHeader>
        {made ? (
          <div className="grid gap-3">
            <CopyValue value={made.link} label={t('security.invitationLink')} />
            <p className="text-meta text-muted-foreground">{t('security.linkOnceNote', { at: dateTime(made.invitation.expires_at) })}</p>
          </div>
        ) : (
          <div className="grid gap-4">
            <DialogField label={t('settings.username')} id={`${id}-name`} line={t('security.inviteUsernameLine')}>
              <TextField id={`${id}-name`} value={name} onInput={setName} autoComplete="off" placeholder={t('settings.ada')} autoFocus />
            </DialogField>
            <DialogField label={t('security.emailOptional')} id={`${id}-email`}>
              <TextField id={`${id}-email`} value={email} onInput={setEmail} autoComplete="off" placeholder="ada@example.com" />
            </DialogField>
            {options.length ? (
              <DialogField label={t('settings.groups')}>
                <MultiSelect<Option>
                  items={options}
                  value={picked}
                  onValueChange={(v) => setChosen(v.map((o) => o.value))}
                  itemToStringLabel={(o: Option) => o.label}
                  isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
                >
                  <SelectionInput label={t('settings.groups')} placeholder={t('security.noGroups')} />
                  <MultiSelectContent>
                    <MultiSelectList>
                      {(o: Option) => (
                        <MultiSelectItem key={o.value} value={o}>
                          {o.label}
                        </MultiSelectItem>
                      )}
                    </MultiSelectList>
                  </MultiSelectContent>
                </MultiSelect>
              </DialogField>
            ) : null}
            <DialogField label={t('security.linkWorksFor')} id={`${id}-hours`}>
              <Select<(typeof HOURS)[number]> items={hourOptions} value={hours} onValueChange={(v) => v && setHours(v)}>
                <SelectTrigger id={`${id}-hours`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {hourOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DialogField>
            {p.mayMakeAdmin ? (
              <label className="flex items-center justify-between gap-3 text-ui text-foreground">
                <span>{t('security.inviteAsAdmin')}</span>
                <Switch aria-label={t('security.inviteAsAdmin')} checked={admin} onCheckedChange={setAdmin} />
              </label>
            ) : null}
          </div>
        )}
        <DialogFooter>
          {made ? (
            <Button data-dialog-main="" onClick={p.onClose}>
              {t('security.done')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={p.onClose}>
                {t('settings.cancel')}
              </Button>
              <Button data-dialog-main="" disabled={!ready} working={busy} onClick={() => void make()}>
                {t('security.makeTheLink')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

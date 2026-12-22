/**
 * Settings › Groups and roles (admins): the same access for several people at once. The groups first, as a table in a
 * card (each row its members and what it grants; a press opens the group's page, the row growing into its header),
 * then the roles: named bundles of grants and capabilities bound to a person or a group, never copied (a change to a
 * role changes what its holders may do, at once). A role has no page: it opens under its row (what it is for, what it
 * grants, who holds it; Edit and Delete, which asks first), edited in a side sheet with the permission grid and the
 * capabilities. Beside them: the people in no group, and the latest changes.
 */
import { useEffect, useId, useState, type MouseEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/etro/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { BuildingIcon, GroupIcon, IdCardIcon, PencilIcon, PlusIcon, ShieldIcon, TrashIcon, UsersIcon } from '@/etro/ui/icons';
import { CAPABILITIES, type Capability } from '@vigil/shared';
import { read, write } from '../../lib/api';
import { stableText } from '../../lib/draft-state';
import { useRead } from '../../lib/reads';
import { A, go } from '../../lib/router';
import { Section } from '../../components/page';
import { TextField } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { refreshFacts } from '../../shell/settings-pages';
import { act, AdminOnly, ItemTable, LatestChanges, NameCell, SettingsPage, Tile, useChoice, useOnFinished } from './kit';
import { grantCount, grantLine, levelWord, TypeMatrix, type TypeGrants } from './grants';
import { rememberGroups, rememberUsers, UserAvatar, type Group } from './people';
import { capabilityWords, roleLine, type Role } from './roles';
import { DialogField, RowList, SwitchRow } from './rows';
import { t } from '../../i18n';

export function GroupsPage() {
  return (
    <AdminOnly title={t('settings.groupsAndRoles')}>
      <Groups />
    </AdminOnly>
  );
}

function Groups() {
  const groups = useRead(() => read('ListUserGroups', {}), []);
  const users = useRead(() => read('ListUsers', {}), []);
  const roles = useRead(() => read('ListRoles'), []);
  useOnFinished(['UpdateRole'], roles.refetch);
  const [making, setMaking] = useState(false);
  const [editing, setEditing] = useState<Role | true | null>(null);
  const { ask, Asking } = useAsk();
  // a role opens under its row (in the address as `item`)
  const choice = useChoice();
  useEffect(() => {
    rememberGroups(groups.value);
  }, [groups.value]);
  useEffect(() => {
    rememberUsers(users.value);
  }, [users.value]);
  const gs = groups.value ?? [];
  const rs = roles.value ?? [];
  const nameOf = (id: string) => (users.value ?? []).find((u) => u.id === id)?.username ?? '…';
  const people = (users.value ?? []).filter((u) => !u.service_user);
  const grouped = new Set(gs.filter((g) => !g.everyone).flatMap((g) => g.users));
  const loose = people.filter((u) => !grouped.has(u.id) && !u.admin && !u.super_admin);

  const members = (g: Group) =>
    g.everyone
      ? t('settings.everyoneWhoSignsInNow2')
      : g.users.length
        ? g.users.slice(0, 4).map(nameOf).join(', ') + (g.users.length > 4 ? ' ' + t('settings.andNMore', { n: g.users.length - 4 }) : '')
        : t('settings.noMembersYet');
  /** what a group gives its members: its own grants, and the roles bound to it (a role's grants are the group's too) */
  const grantsOf = (g: Group) => {
    const held = rs
      .filter((r) => (r.bindings ?? []).some((b) => b.subject.type === 'UserGroup' && b.subject.id === g.id))
      .map((r) => r.name);
    const n = grantCount(g.all as TypeGrants);
    const own = n ? t('settings.grantsOnT', { t: t('count.type', { n }) }) : '';
    const viaRoles = held.length ? t('security.rolesOfGroup', { n: held.length, names: held.join(', ') }) : '';
    return [own, viaRoles].filter(Boolean).join(' · ') || t('settings.grantsNothingYet');
  };
  const dropRole = async (r: Role) => {
    const yes = await ask({
      title: t('settings.deleteTheRoleName', { name: r.name }),
      body: t('security.deleteRoleBody', { n: (r.bindings ?? []).length }),
      confirm: t('settings.deleteRole'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DeleteRole', { id: r.id }), t('settings.deletedName', { name: r.name }));
    choice.choose(null);
    roles.refetch();
  };
  /** a press anywhere on a group's row opens its page, growing from the row */
  const openRow = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button, input')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    if (!tr || window.getSelection()?.toString()) return;
    const href = `/settings/groups/${tr.dataset.rowId}`;
    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank', 'noopener');
    go(href, { from: tr });
  };

  return (
    <SettingsPage
      title={t('settings.groupsAndRoles')}
      description={t('settings.theSameAccessForSeveral2')}
      actions={
        <Button variant="outline" onClick={() => setMaking(true)}>
          <UsersIcon aria-hidden="true" />
          {t('settings.newGroup')}
        </Button>
      }
      side={
        <>
          {loose.length ? (
            <Section
              title={t('settings.peopleInNoGroup')}
              description={t('settings.tOnlyWhatIsGranted', { t: t('count.person', { n: loose.length }) })}
              flush
            >
              <ul className="grid divide-y divide-border">
                {loose.slice(0, 10).map((u) => (
                  <li key={u.id}>
                    <A
                      href={`/settings/users/${u.id}`}
                      data-morph-key={u.id}
                      className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                    >
                      <UserAvatar user={u} />
                      <span className="grid min-w-0 flex-1">
                        <span className="truncate text-foreground">{u.username}</span>
                        <span className="truncate text-meta text-muted-foreground">
                          {u.enabled ? t('settings.member') : t('settings.waitingToBeEnabled')}
                        </span>
                      </span>
                    </A>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <LatestChanges title={t('settings.latestChangesToGroupsAnd')} match={{ has: ['Group', 'Role', 'Permission'] }} />
        </>
      }
    >
      <Section
        title={t('settings.groups')}
        description={groups.value ? (gs.length ? t('count.group', { n: gs.length }) : t('settings.noneYetAGroupGives')) : undefined}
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
          <div onClick={openRow}>
            <Table caption={t('settings.groups')} containerClassName="rounded-none border-0 bg-transparent">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('settings.colGroup')}</TableHead>
                  <TableHead>{t('settings.members')}</TableHead>
                  <TableHead className="max-md:hidden">{t('settings.grants')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {gs.map((g) => (
                  <TableRow key={g.id} data-row-id={g.id} data-morph-key={g.id} className="cursor-pointer">
                    <TableCell className="h-12 w-[35%] max-w-0 min-w-48">
                      <span className="flex min-w-0 items-center gap-3">
                        <Tile icon={g.everyone ? BuildingIcon : GroupIcon} tone={g.everyone ? 'mark' : undefined} />
                        <A
                          href={`/settings/groups/${g.id}`}
                          className="truncate font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
                          onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                            e.preventDefault();
                            go(`/settings/groups/${g.id}`, { from: e.currentTarget.closest('tr') });
                          }}
                        >
                          {g.name}
                        </A>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-normal text-muted-foreground">{members(g)}</TableCell>
                    <TableCell className="whitespace-normal text-muted-foreground max-md:hidden">{grantsOf(g)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </Section>

      <ItemTable<Role>
        label={t('settings.roles')}
        title={t('settings.roles')}
        facts={roles.value ? (rs.length ? t('count.role', { n: rs.length }) : t('settings.noneYetARoleKeeps')) : undefined}
        actions={
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <PlusIcon aria-hidden="true" />
            {t('settings.newRole')}
          </Button>
        }
        columns={[{ label: t('settings.colRole') }, { label: t('settings.whatItIsFor') }, { label: t('security.heldBy'), wide: true }]}
        rows={rs}
        keyOf={(r) => r.id}
        choice={choice}
        of={roles}
        empty={roles.loading && !roles.value ? t('settings.readingRoles') : undefined}
        cells={(r, open) => [
          <NameCell key="n" lead={<Tile icon={IdCardIcon} tone="mark" />} name={r.name} open={open} onOpen={() => choice.toggle(r.id)} />,
          roleLine(r),
          (r.bindings ?? []).length ? t('security.nHolders', { n: r.bindings!.length }) : t('security.nobodyYet'),
        ]}
        opened={(r) => ({
          label: t('settings.theRoleName', { name: r.name }),
          facts: [
            [t('settings.whatItIsFor'), roleLine(r)],
            [t('settings.onEveryResourceOfA'), grantLine(r.all) ?? t('settings.nothing')],
            [
              t('settings.onSingleResources'),
              r.targets.length
                ? r.targets.map((x) => `${x.resource_name ?? x.resource_id}: ${levelWord(x.level as never)}`).join(', ')
                : t('settings.none'),
            ],
            [
              t('security.capabilities'),
              (r.capabilities ?? []).length ? (r.capabilities ?? []).map(capabilityWords).join(', ') : t('settings.none'),
            ],
            [
              t('security.heldBy'),
              (r.bindings ?? []).length ? (r.bindings ?? []).map((b) => b.subject_name ?? '…').join(', ') : t('security.nobodyYetLine'),
            ],
          ],
          actions: (
            <>
              <Button variant="outline" size="sm" onClick={() => setEditing(r)}>
                <PencilIcon aria-hidden="true" />
                {t('settings.editRole')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void dropRole(r)}>
                <TrashIcon aria-hidden="true" />
                {t('settings.delete')}
              </Button>
            </>
          ),
        })}
      />

      <NewGroupDialog
        open={making}
        onClose={() => setMaking(false)}
        onMade={(g) => {
          setMaking(false);
          groups.refetch();
          refreshFacts(true);
          go(`/settings/groups/${g.id}`);
        }}
      />
      <RoleEditor
        role={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          roles.refetch();
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

function NewGroupDialog({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (g: Group) => void }) {
  const id = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName('');
  }, [open]);
  const make = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const g = await act(() => write('CreateUserGroup', { name: name.trim() }), t('settings.madeName', { name: name.trim() }));
    setBusy(false);
    if (g) onMade(g);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" data-dialog="new-group">
        <DialogHeader>
          <DialogTitle>{t('settings.newGroup')}</DialogTitle>
          <DialogDescription>{t('settings.addPeopleAndGrantsOn')}</DialogDescription>
        </DialogHeader>
        <DialogField label={t('settings.name')} id={`${id}-name`}>
          <TextField
            id={`${id}-name`}
            value={name}
            onInput={setName}
            placeholder={t('settings.operators')}
            onEnter={() => void make()}
            autoFocus
          />
        </DialogField>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!name.trim()} working={busy} onClick={() => void make()}>
            {t('settings.makeGroup')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A role made or changed in a side sheet: its name, what it is for, the grid of its grants and its capabilities. */
function RoleEditor({ role, onClose, onSaved }: { role: Role | true | null; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const was = role && role !== true ? role : null;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [all, setAll] = useState<TypeGrants>({});
  const [caps, setCaps] = useState<Capability[]>([]);
  const [busy, setBusy] = useState(false);
  // a new role (or another one) fills the fields afresh
  useEffect(() => {
    if (!role) return;
    setName(was?.name ?? '');
    setDescription(was?.description ?? '');
    setAll(structuredClone(was?.all ?? {}));
    setCaps([...(was?.capabilities ?? [])]);
  }, [role]);
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const body = { name: name.trim(), description, all, capabilities: caps };
    // of a role that is there, only what was changed here: the rest may be somebody else's change by now
    const same = (k: keyof typeof body) => !!was && stableText(was[k]) === stableText(body[k]);
    const r = was
      ? await act(
          () =>
            write('UpdateRole', {
              id: was.id,
              ...(same('name') ? {} : { name: body.name }),
              ...(same('description') ? {} : { description }),
              ...(same('all') ? {} : { all }),
              ...(same('capabilities') ? {} : { capabilities: caps }),
            }),
          t('settings.savedName', { name: body.name }),
        )
      : await act(() => write('CreateRole', { ...body, targets: [] }), t('settings.madeName', { name: body.name }));
    setBusy(false);
    if (r !== undefined) onSaved();
  };
  return (
    <Sheet open={!!role} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-[min(68rem,calc(100vw-1.5rem))]" data-sheet="role">
        <SheetHeader>
          <SheetTitle className="font-sans text-heading">
            {was ? t('settings.editName', { name: was.name }) : t('settings.newRole')}
          </SheetTitle>
          <SheetDescription>{t('settings.whatAnyoneGivenThisRole')}</SheetDescription>
        </SheetHeader>
        <SheetBody className="grid min-h-0 content-start gap-5">
          {role ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <DialogField label={t('settings.name')} id={`${id}-name`}>
                  <TextField id={`${id}-name`} value={name} onInput={setName} placeholder={t('settings.viewer')} autoFocus />
                </DialogField>
                <DialogField label={t('settings.whatItIsFor')} id={`${id}-what`}>
                  <TextField
                    id={`${id}-what`}
                    value={description}
                    onInput={setDescription}
                    placeholder={t('settings.readsEverythingRunsNothing')}
                  />
                </DialogField>
              </div>
              <Section title={t('settings.theRoleSGrants')} flush>
                <TypeMatrix key={was?.id ?? 'new'} label={t('settings.theRoleSGrants')} all={was?.all ?? {}} onDraft={setAll} compact />
              </Section>
              <Section title={t('security.capabilities')} description={t('security.capabilitiesLine')} flush>
                <RowList label={t('security.capabilities')}>
                  {CAPABILITIES.map((c) => (
                    <SwitchRow
                      key={c}
                      icon={c === 'audit.read' ? ShieldIcon : IdCardIcon}
                      title={capabilityWords(c)}
                      line={t('security.capabilityLine', { capability: c })}
                      checked={caps.includes(c)}
                      onChange={(v) => setCaps((x) => (v ? [...new Set([...x, c])] : x.filter((y) => y !== c)))}
                      label={capabilityWords(c)}
                    />
                  ))}
                </RowList>
              </Section>
            </>
          ) : null}
        </SheetBody>
        <SheetFooter className="items-center">
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!name.trim()} working={busy} onClick={() => void save()}>
            {was ? t('settings.saveRole') : t('settings.makeRole')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

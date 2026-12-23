/**
 * One group (admins), as a resource page: its header drawn at once from what the groups list read (the morph target),
 * with its members and the types it grants as chips, and More (Rename, Delete: asks first). Tabs: Members (whether it
 * holds everyone, a switch that applies at once; who is in it, ticked and saved with the save bar; with everyone, who
 * that is now), Access (what its members may do on every resource of a type: the permission grid), Resources (its
 * grants on single resources) and Roles (a switch per role: bound, never copied).
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { SearchInput } from '@/etro/ui/search-input';
import { BuildingIcon, GroupIcon, PencilIcon, TrashIcon } from '@/etro/ui/icons';
import { Badge } from '@/etro/ui/badge';
import type { ResourceType } from '@vigil/shared';
import { read, write } from '../../lib/api';
import { useValueDraft } from '../../lib/drafts';
import { ago } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A, go, setQuery, useTab } from '../../lib/router';
import { Page, ResourceHeader, Section, TabBody } from '../../components/page';
import { MoreButton } from '../../components/ResourceMenu';
import { SaveBar, TextField } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { refreshFacts } from '../../shell/settings-pages';
import { act, AdminOnly, Tile, useOnFinished } from './kit';
import { grantCount, ResourceGrants, TypeMatrix, type Grant, type TypeGrants } from './grants';
import { rememberGroups, roleWord, useKnownGroup, UserAvatar, type Group, type Person } from './people';
import { GroupRoles } from './roles';
import { DialogField, RowList, SwitchRow, dots } from './rows';
import { t } from '../../i18n';

type Tab = 'members' | 'access' | 'resources' | 'roles';
const TABS: Tab[] = ['members', 'access', 'resources', 'roles'];

export function GroupPage({ id }: { id: string }) {
  return (
    <AdminOnly title={t('settings.group')}>
      <GroupView id={id} />
    </AdminOnly>
  );
}

function GroupView({ id }: { id: string }) {
  const known = useKnownGroup(id);
  const r = useRead(() => read('GetUserGroup', { user_group: id }), [id]);
  const users = useRead(() => read('ListUsers', {}), []);
  useOnFinished(['SetUsersInUserGroup'], r.refetch);
  const g = r.value ?? known;
  const tab = useTab(TABS);
  const [renaming, setRenaming] = useState(false);
  const { ask, Asking } = useAsk();
  useEffect(() => {
    if (r.value) rememberGroups([r.value]);
  }, [r.value]);
  const changed = (next?: Group) => {
    if (next && typeof next === 'object' && 'id' in next) r.mutate(next);
    else r.refetch();
  };
  const drop = async () => {
    if (!r.value) return;
    const yes = await ask({
      title: t('settings.deleteName', { name: r.value.name }),
      body: t('settings.itsMembersLoseWhatThe'),
      confirm: t('settings.deleteGroup'),
      danger: true,
    });
    if (!yes) return;
    const ok = await act(() => write('DeleteUserGroup', { user_group: id }), t('settings.deletedName', { name: r.value.name }));
    if (ok !== undefined) {
      refreshFacts(true);
      go('/settings/groups', { force: true });
    }
  };
  const words: Record<Tab, string> = {
    members: t('settings.members'),
    access: t('settings.access'),
    resources: t('settings.resources'),
    roles: t('settings.roles'),
  };
  return (
    <Page kind="resource">
      <ResourceHeader
        morphKey={id}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <Tile icon={g?.everyone ? BuildingIcon : GroupIcon} />
            <span className="truncate">{g?.name ?? ' '}</span>
          </span>
        }
        titleText={g?.name ?? t('settings.group')}
        chips={
          g ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">{g.everyone ? t('settings.holdsEveryone') : t('count.member', { n: g.users.length })}</Badge>
              <Badge variant="outline">{t('count.typeGranted', { n: grantCount(g.all as TypeGrants) })}</Badge>
            </span>
          ) : undefined
        }
        facts={
          g ? (
            <span className="text-ui text-muted-foreground">
              {g.everyone ? t('settings.everyoneWhoSignsInIs') : t('settings.membersAddedHereByHand')}
            </span>
          ) : undefined
        }
        actions={
          r.value ? (
            <MoreButton
              size="icon"
              items={[
                { label: t('settings.rename'), icon: PencilIcon, onSelect: () => setRenaming(true) },
                { label: '', separator: true },
                { label: t('settings.deleteGroup'), icon: TrashIcon, danger: true, onSelect: () => void drop() },
              ]}
            />
          ) : undefined
        }
        tabs={TABS.map((it) => ({
          id: it,
          label: words[it],
          count: it === 'members' && g && !g.everyone ? g.users.length || undefined : undefined,
        }))}
        tab={tab}
        onTabChange={(it) => setQuery({ tab: it === 'members' ? null : it })}
      />
      {r.fault ? (
        <div className="px-5 pt-5">
          <FaultNotice of={r} />
        </div>
      ) : null}
      {r.value ? (
        <TabBody tab={tab}>
          {tab === 'members' ? (
            <Members group={r.value} users={users.value ?? []} onChanged={changed} />
          ) : tab === 'access' ? (
            <Section
              title={t('settings.everyResourceOfAType')}
              description={t('settings.whatEveryoneInNameMay', { name: r.value.name })}
              flush
            >
              <TypeMatrix
                label={t('settings.whatNameMayDo', { name: r.value.name })}
                all={(r.value.all ?? {}) as TypeGrants}
                onSave={async (list: [ResourceType, Grant][]) => {
                  for (const [it, permission] of list)
                    await write('GrantOnType', { user_target: { type: 'UserGroup', id }, resource_type: it, permission });
                  r.refetch();
                }}
              />
            </Section>
          ) : tab === 'resources' ? (
            <ResourceGrants target={{ type: 'UserGroup', id }} />
          ) : (
            <GroupRoles group={{ id, name: r.value.name }} />
          )}
        </TabBody>
      ) : !r.fault ? (
        <p role="status" className="px-5 pt-5 text-ui text-muted-foreground">
          {t('settings.readingTheGroup')}
        </p>
      ) : null}
      {r.value ? <RenameDialog group={r.value} open={renaming} onClose={() => setRenaming(false)} onDone={changed} /> : null}
      <Asking />
    </Page>
  );
}

function RenameDialog({ group, open, onClose, onDone }: { group: Group; open: boolean; onClose: () => void; onDone: (g: Group) => void }) {
  const id = useId();
  const [name, setName] = useState(group.name);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName(group.name);
  }, [open, group.name]);
  const ready = !!name.trim() && name.trim() !== group.name;
  const rename = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const next = await act(() => write('RenameUserGroup', { user_group: group.id, name: name.trim() }), t('parts.renamed'));
    setBusy(false);
    if (next) {
      onDone(next);
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" data-dialog="rename-group">
        <DialogHeader>
          <DialogTitle>{t('settings.renameTheGroup')}</DialogTitle>
        </DialogHeader>
        <DialogField label={t('settings.name')} id={`${id}-name`}>
          <TextField id={`${id}-name`} value={name} onInput={setName} onEnter={() => void rename()} autoFocus />
        </DialogField>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!ready} working={busy} onClick={() => void rename()}>
            {t('settings.rename')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const sorted = (xs: string[]) => [...xs].sort();

/**
 * Who is in the group: whether it holds everyone (applies at once), then each person ticked or not, saved together
 * with the save bar (the draft is kept across reads; a group changed elsewhere meanwhile is a conflict, never ticked
 * over). With everyone, who that is now.
 */
function Members({ group, users, onChanged }: { group: Group; users: Person[]; onChanged: (g?: Group) => void }) {
  const [needle, setNeedle] = useState('');
  const members = useValueDraft<string[]>(
    JSON.stringify(sorted(group.users)),
    (s) => JSON.parse(s || '[]') as string[],
    (xs) => JSON.stringify(sorted(xs)),
  );
  const chosen = members.value;
  const saved = group.users;
  const added = chosen.filter((x) => !saved.includes(x)).length;
  const removed = saved.filter((x) => !chosen.includes(x)).length;
  const setEveryone = async (everyone: boolean) => {
    const next = await act(
      () => write('SetGroupForEveryone', { user_group: group.id, everyone }),
      everyone ? t('settings.nameHoldsEveryone', { name: group.name }) : t('settings.nameHoldsItsMembersOnly', { name: group.name }),
    );
    if (next) onChanged(next);
  };
  const hint = (u: Person) =>
    u.super_admin
      ? t('settings.superAdmin')
      : u.admin
        ? t('settings.admin')
        : u.service_user
          ? t('settings.service')
          : !u.enabled
            ? u.deactivated_at
              ? t('security.deactivated')
              : t('settings.waiting')
            : undefined;
  const n = needle.trim().toLowerCase();
  // the ones in the group first, then everyone else, each by name
  const rows = useMemo(
    () =>
      users
        .filter((u) => !n || u.username.toLowerCase().includes(n))
        .sort((a, b) => Number(saved.includes(b.id)) - Number(saved.includes(a.id)) || a.username.localeCompare(b.username)),
    [users, n, saved],
  );
  const people = users.filter((u) => !u.service_user);
  return (
    <div className="grid min-w-0 gap-5">
      <Section title={t('settings.whoIsInIt')} flush>
        <RowList label={t('settings.whoIsInIt')}>
          <SwitchRow
            icon={BuildingIcon}
            title={t('settings.everyone')}
            line={t('settings.everyoneWhoSignsInNow')}
            checked={!!group.everyone}
            onChange={(v) => void setEveryone(v)}
            label={t('settings.everyoneIsInThisGroup')}
          />
        </RowList>
      </Section>
      {group.everyone ? (
        <Section title={t('settings.everyoneItHoldsNow')} description={t('count.person', { n: people.length })} flush>
          <ul className="grid divide-y divide-border">
            {people.map((u) => (
              <li key={u.id}>
                <A
                  href={`/settings/users/${u.id}`}
                  data-morph-key={u.id}
                  className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                >
                  <UserAvatar user={u} />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-foreground">{u.username}</span>
                    <span className="truncate text-meta text-muted-foreground">
                      {dots([
                        u.super_admin || u.admin ? roleWord(u) : u.enabled ? t('settings.signsIn') : t('settings.waitingToBeEnabled'),
                        u.last_seen ? t('settings.seenAgo', { ago: ago(u.last_seen) }) : undefined,
                      ])}
                    </span>
                  </span>
                </A>
              </li>
            ))}
          </ul>
        </Section>
      ) : (
        <>
          <Section
            title={t('settings.members')}
            description={t('settings.chosencountOfUserscountOtherUsers', { chosenCount: chosen.length, usersCount: users.length })}
            flush
          >
            <div className="border-b border-border px-5 py-3">
              <SearchInput
                size="sm"
                shortcut={null}
                value={needle}
                onValueChange={(v) => setNeedle(String(v))}
                onClear={() => setNeedle('')}
                placeholder={t('settings.findSomeone')}
                aria-label={t('settings.findSomeone')}
                className="sm:max-w-80"
              />
            </div>
            <ul
              aria-label={t('settings.membersOfName', { name: group.name })}
              className="grid max-h-[32rem] divide-y divide-border overflow-y-auto"
            >
              {rows.map((u) => {
                const on = chosen.includes(u.id);
                const was = saved.includes(u.id);
                return (
                  <li key={u.id} data-member={u.username} className={on !== was ? 'bg-mark/8' : undefined}>
                    <label className="flex min-w-0 cursor-pointer items-center gap-3 px-5 py-2 text-ui">
                      <Checkbox
                        checked={on}
                        onCheckedChange={(v) => members.set(v ? [...new Set([...chosen, u.id])] : chosen.filter((x) => x !== u.id))}
                      />
                      <UserAvatar user={u} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-foreground">{u.username}</span>
                      {hint(u) ? <span className="text-meta text-muted-foreground">{hint(u)}</span> : null}
                    </label>
                  </li>
                );
              })}
              {!rows.length ? <li className="px-5 py-3 text-ui text-muted-foreground">{t('settings.noOneHere')}</li> : null}
            </ul>
          </Section>
          <SaveBar
            dirty={members.dirty}
            count={added + removed}
            onReset={members.reset}
            conflict={members.conflictBar}
            onSave={async () => {
              const next = (await write('SetUsersInUserGroup', { user_group: group.id, users: chosen, was_users: saved })) as Group;
              onChanged(next);
            }}
          />
        </>
      )}
    </div>
  );
}

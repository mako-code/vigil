/**
 * A person as Vigil shows one, wherever people are listed (Settings › Users and Groups, a user's page, Your account):
 *
 *   <UserAvatar user size? />   their initial on a tone of their own (quiet while they wait to be let in); a service
 *                               user, the API mark
 *   <RoleChip user />           what they are, as a status label: Super admin, Admin, Service user, Member, Waiting
 *                               (amber: to be let in for the first time), Deactivated
 *   roleWord(user)              the same in a plain word, for a table's cell
 *   loginLabel(kind)            a way in by its name: Password, Directory, Passkey, or a sign-in provider's own name
 *   rememberUsers(list) / useKnownUser(id), rememberGroups / useKnownGroup   what a list last read: a page's header is
 *                               drawn at once from it (the morph target), never replaced when the full record lands
 */
import { Avatar, AvatarFallback, toneFor } from '@/etro/ui/avatar';
import { Badge } from '@/etro/ui/badge';
import { BanIcon, BracesIcon, ClockIcon, ShieldCheckIcon, ShieldIcon, UserIcon } from '@/etro/ui/icons';
import type { Reads } from '@vigil/shared/api-calls';
import { signal, useValue } from '../../lib/signal';
import { t } from '../../i18n';

/** a person or a service user, as ListUsers and FindUser answer (with the sign-in providers they have an identity at) */
export type Person = Reads['ListUsers']['result'][number];
/** a group, as ListUserGroups and GetUserGroup answer */
export type Group = Reads['ListUserGroups']['result'][number];

/** A person as an avatar: their initial on a tone of their own (quiet while they wait to be let in); a service user, the API mark. */
export function UserAvatar({
  user,
  size = 'default',
}: {
  user: { username: string; service_user?: boolean; enabled?: boolean };
  size?: 'sm' | 'default' | 'lg' | 'xl';
}) {
  return (
    <Avatar size={size}>
      {user.service_user ? (
        <AvatarFallback>
          <BracesIcon aria-hidden="true" className="size-[55%]" />
        </AvatarFallback>
      ) : (
        <AvatarFallback tone={user.enabled === false ? 'neutral' : toneFor(user.username)}>
          {user.username.trim().charAt(0).toUpperCase()}
        </AvatarFallback>
      )}
    </Avatar>
  );
}

type RoleOf = { super_admin?: boolean; admin?: boolean; service_user?: boolean; enabled?: boolean; deactivated_at?: number };

/** What someone is, in a word: Super admin, Admin, Service user, Member, or Waiting (to be let in for the first time). */
export const roleWord = (u: RoleOf) =>
  u.super_admin
    ? t('settings.superAdmin')
    : u.admin
      ? t('settings.admin')
      : u.service_user
        ? t('settings.serviceUser2')
        : u.enabled || u.deactivated_at
          ? t('settings.member')
          : t('settings.waiting');

/** What someone is, as a status label: admins in ink, a service user and a member quiet, someone waiting amber, a deactivated one quiet. */
export function RoleChip({ user: u }: { user: RoleOf }) {
  const [Glyph, word, warn] = u.super_admin
    ? [ShieldCheckIcon, t('settings.superAdmin')]
    : u.admin
      ? [ShieldIcon, t('settings.admin')]
      : u.service_user
        ? [BracesIcon, t('settings.service')]
        : !u.enabled && u.deactivated_at
          ? [BanIcon, t('security.deactivated')]
          : !u.enabled
            ? [ClockIcon, t('settings.waiting'), true]
            : [UserIcon, t('settings.member')];
  return (
    <Badge variant={warn ? 'warning' : u.admin || u.super_admin ? 'secondary' : 'outline'} data-role-chip="">
      <Glyph aria-hidden="true" />
      {word}
    </Badge>
  );
}

/** A way in by its name: Vigil's own (a password, the directory, a passkey), or a sign-in provider's name as it is. */
export const loginLabel = (k: string) =>
  k === 'Local'
    ? t('settings.password')
    : k === 'Ldap'
      ? t('settings.directory')
      : k === 'Passkey'
        ? t('settings.passkey')
        : k === 'Service'
          ? t('settings.apiKeysOnly')
          : k;

// what the lists last read: a page's header draws from it at once (the morph target is never replaced)
const usersSeen = signal<Record<string, Person>>({});
const groupsSeen = signal<Record<string, Group>>({});
/** keep what a list read, for the pages its rows open */
export const rememberUsers = (list: Person[] | undefined) =>
  list && usersSeen.set((m) => ({ ...m, ...Object.fromEntries(list.map((u) => [u.id, u])) }));
export const rememberGroups = (list: Group[] | undefined) =>
  list && groupsSeen.set((m) => ({ ...m, ...Object.fromEntries(list.map((g) => [g.id, g])) }));
/** the user a list last read with this id */
export const useKnownUser = (id: string): Person | undefined => useValue(usersSeen)[id];
/** the group a list last read with this id */
export const useKnownGroup = (id: string): Group | undefined => useValue(groupsSeen)[id];

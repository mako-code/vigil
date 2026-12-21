/**
 * Directory sign-in's calls (ldap.ts holds the work), admins only:
 *
 *   GetLdapSettings                       the settings, never the bind password (has_bind_password says whether one is set)
 *   UpdateLdapSettings {…}                change any of them; bind_password only when sent (sealed; never returned)
 *   RevealLdapBindPassword                the bind password, when this session may see secrets (the secrets password)
 *   TestLdapSettings {username?, settings?}  bind as the service account, find a user (never with their password),
 *                                         and say what Vigil would see; `settings` tests a draft before it is saved
 */
import type { ResourceTarget } from '@vigil/shared';
import { read, write } from '../api.ts';
import { requireAdmin } from '../permissions.ts';
import { secretsPasswordSet, seesSecrets } from '../secrets-lock.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { sealValue } from '../at-rest.ts';
import {
  bindPassword,
  cleanSettings,
  LDAP_PURPOSE,
  presentSettings,
  saveSettings,
  storedSettings,
  testDirectory,
  type LdapSettings,
} from '../ldap.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

export function registerLdap() {
  read(
    'GetLdapSettings',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return presentSettings();
    },
    { summary: 'Directory (LDAP) sign-in settings, never the bind password (admins)' },
  );

  write(
    'UpdateLdapSettings',
    (p: Record<string, unknown>, ctx) => {
      requireAdmin(ctx.user);
      const prev = storedSettings();
      const pw = p.bind_password;
      if (pw !== undefined && typeof pw !== 'string') throw new HttpError(400, { code: 'err.ldap.bindPasswordText' });
      // the bind password can be removed, by an admin who may see secrets (as revealing it), while sign-in is off
      const remove = p.remove_bind_password === true;
      if (remove && pw) throw new HttpError(400, { code: 'err.ldap.removeOrGiveBindPassword' });
      if (remove && !seesSecrets(ctx.user))
        throw new HttpError(
          403,
          secretsPasswordSet()
            ? { code: 'err.ldap.unlockSecretsWithTheSecretsPassword' }
            : { code: 'err.ldap.thisSessionMayNotSeeSecrets' },
        );
      const { remove_bind_password: _r, ...given } = p;
      const next = cleanSettings(given, prev);
      if (remove && next.enabled) throw new HttpError(400, { code: 'err.ldap.turnOffBeforeRemovingBindPassword' });
      if (remove) next.bind_password = '';
      refuseMove(prev, next, pw);
      saveSettings(next, (pw as string | undefined) || undefined);
      const changed = Object.keys(p).filter(
        (k) =>
          k !== 'bind_password' &&
          JSON.stringify((prev as unknown as Record<string, unknown>)[k]) !==
            JSON.stringify((next as unknown as Record<string, unknown>)[k]),
      );
      if (pw) changed.push('bind password');
      if (remove && prev.bind_password) changed.push('bind password removed');
      const turned =
        prev.enabled !== next.enabled
          ? next.enabled
            ? 'Turned directory sign-in on'
            : 'Turned directory sign-in off'
          : 'Changed directory sign-in';
      recordWrite(
        'UpdateLdapSettings',
        SYS,
        ctx.user,
        `${turned}${changed.filter((k) => k !== 'enabled').length ? `: ${changed.filter((k) => k !== 'enabled').join(', ')}` : ''}`,
      );
      return presentSettings();
    },
    {
      summary: 'Change directory (LDAP) sign-in (admins); bind_password is sealed and never returned',
      params: {
        enabled: 'true or false',
        urls: 'ldaps:// or ldap:// addresses',
        bind_dn: 'text',
        bind_password: 'text (only when changing it)',
        remove_bind_password: 'true removes the stored bind password (sign-in off; an admin who may see secrets)',
      },
    },
  );

  write(
    'RevealLdapBindPassword',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      if (!seesSecrets(ctx.user))
        throw new HttpError(
          403,
          secretsPasswordSet()
            ? { code: 'err.ldap.unlockSecretsWithTheSecretsPassword' }
            : { code: 'err.ldap.thisSessionMayNotSeeSecrets' },
        );
      recordWrite('RevealLdapBindPassword', SYS, ctx.user, "Showed the directory's bind password");
      return { bind_password: bindPassword() };
    },
    { summary: "The directory's bind password, to an admin who may see secrets (the secrets password, when one is set)" },
  );

  write(
    'TestLdapSettings',
    async (p: { username?: unknown; settings?: Record<string, unknown> }, ctx) => {
      requireAdmin(ctx.user);
      const username = typeof p.username === 'string' ? p.username.trim().slice(0, 256) : '';
      const prev = storedSettings();
      // a draft is tested as it would be saved, but never turned on by the test (and its password, when sent, is used once)
      const draft = p.settings && typeof p.settings === 'object' ? cleanSettings({ ...p.settings, enabled: false }, prev) : prev;
      const pw = typeof p.settings?.bind_password === 'string' && p.settings.bind_password ? p.settings.bind_password : undefined;
      refuseMove(prev, draft, pw);
      const s = pw ? { ...draft, bind_password: '' } : draft;
      const out = await testDirectory(pw ? withPassword(s, pw) : s, username);
      recordWrite(
        'TestLdapSettings',
        SYS,
        ctx.user,
        `Tested directory sign-in${username ? ` with ${username}` : ''}: ${out.ok ? 'it works' : (out.steps.findLast((x) => !x.ok)?.line ?? 'it failed')}`,
      );
      return out;
    },
    {
      summary: 'Bind as the service account, find a username (no password) and show what Vigil would see (admins)',
      params: { username: 'text', settings: 'a draft of the settings (optional)' },
    },
  );
}

/**
 * The stored bind password never follows the directory to a new place unless it is typed again (the rule
 * alerters follow too). A move is a server address not used before, plain ldap:// newly allowed,
 * or another CA certificate (a CA of one's own vouches for any server). Otherwise an admin who may not see secrets (a
 * secrets password set, not unlocked) points a draft or the settings at a server of their own and reads the password
 * from its bind, the very thing RevealLdapBindPassword refuses them.
 */
function refuseMove(prev: LdapSettings, next: LdapSettings, typed: unknown) {
  if (!prev.bind_password || (typeof typed === 'string' && typed)) return;
  const known = new Set(prev.urls.map((u) => u.toLowerCase()));
  const why = [
    next.urls.some((u) => !known.has(u.toLowerCase())) && 'a new server address',
    next.insecure && !prev.insecure && 'plain ldap:// allowed',
    next.ca_cert !== prev.ca_cert && 'another CA certificate',
  ].filter(Boolean);
  if (why.length) throw new HttpError(400, { code: 'err.ldap.typeTheBindPasswordAgainWith', params: { why: why.join(', ') } });
}

/** A draft's own bind password, used for one test: sealed in memory as stored ones are (never written). */
const withPassword = <T extends { bind_password: string }>(s: T, pw: string): T => ({ ...s, bind_password: sealValue(pw, LDAP_PURPOSE) });

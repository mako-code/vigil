/**
 * What Core keeps sealed and cannot open, because no vault key it has sealed it: a backup restored on another Core
 * without its vault key, or a keys/ folder that was lost. It is named, so it can be entered again (the log at every
 * start, Settings › Diagnostics, the restore's own run), and it is never thrown away: with the old key in keys/old/ it
 * opens again after a restart.
 *
 * Core's own keys (the secret manager's data keys, the CI receive key) are nobody's to enter again: at start those that
 * do not open are replaced, or no secret could be stored any more. Only when every key file was read: a file that
 * holds no key may be the damaged copy of the one that is missing, and then nothing is replaced.
 */
import type { ResourceType } from '@vigil/shared';
import { audit } from './audit.ts';
import { resealAtRest } from './at-rest.ts';
import { resealAuditSinks } from './audit-forward.ts';
import { replaceLostCiReceiveKey } from './ci-trust.ts';
import { core } from './core.ts';
import { json } from './db.ts';
import { log } from './log.ts';
import { resealGithubApp } from './modules/github-app.ts';
import { resealVolumeBackups } from './modules/volumes.ts';
import { GIT_TOKEN_PURPOSE, REGISTRY_TOKEN_PURPOSE } from './secrets.ts';
import { replaceLostSecretKeys, type UnopenedSecret, unopenedSecrets } from './secret-store.ts';
import { resealSignInProviders } from './sign-in.ts';
import { SYSTEM_USER } from './users.ts';
import { resealBlob, storedOpens, vaultKeyInfo } from './vault.ts';

/** Another sealed value that does not open: what holds it (a resource, an account, a setting) and its name. */
interface UnopenedOther {
  kind: 'resource' | 'git_account' | 'registry_account' | 'github_app' | 'directory' | 'sign_in_provider' | 'audit_sink' | 'volume_backups';
  /** the resource's type */
  type?: ResourceType;
  name: string;
}
export interface Unopened {
  secrets: UnopenedSecret[];
  /** people whose authenticator app Core cannot check, by username */
  accounts: string[];
  others?: UnopenedOther[];
}

/** People whose authenticator does not open. `all` reads another store (a backup about to be restored). */
export const unopenedAccounts = (all: <T>(q: string) => T[] = (q) => core.db.all(q)): string[] =>
  all<{ id: string; username: string; totp_secret: string }>(
    "SELECT id, username, totp_secret FROM users WHERE totp_secret IS NOT NULL AND totp_secret != '' ORDER BY username",
  )
    .filter((u) => !storedOpens(u.totp_secret, `totp:${u.id}`))
    .map((u) => u.username);

function unopenedOthers(): UnopenedOther[] {
  // everything else is walked by the vault key's rotation: the same walk, changing nothing, says what does not open
  const purposes = new Set<string>();
  const look = (stored: string, purpose: string) => {
    if (resealBlob(stored, purpose) === undefined) purposes.add(purpose);
    return stored;
  };
  resealAtRest(look);
  resealGithubApp(look);
  resealVolumeBackups(look);
  resealAuditSinks(look);
  resealSignInProviders(look);
  const out = new Map<string, UnopenedOther>();
  const add = (o: UnopenedOther) => out.set(`${o.kind}\u0000${o.type ?? ''}\u0000${o.name}`, o);
  const named = (table: string, id: string) => core.db.get<{ name: string }>(`SELECT name FROM ${table} WHERE id = ?`, id)?.name ?? id;
  for (const p of purposes) {
    const [what, id = '', field = ''] = p.split(':');
    if (what === 'resource') {
      // (what a blueprint read and planned is read and planned again)
      if (field.startsWith('info.')) continue;
      const r = core.db.get<{ type: ResourceType; name: string }>('SELECT type, name FROM resources WHERE id = ?', id);
      if (r) add({ kind: 'resource', type: r.type, name: r.name });
    } else if (what.startsWith('volume-backup-s3-')) add({ kind: 'volume_backups', name: named('resources', id) });
    else if (what === 'audit-sink') add({ kind: 'audit_sink', name: named('audit_sinks', id) });
    else if (what === 'sign-in') add({ kind: 'sign_in_provider', name: named('sign_in_providers', id) });
    else if (what === 'ldap') add({ kind: 'directory', name: '' });
    else if (what.startsWith('github-app')) add({ kind: 'github_app', name: '' });
  }
  for (const [kind, table, purpose] of [
    ['git_account', 'git_accounts', GIT_TOKEN_PURPOSE],
    ['registry_account', 'registry_accounts', REGISTRY_TOKEN_PURPOSE],
  ] as const)
    for (const a of core.db.all<{ domain: string; username: string; token: string }>(
      `SELECT domain, username, token FROM ${table} WHERE token != ''`,
    ))
      if (!storedOpens(a.token, purpose)) add({ kind, name: `${a.username} (${a.domain})` });
  return [...out.values()];
}

/** Everything that does not open now, or undefined when all of it does. */
export function unopened(): Unopened | undefined {
  const secrets = unopenedSecrets();
  const accounts = unopenedAccounts();
  const others = unopenedOthers();
  if (!secrets.length && !accounts.length && !others.length) return undefined;
  return { secrets, accounts, ...(others.length ? { others } : {}) };
}

/** At most twenty names in a line of text. */
const names = (l: string[]) => (l.length > 20 ? `${l.slice(0, 20).join(', ')} and ${l.length - 20} more` : l.join(', '));
const OTHER: Record<UnopenedOther['kind'], string> = {
  resource: '',
  git_account: 'git account',
  registry_account: 'registry account',
  github_app: 'the GitHub App',
  directory: 'directory sign-in',
  sign_in_provider: 'sign-in provider',
  audit_sink: 'audit log sink',
  volume_backups: 'S3 keys for volume backups on',
};
/** What does not open and what to do about it, one line each (Core's log and a run's: English). */
export function unopenedLines(u: Unopened): string[] {
  const out: string[] = [];
  const n = (c: number, one: string, many: string) => (c === 1 ? `1 ${one}` : `${c} ${many}`);
  if (u.secrets.length)
    out.push(
      `${n(u.secrets.length, 'secret does', 'secrets do')} not open with any vault key here: ${names(u.secrets.map((s) => `${s.key} (${s.env}${s.target ? `, ${s.target}` : ''})`))}. Enter ${u.secrets.length === 1 ? 'it' : 'them'} again.`,
    );
  if (u.accounts.length)
    out.push(
      `The authenticator app of ${n(u.accounts.length, 'account', 'accounts')} cannot be checked: ${names(u.accounts)}. Reset their two-step sign-in in Settings › Users, or on Core's host: vigil reset-two-step ${u.accounts.length === 1 ? u.accounts[0] : '<username>'}`,
    );
  if (u.others?.length)
    out.push(
      `Enter again what else does not open: ${names(u.others.map((o) => [o.type ? o.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() : OTHER[o.kind], o.name].filter(Boolean).join(' ')))}.`,
    );
  if (out.length)
    out.push(
      "If you still have the old vault key, put it into keys/old/ in Core's data directory (any name ending in .key that does not start with backup-) and restart Core: everything opens again.",
    );
  return out;
}

/** At start, before anything asks for a secret (main.ts): Core's own keys that no vault key here opens are replaced. */
export function replaceLostKeys(): number {
  // (a Core that has sealed nothing yet has no vault key: none is made for this)
  if (!core.db.get('SELECT 1 AS x FROM secret_environments') && !core.db.kvGet('secret_digest_key') && !core.db.kvGet('ci_receive_keys'))
    return 0;
  const { unread } = vaultKeyInfo();
  if (unread.length) {
    log.warn(
      `${unread.join(', ')} ${unread.length === 1 ? 'holds' : 'hold'} no vault key Core can read, so Core replaces no key that does not open. Put a good copy there, or remove the file.`,
    );
    return 0;
  }
  return replaceLostSecretKeys() + replaceLostCiReceiveKey();
}

/** At start, once the audit log runs: what does not open is said, in the restore's own run too when this start restored. */
export function sayUnopened(replaced: number) {
  if (replaced)
    audit({
      action: 'vault.rotated',
      actor: SYSTEM_USER,
      details: { operation: 'ReplaceLostKeys', key: vaultKeyInfo().id, count: replaced },
    });
  const u = unopened();
  if (!u) return;
  const lines = unopenedLines(u);
  for (const l of lines) log.warn(l);
  if (!core.db.restored) return;
  const r = core.db.get<{ id: string; data: string }>(
    "SELECT id, data FROM runs WHERE operation = 'RestoreCoreDatabase' ORDER BY end_ts DESC LIMIT 1",
  );
  if (!r) return;
  const now = Date.now();
  const d = json<{ logs?: object[] }>(r.data, {});
  const said = {
    stage: 'What does not open',
    command: '',
    stdout: `${lines.join('\n')}\n`,
    stderr: '',
    success: true,
    start_ts: now,
    end_ts: now,
  };
  core.db.run('UPDATE runs SET data = ? WHERE id = ?', JSON.stringify({ ...d, logs: [...(d.logs ?? []), said] }), r.id);
}

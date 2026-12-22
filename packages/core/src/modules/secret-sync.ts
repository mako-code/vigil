/**
 * Secret syncs, as admins reach them (secret-sync.ts pushes; Settings and Secrets › Syncs show them).
 *
 *   ListSecretSyncs, GetSecretSync {sync}   the syncs; one with every name and where it stands
 *   CreateSecretSync {name, config}, UpdateSecretSync {sync, name?, config}, DeleteSecretSync {sync}
 *   CheckSecretSync {sync}                  ask GitHub what it holds now (names and dates; drift shows)
 *   ApplySecretSync {sync, names?}          push what waits (Pending → Apply)
 *   GetSecretSyncAccess {repository, environment?}   what the GitHub App needs for such a sync, and has
 *
 * Admins only: a push is an export of values to wherever the repository's workflows can read them, and is asked for as
 * one (Reveal on each value and an unlocked session, as ExportSecrets).
 */
import type { ResourceTarget } from '@vigil/shared';
import { secretSyncPermissions } from '@vigil/shared';
import { read, write, type ApiContext } from '../api.ts';
import { core } from '../core.ts';
import { requireAdmin } from '../permissions.ts';
import { requireSecret } from '../permissions.ts';
import {
  applySync,
  checkAllSyncs,
  checkSync,
  checkSyncRemote,
  createSync,
  deleteSync,
  getSyncRow,
  listSyncs,
  pinRepository,
  syncAccess,
  syncDetail,
  updateSync,
} from '../secret-sync.ts';
import { requireReveal } from './secrets-api.ts';
import { recordWrite } from '../updates.ts';
import { appGrants } from './github-app.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
/** a sync as its page reads it: every name, and what the GitHub App holds for it */
const full = (r: ReturnType<typeof getSyncRow>) => {
  const d = syncDetail(r);
  return { ...d, access: syncAccess(d) };
};
const where = (c: { dest: { repository: string; environment: string } }) =>
  `${c.dest.repository}${c.dest.environment ? `, environment ${c.dest.environment}` : ''}`;

export function registerSecretSync() {
  read(
    'ListSecretSyncs',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return listSyncs();
    },
    {
      summary:
        'The secret syncs: what is pushed to GitHub Actions secrets, where to, when last, and how many names wait or drifted. Admins only',
    },
  );
  read(
    'GetSecretSync',
    (p: { sync: string }, ctx) => {
      requireAdmin(ctx.user);
      return full(getSyncRow(p.sync));
    },
    {
      summary:
        'One secret sync with every name and where it stands (new, changed, missing or drifted on GitHub, in sync, removed, unmanaged, not a name GitHub takes, a clash: several secrets give the same name, and none of them is pushed, or covered: a nearer folder has one of the same name, which is pushed), and whether the GitHub App holds what it needs. Never a value. Admins only',
      params: { sync: 'string' },
    },
  );
  read(
    'GetSecretSyncAccess',
    (p: { repository?: string; environment?: string }, ctx) => {
      requireAdmin(ctx.user);
      const needed = secretSyncPermissions({ environment: String(p.environment ?? '') });
      const g = appGrants(String(p.repository ?? ''), needed);
      return { needed, missing: g.missing, covered: g.covered, settings_url: g.settings_url, app: g.app };
    },
    {
      summary:
        'What the GitHub App needs to push secrets to a repository (or one of its environments), and what its installation there has not granted yet. Admins only',
      params: { repository: 'string', environment: 'string?' },
    },
  );
  write(
    'CreateSecretSync',
    async (p: { name?: unknown; config?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const input = checkSync(p.name, p.config);
      input.config = await pinRepository(input.config);
      const made = createSync(input.name, input.config, ctx.user.id);
      recordWrite(
        'CreateSecretSync',
        SYS,
        ctx.user,
        `Made the secret sync ${made.name}: ${input.config.source.environment}:${input.config.source.path} to the Actions secrets of ${where(input.config)}. Everyone who can change workflows there can read what it pushes`,
        {},
        {
          target: { type: 'SecretSync', id: made.id, name: made.name },
          details: { sync: made.name, env: input.config.source.environment, path: input.config.source.path, dest: where(input.config) },
        },
      );
      return full(made);
    },
    {
      summary:
        "Make a secret sync: a folder of an environment to a repository's (or one of its environments') GitHub Actions secrets. Nothing is pushed until it is applied. Admins only",
      params: { name: 'string', config: 'SecretSyncConfig' },
    },
  );
  write(
    'UpdateSecretSync',
    async (p: { sync: string; name?: unknown; config?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const cur = getSyncRow(p.sync);
      const input = checkSync(p.name ?? cur.name, p.config);
      // saved again, it is for the repository of that name as it is now
      input.config = await pinRepository(input.config);
      const next = updateSync(cur, input.name, input.config);
      recordWrite(
        'UpdateSecretSync',
        SYS,
        ctx.user,
        `Changed the secret sync ${next.name}${input.config.enabled ? '' : ' (turned off)'}: ${input.config.source.environment}:${input.config.source.path} to ${where(input.config)}`,
        {},
        {
          target: { type: 'SecretSync', id: next.id, name: next.name },
          details: { sync: next.name, env: input.config.source.environment, path: input.config.source.path, dest: where(input.config) },
        },
      );
      return full(next);
    },
    {
      summary:
        'Change a secret sync. Another repository or environment starts it afresh: what was pushed to the old one stays there. Admins only',
      params: { sync: 'string', name: 'string?', config: 'SecretSyncConfig' },
    },
  );
  write(
    'DeleteSecretSync',
    (p: { sync: string }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const cur = getSyncRow(p.sync);
      const d = syncDetail(cur);
      deleteSync(cur.id);
      recordWrite(
        'DeleteSecretSync',
        SYS,
        ctx.user,
        `Deleted the secret sync ${cur.name}. What it pushed to ${where(d)} stays on GitHub until it is removed there`,
        {},
        { target: { type: 'SecretSync', id: cur.id, name: cur.name }, details: { sync: cur.name, dest: where(d) } },
      );
      // GitHub keeps the permission the app was given for syncs until a person removes it there (no API
      // drops it): the answer says when this was the last sync, and where that is done
      const last = listSyncs().length === 0;
      const permissions_url = last ? appGrants(d.dest.repository, {}).settings_url : '';
      return { ok: true, last, ...(permissions_url ? { permissions_url } : {}) };
    },
    {
      summary:
        'Delete a secret sync. The secrets it pushed stay on GitHub. `last`: no sync is left; GitHub then still grants the app the permissions the syncs asked for, until you remove them on its settings page (`permissions_url`). Admins only',
      params: { sync: 'string' },
    },
  );
  write(
    'CheckSecretSync',
    async (p: { sync: string }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      return full(await checkSyncRemote(getSyncRow(p.sync)));
    },
    {
      summary:
        "Ask GitHub what a sync's destination holds now (names and when each last changed, never a value) and answer the sync with it: what is missing there or was changed there since the last push. Admins only",
      params: { sync: 'string' },
    },
  );
  write(
    'ApplySecretSync',
    async (p: { sync: string; names?: string[]; plan?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const cur = getSyncRow(p.sync);
      const c = syncDetail(cur);
      let run: Awaited<ReturnType<typeof applySync>> = { written: [], removed: [], left: [] };
      let failed = '';
      try {
        run = await applySync(cur, ctx.user, {
          only: Array.isArray(p.names) ? p.names.map(String) : undefined,
          plan: typeof p.plan === 'string' ? p.plan : undefined,
          // as ExportSecrets asks: Reveal on each secret and an unlocked session (or a key's reveal paths)
          mayPush: (holder, key, is_secret) =>
            is_secret ? requireReveal(ctx.user, holder, key) : requireSecret(ctx.user, holder, key, 'View'),
        });
      } catch (e) {
        failed = (e as Error).message;
        const words = `The secret sync ${cur.name} did not push to ${where(c)}: ${failed}`;
        const u = recordWrite(
          'ApplySecretSync',
          SYS,
          ctx.user,
          words,
          {},
          {
            target: { type: 'SecretSync', id: cur.id, name: cur.name },
            details: { sync: cur.name, dest: where(c), error: failed.slice(0, 200) },
          },
        );
        setLastRun(cur.id, u.id);
        throw e;
      }
      const words = `The secret sync ${cur.name} pushed to ${where(c)}: ${run.written.length} written${run.written.length ? ` (${run.written.join(', ')})` : ''}${run.removed.length ? `, ${run.removed.length} removed (${run.removed.join(', ')})` : ''}`;
      const u = recordWrite(
        'ApplySecretSync',
        SYS,
        ctx.user,
        words,
        {},
        {
          target: { type: 'SecretSync', id: cur.id, name: cur.name },
          details: { sync: cur.name, dest: where(c), names: run.written, count: run.written.length, removed: run.removed.length },
        },
      );
      setLastRun(cur.id, u.id);
      return { ...full(getSyncRow(cur.id)), run: { ...run, run_id: u.id } };
    },
    {
      summary:
        "Push what waits in a secret sync: every new or changed name, and every one missing or changed on GitHub, sealed to the repository's public key; with `prune`, names Vigil pushed and no longer has are removed. `names` narrows it; `plan` (from GetSecretSync) pushes only if what waits is still what was shown. A push is an export: it needs Reveal on each secret and an unlocked session, or an API key's reveal paths. Only to the repository the sync was saved for (by its id). Recorded with every name, never a value. Admins only",
      params: { sync: 'string', names: 'string[]?', plan: 'string?' },
    },
  );
}

export function startSyncChecks() {
  // what GitHub holds is looked at again every hour, so drift shows without a visit (no value moves)
  setInterval(() => void checkAllSyncs().catch(() => {}), 3_600_000).unref();
}
const setLastRun = (id: string, run_id: string) => void core.db.run('UPDATE secret_syncs SET last_run = ? WHERE id = ?', run_id, id);

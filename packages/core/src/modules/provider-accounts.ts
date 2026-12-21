/** Git and registry accounts: kept in Core's store (tokens sealed, never returned), and the ones a server's agent holds. */
import type { RegistryAccount, ResourceTarget, User } from '@vigil/shared';
import { read, write } from '../api.ts';
import type { GitAccountResult } from '../openapi-results.ts';
import { agent } from '../agents.ts';
import { core } from '../core.ts';
import { newId } from '../db.ts';
import { require_, requireAdmin } from '../permissions.ts';
import { getResource } from '../resources.ts';
import { GIT_TOKEN_PURPOSE, mergeProviders, REGISTRY_TOKEN_PURPOSE } from '../secrets.ts';
import type { ProviderList } from '../secrets.ts';
import { sealStored } from '../vault.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

/** Accounts in the store, by domain (names only). */
function providersFromStore(
  table: 'git_accounts' | 'registry_accounts',
): { domain: string; https?: boolean; accounts: { username: string }[] }[] {
  const by = new Map<string, { domain: string; https?: boolean; accounts: { username: string }[] }>();
  for (const a of core.db.all<{ domain: string; https?: number; username: string }>(`SELECT * FROM ${table} ORDER BY domain, username`)) {
    const e = by.get(a.domain) ?? { domain: a.domain, https: a.https === undefined ? undefined : !!a.https, accounts: [] };
    e.accounts.push({ username: a.username });
    by.set(a.domain, e);
  }
  return [...by.values()];
}

/**
 * The accounts a server's agent has in its own config (VIGIL_GIT_PROVIDERS / VIGIL_IMAGE_REGISTRIES), for a
 * Server target the person can read. Names only;
 * an agent that is offline or older adds nothing.
 */
async function agentProviders(t: { type: 'Server'; id: string } | undefined, user: User) {
  if (!t) return undefined;
  let serverId: string | undefined;
  if (t.type === 'Server') {
    const s = getResource('Server', t.id);
    require_(user, { type: 'Server', id: s.id }, 'View');
    serverId = s.id;
  } else {
    throw new HttpError(400, { code: 'err.misc.theTargetIsAServerOr' });
  }
  if (!serverId) return undefined;
  try {
    return await agent(serverId).call('providers.list', {}, { timeout: 10_000 });
  } catch {
    return undefined;
  }
}

export function registerProviderAccounts() {
  // ---------------------------------------------------------------- provider accounts
  for (const [kind, table] of [
    ['GitAccount', 'git_accounts'],
    ['RegistryAccount', 'registry_accounts'],
  ] as const) {
    const plural = `${kind}s`;
    const select = `SELECT id, domain, username, ${table === 'git_accounts' ? 'https,' : ''}
      CASE WHEN token = '' THEN '' ELSE '********' END AS token FROM ${table}`;
    const purpose = table === 'git_accounts' ? GIT_TOKEN_PURPOSE : REGISTRY_TOKEN_PURPOSE;
    const checkName = (domain: string, username: string, id?: string) => {
      if (typeof domain !== 'string' || !domain.trim() || typeof username !== 'string' || !username.trim())
        throw new HttpError(400, { code: 'err.misc.aDomainAndAUsernameAre' });
      const other = core.db.get<{ id: string }>(`SELECT id FROM ${table} WHERE domain = ? AND username = ?`, domain, username);
      if (other && other.id !== id) throw new HttpError(409, { code: 'err.accounts.nameTaken' });
    };
    read(`List${plural}`, (p: { domain?: string }) =>
      core.db.all<GitAccountResult | RegistryAccount>(
        `${select} ${p.domain ? 'WHERE domain = ?' : ''} ORDER BY domain, username`,
        ...(p.domain ? [p.domain] : []),
      ),
    );
    read(`Get${kind}`, (p: { id: string }) => {
      const account = core.db.get<GitAccountResult | RegistryAccount>(`${select} WHERE id = ?`, p.id);
      if (!account) throw new HttpError(404, { code: 'err.misc.noSuchAccount' });
      return account;
    });
    write(`Create${kind}`, (p: { account: { domain: string; username: string; token: string; https?: boolean } }, ctx) => {
      requireAdmin(ctx.user);
      const a = p.account ?? (p as unknown as { domain: string; username: string; token: string; https?: boolean });
      checkName(a.domain, a.username);
      const id = newId();
      // kept sealed with the vault's key, never as typed
      const sealed = sealStored(a.token ?? '', purpose);
      if (table === 'git_accounts')
        core.db.run(
          'INSERT INTO git_accounts (id, domain, https, username, token) VALUES (?, ?, ?, ?, ?)',
          id,
          a.domain,
          a.https === false ? 0 : 1,
          a.username,
          sealed,
        );
      else core.db.run('INSERT INTO registry_accounts (id, domain, username, token) VALUES (?, ?, ?, ?)', id, a.domain, a.username, sealed);
      recordWrite(`Create${kind}`, SYS, ctx.user, `Added ${a.username} on ${a.domain}`);
      return { id };
    });
    write(`Update${kind}`, (p: { id: string; account: { domain?: string; username?: string; token?: string; https?: boolean } }, ctx) => {
      requireAdmin(ctx.user);
      const cur = core.db.get<{ domain: string; username: string }>(`SELECT domain, username FROM ${table} WHERE id = ?`, p.id);
      if (!cur) throw new HttpError(404, { code: 'err.misc.noSuchAccount' });
      if (!p.account) throw new HttpError(400, { code: 'err.misc.aDomainAndAUsernameAre' });
      const { domain = cur.domain, username = cur.username, token, https } = p.account;
      checkName(domain, username, p.id);
      const fields = ['domain = ?', 'username = ?'];
      const values: (string | number)[] = [domain, username];
      if (token !== undefined && token !== '********') {
        fields.push('token = ?');
        values.push(sealStored(token, purpose));
      }
      if (https !== undefined && table === 'git_accounts') {
        fields.push('https = ?');
        values.push(https ? 1 : 0);
      }
      core.db.run(`UPDATE ${table} SET ${fields.join(', ')} WHERE id = ?`, ...values, p.id);
      recordWrite(`Update${kind}`, SYS, ctx.user, `Updated ${cur.username} on ${cur.domain}`);
      return { ok: true };
    });
    write(`Delete${kind}`, (p: { id: string }, ctx) => {
      requireAdmin(ctx.user);
      core.db.run(`DELETE FROM ${table} WHERE id = ?`, p.id);
      return { ok: true };
    });
  }
  // the lists of accounts a resource can name: the store's, Core's config (VIGIL_GIT_PROVIDERS,
  // VIGIL_IMAGE_REGISTRIES), and with a Server target that host's agent's own. Names only, never tokens.
  read('ListGitAccountsFromConfig', async (p: { target?: { type: 'Server'; id: string } }, ctx) => {
    const out: ProviderList[] = [];
    mergeProviders(out, providersFromStore('git_accounts'), true);
    mergeProviders(out, core.config.git_providers, true);
    const fromAgent = await agentProviders(p.target, ctx.user);
    if (fromAgent) mergeProviders(out, fromAgent.git, true);
    if (!out.some((x) => x.domain === 'github.com')) out.push({ domain: 'github.com', https: true, accounts: [] });
    return out;
  });
  const registries = async (p: { target?: { type: 'Server'; id: string } }, ctx: { user: User }) => {
    const out: ProviderList[] = [];
    mergeProviders(out, providersFromStore('registry_accounts'), false);
    mergeProviders(out, core.config.image_registries, false);
    const fromAgent = await agentProviders(p.target, ctx.user);
    if (fromAgent) mergeProviders(out, fromAgent.registries, false);
    return out;
  };
  read('ListRegistryAccountsFromConfig', registries);
}

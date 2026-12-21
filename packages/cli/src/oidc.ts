/**
 * Signing in from CI with the job's own identity: the CI system issues the job an OIDC token, Vigil takes it for a
 * credential that lasts 15 minutes and reaches what a CI trust rule grants. No secret of Vigil's is stored in CI.
 *
 *   GitHub Actions   the runner hands out a token on request (ACTIONS_ID_TOKEN_REQUEST_URL and _TOKEN, there when the
 *                    job has `permissions: id-token: write`), a new one each time, for the audience asked
 *   GitLab CI        the job declares one (`id_tokens: VIGIL_ID_TOKEN: { aud: <Vigil's URL> }`): one token for the job
 *
 * Neither token nor credential is ever printed, passed as an argument or written to a job summary.
 */
import { sealText } from '@vigil/shared/node/sealed-box';

export interface CiCredential {
  token: string;
  expires_at: number;
  rule: string;
  access: string;
  apps: string[];
  run_id: string;
}
export type OidcSource = 'github' | 'gitlab';
/** Where this process could get a job token from, if anywhere. */
export function oidcSource(env: NodeJS.ProcessEnv = process.env): OidcSource | undefined {
  if (env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) return 'github';
  if (env.VIGIL_ID_TOKEN) return 'gitlab';
  return undefined;
}
export const NO_SOURCE =
  "No CI identity here. On GitHub Actions the job needs `permissions: id-token: write`; on GitLab CI declare `id_tokens: VIGIL_ID_TOKEN: { aud: <Vigil's URL> }`. Anywhere else, sign in with an API key.";

/** The job's OIDC token for `audience` (Vigil's public URL). GitHub issues a new one each time; GitLab's is the job's one. */
export async function jobToken(audience: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const source = oidcSource(env);
  if (source === 'gitlab') return String(env.VIGIL_ID_TOKEN);
  if (source !== 'github') throw new Error(NO_SOURCE);
  const u = new URL(String(env.ACTIONS_ID_TOKEN_REQUEST_URL));
  u.searchParams.set('audience', audience);
  const r = await fetch(u, {
    headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, accept: 'application/json; api-version=2.0' },
  });
  const j = (await r.json().catch(() => null)) as { value?: unknown } | null;
  if (!r.ok || typeof j?.value !== 'string')
    throw new Error(`GitHub gave the job no ID token (${r.status}): the job needs permissions: id-token: write`);
  return j.value;
}

/** The job's token for a credential. Throws what Vigil said (never the token). */
export async function exchange(url: string, token: string, rule?: string): Promise<CiCredential> {
  const r = await fetch(`${url}/auth/ci/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, ...(rule ? { rule } : {}) }),
  });
  const j = (await r.json().catch(() => null)) as (Partial<CiCredential> & { error?: string }) | null;
  if (!r.ok || typeof j?.token !== 'string') throw new Error(j?.error ?? `Vigil answered ${r.status}`);
  return {
    token: j.token,
    expires_at: Number(j.expires_at),
    rule: String(j.rule ?? ''),
    access: String(j.access ?? ''),
    apps: Array.isArray(j.apps) ? j.apps.map(String) : [],
    run_id: String(j.run_id ?? ''),
  };
}

/**
 * `--values MIGRATION_TOKEN,DB_URL=env:PROD_DB_URL`: each name with the environment variable its value is read from
 * (its own name unless `=env:OTHER`). A value is never taken from the command line.
 */
export function parseValues(spec: string, env: NodeJS.ProcessEnv = process.env): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const part of spec
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const at = part.indexOf('=');
    const name = at < 0 ? part : part.slice(0, at).trim();
    const from = at < 0 ? name : part.slice(at + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`${name.slice(0, 60)} is not a name a value may have`);
    if (at >= 0 && !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(from))
      throw new Error(
        `--values takes NAME or NAME=env:VARIABLE: a value is read from the environment, never from the command line (${name})`,
      );
    const variable = at < 0 ? name : from.slice(4);
    const value = env[variable];
    if (value === undefined || value === '') throw new Error(`The environment variable ${variable} (for ${name}) is not set`);
    out.push({ name, value });
  }
  return out;
}

/** Values sealed to Core's receive key, each bound to this run and this Vigil: only Core opens them, only for this run. */
export function sealValues(
  values: { name: string; value: string }[],
  key: { key_id: string; key: string },
  run_id: string,
  audience: string,
): Record<string, { key_id: string; sealed: string }> {
  return Object.fromEntries(
    values.map((v) => [v.name, { key_id: key.key_id, sealed: sealText(JSON.stringify({ v: v.value, run_id, aud: audience }), key.key) }]),
  );
}

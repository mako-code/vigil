/**
 * Vigil's secret manager as the web reads and changes it (Core: modules/secrets-api.ts, secret-shares.ts). Names,
 * folders, environments, versions, changes, snapshots, grants and shares; never a secret's value in a list: a value
 * is read one at a time with `revealSecret` (RevealSecret, recorded by Core), after the secrets password when one is
 * set (lib/secrets.ts `unlockSecrets`).
 *
 * The Secrets place keeps what it last listed (`known`), so a secret's page draws its header at once from the row
 * that opened it (the row grows into it), before GetSecret answers.
 */
import { encryptShare } from '@vigil/shared/share-link';
import { signal } from './signal';
import { earlyRead } from './early';
import { onLiveRefresh } from './live';
import { type ReadResult, read, write } from './api';
import { store } from './store';

export { BASE, envHref } from './secret-grants';
export type Level = Access['level'];
export type Access = SecretEnv['may'];
export type Target = NonNullable<Version['target']>;

export type SecretEnv = ReadResult<'ListSecretEnvironments'>['environments'][number];

export type Generator = StoredSecret['generator'];
export type Rotation = Required<StoredSecret['rotation']>;
export type StoredSecret = ReadResult<'ListStoredSecrets'>['secrets'][number];
export type ChangeLine = Change['items'][number];
/** what Core's own change does (a rollback, a revert, a restore), by its code: the page words it */
export type ChangeNote = NonNullable<Change['note']>;
export type Change = ReadResult<'ListSecretChanges'>[number];
export type SecretFull = ReadResult<'GetSecret'>;
export type Version = ReadResult<'ListSecretVersions'>[number];
export type Snapshot = ReadResult<'ListSecretSnapshots'>[number];
export type MomentDiff = ReadResult<'PreviewEnvironmentAt'>['changes'][number];
export type Grant = ReadResult<'ListSecretGrants'>[number];

const RANK: Record<Level, number> = { None: 0, View: 1, Operate: 2, Manage: 3 };
export const holds = (a: Access | undefined, need: Level) => !!a && RANK[a.level] >= RANK[need];

/* ---------------------------------------------------------------- environments */
export const listEnvironments = () => read('ListSecretEnvironments');
export const createEnvironment = (o: { name: string; slug?: string; protected?: boolean }) => write('CreateSecretEnvironment', o);
export const updateEnvironment = (env: string, o: { name?: string; protected?: boolean; position?: number }) =>
  write('UpdateSecretEnvironment', { env, ...o });
export const deleteEnvironment = (env: string) => write('DeleteSecretEnvironment', { env, confirm: env });
export const rotateEnvironmentKey = (env: string) => write('RotateEnvironmentKey', { env });

/* ---------------------------------------------------------------- secrets */
export const listSecrets = (o: { path?: string; env?: string; recursive?: boolean } = {}) => read('ListStoredSecrets', o);
export const getSecret = (id: string) => read('GetSecret', { id });
export const setValue = (o: {
  env: string;
  path: string;
  name: string;
  value?: string;
  generate?: boolean;
  remove?: boolean;
  target?: Target;
  comment?: string;
}) =>
  write('SetSecrets', {
    env: o.env,
    ...(o.target ? { target: o.target } : {}),
    changes: [
      { path: o.path, name: o.name, ...(o.remove ? { remove: true } : o.generate ? { generate: true } : { value: o.value ?? '' }) },
    ],
    comment: o.comment,
    source: 'ui',
  });
export const createSecret = (o: {
  path: string;
  name: string;
  env?: string;
  value?: string;
  generate?: boolean;
  is_secret: boolean;
  description?: string;
  generator?: Generator;
}) => write('CreateSecret', o);
export const deleteSecret = (id: string) => write('DeleteSecret', { id });
export const moveSecret = (id: string, to_path: string, to_name?: string) =>
  write('MoveSecret', { id, to_path, ...(to_name ? { to_name } : {}) });
export const updateSettings = (id: string, o: { description?: string; is_secret?: boolean; generator?: Generator; rotation?: Rotation }) =>
  write('UpdateSecretSettings', { id, ...o });
export const rotateNow = (id: string) => write('RotateSecretNow', { id });
type SecretLocation = { id: string; env: string; target?: Target; version?: number };
const revealVersion = (o: SecretLocation) => write('RevealSecret', o);
export const revealSecret = async (o: SecretLocation) => (await revealVersion(o)).value;

/* ---------------------------------------------------------------- history */
export const listVersions = (id: string, env?: string) => read('ListSecretVersions', { id, ...(env ? { env } : {}) });
export const diffVersions = (o: { id: string; env: string; from: number; to: number; values?: boolean; target?: Target }) =>
  read('DiffSecretVersions', o);
export const rollbackSecret = (o: { id: string; env: string; to_version: number; target?: Target }) => write('RollbackSecret', o);
export const listChanges = (o: { env?: string; status?: Change['status']; path?: string; name?: string; limit?: number } = {}) =>
  read('ListSecretChanges', o);
export const revertChange = (id: string) => write('RevertSecretChange', { id });
/** a waiting change is decided as its approval request (lib/approvals.ts; `Change.approval_id`) */
export const rejectChange = (c: Pick<Change, 'approval_id'>) => write('RejectRequest', { id: c.approval_id });
export const withdrawChange = (c: Pick<Change, 'approval_id'>) => write('WithdrawApprovalRequest', { id: c.approval_id });
export const createSnapshot = (env: string, label: string) => write('CreateSecretSnapshot', { env, label });
export const listSnapshots = (env?: string) => read('ListSecretSnapshots', env ? { env } : {});
export const deleteSnapshot = (id: string) => write('DeleteSecretSnapshot', { id });
export const previewAt = (env: string, at: { ts?: number; snapshot?: string }) => read('PreviewEnvironmentAt', { env, ...at });
export const restoreEnvironment = (env: string, at: { ts?: number; snapshot?: string }) => write('RestoreEnvironment', { env, ...at });

/* ---------------------------------------------------------------- usage, in and out */
export const listUses = (o: { path?: string; name?: string } = {}) => read('ListSecretUses', o);
export const importSecrets = (o: { env: string; path: string; text: string; is_secret: boolean; dry_run?: boolean }) =>
  write('ImportSecrets', { ...o, format: 'dotenv', source: 'ui' });

/* ---------------------------------------------------------------- access and sharing */
export const listGrants = () => read('ListSecretGrants');
export const setGrant = (o: { subject: { type: Grant['subject']['type']; id: string }; pattern: string; level: Level; reveal: boolean }) =>
  write('SetSecretGrant', o);
export const deleteGrant = (id: string) => write('DeleteSecretGrant', { id });
export const getPolicy = () => read('GetSecretsPolicy');
export async function createShare(
  source: { id: string; env: string } | { value: string },
  options: { hours: number; require_sign_in: boolean },
) {
  let value: string;
  let from;
  if ('id' in source) {
    const { id, env } = source;
    const saved = await revealVersion({ id, env });
    from = { id, env, version: saved.version };
    value = saved.value;
  } else value = source.value;
  const { ciphertext, fragment } = await encryptShare(value);
  const link = await write('CreateSecretShare', {
    from,
    ciphertext,
    ...options,
  });
  return { url: `${location.origin}${link.path}#${fragment}`, expires_at: link.expires_at, require_sign_in: link.require_sign_in };
}
export const listShares = () => read('ListSecretShares');
export const revokeShare = (id: string) => write('RevokeSecretShare', { id });

/* ---------------------------------------------------------------- what this browser keeps */
/** The Activity a change to secrets leaves: a page that lists them reads again when one lands. */
const SECRET_WRITES = new Set([
  'SetSecrets',
  'CreateSecret',
  'RollbackSecret',
  'RevertSecretChange',
  'RestoreEnvironment',
  'RotateSecretNow',
  'GenerateSecretValue',
  'ImportSecrets',
  'ApproveRequest',
  'RejectRequest',
  'WithdrawApprovalRequest',
  'DeleteSecret',
  'UpdateSecretSettings',
  'MoveSecret',
  'MakeSecretFromFinding',
  'ApplyBlueprint',
  'CreateSecretEnvironment',
  'UpdateSecretEnvironment',
  'DeleteSecretEnvironment',
  'RotateEnvironmentKey',
  'CreateSecretSnapshot',
  'DeleteSecretSnapshot',
  'SetSecretGrant',
  'DeleteSecretGrant',
  'SetSecretsPolicy',
  'CreateSecretShare',
  'RevokeSecretShare',
]);
/** Only the last list is needed to draw the header of a secret opened from it. */
export const known = new Map<string, StoredSecret>();
export function remember(list: StoredSecret[]) {
  known.clear();
  for (const s of list) known.set(s.id, s);
}

export const secretsTouched = signal(0);
export const secretCount = signal(0);
let owner: string | undefined;
let generation = 0;
async function refreshCount() {
  const request = ++generation;
  if (!owner) return;
  const reply = await earlyRead('CountStoredSecrets', {}, () => read('CountStoredSecrets')).catch(() => undefined);
  if (request === generation && reply) secretCount.set(reply.total);
}

function adoptUser() {
  const user = store.user();
  const id = user?.restricted ? undefined : user?.id;
  if (id === owner) return;
  owner = id;
  known.clear();
  secretCount.set(0);
  void refreshCount();
}
store.user.subscribe(adoptUser);
adoptUser();
onLiveRefresh(
  (e) => e.type === 'run' && e.run.status === 'Complete' && SECRET_WRITES.has(e.run.operation),
  () => {
    known.clear();
    secretsTouched.set((n) => n + 1);
    void refreshCount();
  },
  60,
);

/** "/shop/payments" → ["/", "/shop", "/shop/payments"] */
export const folderTrail = (path: string): string[] => {
  if (path === '/' || !path) return ['/'];
  const parts = path.slice(1).split('/');
  return ['/', ...parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`)];
};
export const folderName = (path: string) => (path === '/' ? '/' : path.slice(path.lastIndexOf('/') + 1));
/** a folder as kept: `/` or `/a/b`; undefined when it is not one */
export function normFolder(text: string): string | undefined {
  const p = `/${text.trim().replace(/^\/+|\/+$/g, '')}`.replace(/\/+/g, '/');
  if (p === '/') return '/';
  return p
    .slice(1)
    .split('/')
    .every((s) => /^[A-Za-z0-9_.-]+$/.test(s) && s !== '.' && s !== '..') && p.split('/').length <= 9
    ? p
    : undefined;
}
export const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
/** a secret's page */
export const secretHref = (id: string) => `/secrets/s/${id}`;

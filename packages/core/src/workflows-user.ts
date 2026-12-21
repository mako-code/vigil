/**
 * The Workflows user: who a workflow calls Core as when it runs on its own (a schedule, a webhook, an event, Core
 * starting) and an admin set it up. A visible service user named "Workflows", made on first need, never an admin,
 * with Operate on every resource type to begin with. Its permissions are edited in Settings › Users like anyone's,
 * and Core never changes them again. A call it may not make answers 403 with words saying who the workflow ran as and
 * where to give it more (`workflowsHint`).
 *
 * A workflow run by hand runs as the person who pressed Run; one set up by a non-admin runs as that person
 * (resources.ts runnerFor). Only the platform's runs (an admin's save) use this user.
 */
import { RESOURCE_TYPES, type PermissionLevelAndSpecifics, type ResourceType, type User } from '@vigil/shared';
import { core } from './core.ts';
import { recordWrite } from './updates.ts';
import { createUser, getUser, getUserByName, HttpError, SYSTEM_USER, updateStored } from './users.ts';
import { log } from './log.ts';

const WORKFLOWS_USERNAME = 'Workflows';
const KV = 'workflows_user_id';
const DESCRIPTION =
  'Runs workflows an admin set up when a schedule, a webhook, an event or Core starting runs them. Operate on every resource type; give it more here when a workflow needs it.';

/** What a new Workflows user may do: Operate on every resource type. */
const defaultWorkflowsPermissions = (): Partial<Record<ResourceType, PermissionLevelAndSpecifics>> =>
  Object.fromEntries(RESOURCE_TYPES.map((t) => [t, { level: 'Operate', specific: [] }]));

/** A free name for it: Workflows, or Workflows-2… when a person has that name. */
function freeName(): string {
  for (let i = 1; i < 100; i++) {
    const n = i === 1 ? WORKFLOWS_USERNAME : `${WORKFLOWS_USERNAME}-${i}`;
    if (!getUserByName(n)) return n;
  }
  throw new HttpError(500, { code: 'err.workflowsUser.noFreeName' });
}

function workflowsUserId(): string | undefined {
  return core.db.kvGet<string>(KV) ?? undefined;
}

/** The Workflows user, made now if there is none (or the one there was is gone). Never made an admin here. */
export function workflowsUser(): User {
  const id = workflowsUserId();
  const had = id ? getUser(id) : undefined;
  if (had?.service_user) {
    if (!had.enabled) throw new HttpError(403, { code: 'err.workflowsUser.disabled', params: { username: had.username } });
    return had;
  }
  const u = createUser({ username: freeName(), service: true, description: DESCRIPTION });
  const made = updateStored(u.id, (d) => (d.all = defaultWorkflowsPermissions()));
  core.db.kvSet(KV, made.id);
  recordWrite(
    'CreateServiceUser',
    { type: 'System', id: '' },
    SYSTEM_USER,
    `Made the service user ${made.username} for workflows that run on their own: not an admin, Operate on every resource type`,
  );
  log.info(
    `Made the service user ${made.username}: workflows set up by an admin run as it when a schedule, a webhook, an event or a start runs them`,
  );
  return made;
}

const isWorkflowsUser = (u: Pick<User, 'id'>) => !!u.id && u.id === workflowsUserId();

/** A refusal for the Workflows user, with who it is and where to give it more. */
export function workflowsHint(e: HttpError, user: User): HttpError {
  if (e.status !== 403 || !isWorkflowsUser(user)) return e;
  return new HttpError(403, { code: 'err.workflowsUser.ranAs', params: { error: e.message, username: user.username } });
}

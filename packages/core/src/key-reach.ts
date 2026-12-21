/**
 * A limited key never runs what reaches beyond it. An execution that fans
 * out is checked whole, before anything runs, against the key's reach (its where and its access):
 *
 * - syncs (admin-written, they can touch anything) are a Manage key on all resources' only, and so is a workflow with a
 *   script step (code on Core's host, calling as the run's key);
 * - a workflow: every enabled call, its targets pattern or a call for several expanded now (its pattern and tags), a workflow it
 *   starts walked the same way, must be one the key may start on its target, and a checkout's server one the key may
 *   run things on; the first that is not is named;
 * - a call for several (DeployApp { apps }, RunBuild { pattern }): every resource it names or its pattern and tags
 *   pick.
 *
 * What the person could not do either is left to the run (it fails there, as it does for the person); only what the
 * key's limit takes away is refused here. `startExecution` (api.ts) calls this for every execution a limited key
 * starts, so a workflow run on a schedule as its saving key (resources.ts runnerFor) is checked as well.
 */
import type { PermissionLevel, ResourceType, SpecificPermission, User, WorkflowStep } from '@vigil/shared';
import { EXECUTIONS, type ExecutionMeta, matchesPattern, namesMany } from '@vigil/shared';
import { core } from './core.ts';
import { keyRefusal, limitedKey } from './key-scope.ts';
import { can } from './permissions.ts';
import { allResources, findResource } from './resources.ts';
import { getUser } from './users.ts';

const META = EXECUTIONS as Record<string, ExecutionMeta>;
type Spec = { type: string; params: Record<string, unknown> };

/** Executions that apply what an admin wrote, wherever it reaches: a Manage key on all resources runs them. */
const KEY_WHOLE_ONLY = new Set(['ApplyBlueprint', 'SaveToBlueprint']);

/** The resources a call for several picks (its list, or its pattern and tags) among those the person reads. */
function batchTargets(e: Spec, person: User): { type: ResourceType; id: string; name: string }[] {
  const meta = META[e.type];
  if (!namesMany(e.type, e.params) || meta!.target === 'System') return [];
  const type = meta.target;
  const list = e.params[`${meta.key}s`];
  if (Array.isArray(list)) {
    return list
      .map((ref) => findResource(type, String(ref)))
      .filter((r): r is NonNullable<typeof r> => !!r && can(person, { type, id: r.id }, 'View'))
      .map((r) => ({ type, id: r.id, name: r.name }));
  }
  const pattern = String(e.params.pattern ?? '');
  const tags = (Array.isArray(e.params.tags) ? e.params.tags : []).map(String).filter(Boolean);
  const tagIds = tags.map((t) => core.db.get<{ id: string }>('SELECT id FROM tags WHERE id = ? OR name = ?', t, t)?.id ?? t);
  return allResources(type)
    .filter((r) => can(person, { type, id: r.id }, 'View'))
    .filter((r) => (pattern ? matchesPattern(r.name, pattern) : tags.length > 0))
    .filter((r) => tagIds.every((t) => r.tags.includes(t)))
    .map((r) => ({ type, id: r.id, name: r.name }));
}

const words = (e: Spec, name?: string) => `${META[e.type]?.label ?? e.type}${name ? ` ${name}` : ''}`;

/**
 * What in `e` the key may not start (undefined when it may all run): a sentence naming the first thing outside it.
 * `seen` holds the workflows already walked (a circle is the run's own refusal).
 */
function beyond(e: Spec, user: User, person: User, seen: Set<string>): string | undefined {
  const meta = META[e.type];
  if (!meta || e.type === 'Sleep') return undefined;
  if (KEY_WHOLE_ONLY.has(e.type))
    return `${words(e)} applies what an admin wrote, wherever it reaches; it runs on a Manage key on all resources only`;
  if (meta.target === 'System') return undefined; // admin ones are refused by the admin check (a limited key is no admin)
  if (namesMany(e.type, e.params)) {
    const { pattern: _p, [`${meta.key}s`]: _l, ...rest } = e.params;
    for (const t of batchTargets(e, person)) {
      const why = beyond({ type: e.type, params: { ...rest, [meta.key!]: t.id } }, user, person, seen);
      if (why) return why;
    }
    return undefined;
  }
  // several workflows at once (`workflows` or `pattern`): each one it picks, walked as if run alone
  if (e.type === 'RunWorkflow' && !e.params.workflow) {
    const picked = Array.isArray(e.params.workflows)
      ? e.params.workflows.map((x) => findResource('Workflow', String(x))).filter((x) => !!x)
      : allResources('Workflow').filter(
          (w) => can(person, { type: 'Workflow', id: w.id }, 'View') && matchesPattern(w.name, String(e.params.pattern ?? '')),
        );
    for (const w of picked) {
      const why = beyond({ type: 'RunWorkflow', params: { workflow: w!.id } }, user, person, seen);
      if (why) return why;
    }
    return undefined;
  }
  const ref = String(e.params[meta.key ?? ''] ?? '');
  const r = findResource(meta.target, ref);
  if (!r) return undefined; // the run says it is not there
  const target = { type: meta.target, id: r.id };
  // DeployApp { anyway } deploys what the vulnerability policy held up: Write, as its check asks
  const level: PermissionLevel = meta.level ?? (e.type === 'DeployApp' && e.params.anyway ? 'Manage' : 'Operate');
  let specific: SpecificPermission | undefined;
  if (e.type === 'RunSandboxCommand') specific = 'Terminal';
  if (e.type === 'RunAppService' && String(e.params.command ?? '').trim()) specific = 'Terminal';
  const tag = (t: ResourceType) => t.toLowerCase();
  if (!can(user, target, level, specific) && can(person, target, level, specific)) {
    return can(user, target, 'View')
      ? `${words(e, r.name)} needs ${specific ? 'a shell (Manage)' : level === 'Manage' ? 'Manage' : 'more'} on the ${tag(meta.target)} ${r.name}`
      : `${words(e, r.name)} acts on the ${tag(meta.target)} ${r.name}, which is outside it`;
  }
  if (e.type === 'RunWorkflow' && r.type === 'Workflow' && !seen.has(r.id)) {
    seen.add(r.id);
    const steps = (r.config as { steps?: WorkflowStep[] }).steps ?? [];
    const leaves = steps.filter((s) => s.enabled).flatMap((s) => (s.kind === 'parallel' ? s.steps.filter((x) => x.enabled) : [s]));
    for (const [i, s] of leaves.entries()) {
      const where = `${r.name}'s step ${s.name || i + 1}`;
      if (s.kind === 'script')
        return `${where} runs a script, which calls Vigil as the run's key wherever it reaches; it runs on a Manage key on all resources only`;
      if (s.kind === 'checkout') {
        const server = findResource('Server', s.server);
        if (server && !can(user, { type: 'Server', id: server.id }, 'Operate') && can(person, { type: 'Server', id: server.id }, 'Operate'))
          return `${where} runs commands on the server ${server.name}, which is outside it`;
        continue;
      }
      const m = META[s.call];
      const pattern = s.targets && m?.key && m.target !== 'System' ? s.targets : '';
      const why = pattern
        ? allResources(m!.target as ResourceType)
            .filter((t) => can(person, { type: m!.target as ResourceType, id: t.id }, 'View') && matchesPattern(t.name, pattern))
            .map((t) => beyond({ type: s.call, params: { ...s.params, [m!.key!]: t.id } }, user, person, seen))
            .find(Boolean)
        : beyond({ type: s.call, params: s.params ?? {} }, user, person, seen);
      if (why) return `${where} reaches beyond it (${why})`;
    }
  }
  return undefined;
}

/** Refuse, before anything runs, an execution of a limited key that would reach beyond the key. */
export function refuseBeyondKeyReach(name: string, params: Record<string, unknown>, user: User) {
  const ks = limitedKey(user);
  if (!ks || !(KEY_WHOLE_ONLY.has(name) || namesMany(name, params) || name === 'RunWorkflow')) return;
  const person = getUser(user.id) as User | undefined;
  if (!person) return;
  const why = beyond({ type: name, params }, user, person, new Set());
  if (why) throw keyRefusal(ks, why);
}

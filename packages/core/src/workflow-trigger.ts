/**
 * What started a workflow run, when Core started it (a schedule, a webhook, an event, Core starting). It rides with
 * the very params object Core hands to startExecution, never in the params themselves: a caller of the API cannot
 * say a run came from a push, because the params it sends are a new object Core never marked.
 */
export type WorkflowTrigger =
  | { kind: 'manual' }
  | { kind: 'workflow'; run: string }
  | { kind: 'schedule'; index: number; schedule: string }
  | { kind: 'webhook'; provider: string; event: string; branch: string; body: unknown }
  | { kind: 'event'; on: 'deployed' | 'deploy_failed'; target: { type: string; id: string; name: string }; run: string; operation: string }
  | {
      kind: 'event';
      on: 'alert_opened';
      target: { type: string; id: string; name: string };
      alert: { id: string; type: string; level: string };
    }
  | { kind: 'event'; on: 'core_started' };

const marked = new WeakMap<object, WorkflowTrigger>();

/** The params of a run Core starts itself, marked with what started it. */
export function workflowRunParams(
  workflow: string,
  trigger: WorkflowTrigger,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const params = { ...extra, workflow };
  marked.set(params, trigger);
  return params;
}

/** What started the run these params belong to: Core's mark, or nothing (someone asked). */
export const triggerOf = (params: object): WorkflowTrigger | undefined => marked.get(params);

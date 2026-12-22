import type { ResourceType } from './common.ts';
import type { Alert, AlertResult, Run } from './entities.ts';
import type { SystemStats } from './docker.ts';
import type { RunLogEvent, RunEventStep } from './run-log.ts';

/** Public events shared by Core, the browser and the TypeScript client. */
export type VigilEvent =
  /** a run began, moved on or ended, with its logs so far */
  | { type: 'run'; run: Run }
  | RunLogEvent
  | {
      type: 'resource';
      target: { type: ResourceType; id: string };
      state?: string;
      info?: Record<string, unknown>;
      /** what a rename or a meta write changed, so lists update in place */
      meta?: { name?: string; description?: string; tags?: string[]; template?: boolean; updated_at?: number };
      deleted?: boolean;
      created?: boolean;
    }
  | { type: 'action_state'; target: { type: ResourceType; id: string }; busy: Record<string, boolean> }
  | { type: 'server_stats'; server_id: string; stats: SystemStats }
  | { type: 'containers'; server_id: string }
  | { type: 'alert'; alert: Alert | AlertResult }
  | { type: 'docker_event'; server_id: string; event: unknown }
  /** an approval request or a break-glass window changed: a nudge with no content (each client reads what it may see) */
  | { type: 'approval'; id: string };

/**
 * The same as a socket is sent it that asked for runs without output (`{ t: 'runs', output: false }`): a run's steps say
 * how much each printed, `update_log` carries the text, `GetRun` has it whole.
 */
export type LeanVigilEvent = Exclude<VigilEvent, { type: 'run' }> | { type: 'run'; run: Omit<Run, 'logs'>; steps: RunEventStep[] };

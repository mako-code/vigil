/**
 * A workflow as its pages read it: steps in order (a call, a script, a checkout, or a group of them that run at once),
 * its inputs, its schedules and its events (Core's WorkflowConfig, packages/shared/src/resources.ts). Pure: words, what
 * a step reaches, a blank step of a kind, a schedule's next run. No React here.
 */
import { matchesPattern, nextRuns, waitMs, type ResourceType, type WORKFLOW_EVENTS } from '@vigil/shared';
import { store } from '../../lib/store';
import { EXEC_META, kindName } from '../../lib/kinds';
import { seeded } from '../../lib/seeded';
import { cronInZone, zoneOf } from '../../lib/schedule-words';
import { opWords } from '../../lib/format';
import { ALERT_WORDS } from '../../lib/alert-words';
import { stepTime } from '../../components/WorkflowRun';
import { t } from '../../i18n';

/** an execution's meta, as Core gives it (lib/kinds EXEC_META) */
export type Meta = { target: ResourceType | 'System'; key?: string; batch?: boolean; label: string; container?: boolean; admin?: boolean };
export const META = EXEC_META as Record<string, Meta>;

interface StepBase {
  name: string;
  enabled: boolean;
  continue_on_error: boolean;
}
export interface CallStep extends StepBase {
  kind: 'call';
  call: string;
  params: Record<string, any>;
  /** a name pattern: the call runs on every match */
  targets: string;
}
export interface ScriptStep extends StepBase {
  kind: 'script';
  source: string;
  timeout_s: number;
}
export interface CheckoutStep extends StepBase {
  kind: 'checkout';
  server: string;
  git_provider: string;
  git_https: boolean;
  git_account: string;
  repo: string;
  branch: string;
  commit: string;
  path: string;
  commands: string;
}
export type Leaf = CallStep | ScriptStep | CheckoutStep;
export interface Group extends StepBase {
  kind: 'parallel';
  steps: Leaf[];
}
export type Step = Leaf | Group;
export type StepKind = Step['kind'];
export interface Input {
  name: string;
  default: string;
  description: string;
}
export interface Sched {
  format: 'English' | 'Cron';
  schedule: string;
  timezone: string;
  enabled: boolean;
}
export interface Ev {
  on: (typeof WORKFLOW_EVENTS)[number];
  type: string;
  names: string;
  alert_types: string[];
  enabled: boolean;
}
export interface WorkflowConfig {
  inputs: Input[];
  steps: Step[];
  schedules: Sched[];
  schedules_enabled: boolean;
  alert_on_schedule: boolean;
  events: Ev[];
  webhook_enabled: boolean;
  webhook_secret: string;
  alert_on_failure: boolean;
}

export const kindWords = (k: StepKind) =>
  ({
    call: t('workflow.kindCall'),
    script: t('workflow.kindScript'),
    checkout: t('workflow.kindCheckout'),
    parallel: t('workflow.kindParallel'),
  })[k];

export const leavesOf = (steps: Step[]): Leaf[] => steps.flatMap((s) => (s.kind === 'parallel' ? s.steps : [s]));

/** A step in words when it has no name, as Core says it: "Deploy web", "Prune images on web-*", "Checkout owner/repo". */
export function stepWords(s: Step): string {
  if (s.name?.trim()) return seeded(s.name.trim());
  if (s.kind === 'script') return t('workflow.kindScript');
  if (s.kind === 'checkout') return t('workflow.checkoutOf', { repo: s.repo || '…' });
  if (s.kind === 'parallel') return t('workflow.nAtOnce', { n: s.steps.length });
  const m = META[s.call];
  const label = m ? opWords(s.call) : s.call;
  if (s.call === 'Sleep') {
    const v = s.params?.duration_ms;
    const ms = waitMs(v ?? 0);
    return t('workflow.waitFor', { ms: ms === undefined ? String(v) : stepTime(ms) });
  }
  if (s.targets) return t('workflow.onEveryMatch', { what: label, pattern: s.targets });
  const ref = m?.key ? String(s.params?.[m.key] ?? '') : '';
  const name = ref && m && m.target !== 'System' ? (store.find(m.target, ref)?.name ?? ref) : ref;
  return name ? `${label} ${name}` : label;
}

/** The first schedule with words, and its next run. */
export function firstPlan(c: Partial<WorkflowConfig> | undefined) {
  const s = (c?.schedules ?? []).find((x) => x.schedule?.trim());
  return s ? { s, plan: nextRuns(s.format ?? 'English', s.schedule.trim(), zoneOf(s.timezone), 1) } : undefined;
}

/** Its schedule in words, with its zone where that is not the person's own. */
export const planWords = ({ s, plan }: NonNullable<ReturnType<typeof firstPlan>>) =>
  cronInZone(plan.cron!, zoneOf(s.timezone), plan.runs?.[0]?.getTime());

export type Hit = { type: ResourceType; id: string; name: string; state?: string };

/** What a call reaches: the one it names, or those its pattern matches now; a checkout its server. */
export function hitsOf(s: Leaf): Hit[] {
  if (s.kind === 'checkout') {
    const r = s.server ? store.find('Server', s.server) : undefined;
    return r ? [{ type: 'Server', id: r.id, name: r.name, state: r.state }] : [];
  }
  if (s.kind !== 'call') return [];
  const m = META[s.call];
  if (!m || m.target === 'System') return [];
  const it = m.target;
  const pat = s.targets || String(s.params?.pattern ?? '');
  if (pat)
    return pat.includes('${{')
      ? []
      : store
          .lists()
          [it].filter((x) => !x.template && matchesPattern(x.name, pat))
          .map((x) => ({ type: it, id: x.id, name: x.name, state: x.state }));
  const ref = m.key ? String(s.params?.[m.key] ?? '') : '';
  const x = ref ? store.find(it, ref) : undefined;
  return x ? [{ type: it, id: x.id, name: x.name, state: x.state }] : [];
}

/** What its steps that are on reach, each with what is done to it ("Deploy, Restart"). */
export function touchesOf(steps: Step[]): (Hit & { what: string[] })[] {
  const out = new Map<string, Hit & { what: string[] }>();
  for (const s of leavesOf(steps.filter((x) => x.enabled))) {
    if (!s.enabled || s.kind === 'script') continue;
    const label = s.kind === 'checkout' ? t('workflow.kindCheckout') : opWords(s.call);
    for (const h of hitsOf(s)) {
      const it = out.get(h.id) ?? { ...h, what: [] };
      if (!it.what.includes(label)) it.what.push(label);
      out.set(h.id, it);
    }
  }
  return [...out.values()];
}

/** An event in words: "a deploy failed (App, web-*)". */
export function eventWords(e: Pick<Ev, 'on' | 'type' | 'names' | 'alert_types'>): string {
  const what = {
    deployed: t('workflow.evDeployed'),
    deploy_failed: t('workflow.evDeployFailed'),
    alert_opened: t('workflow.evAlertOpened'),
    core_started: t('workflow.evCoreStarted'),
  }[e.on];
  const scope = [e.type ? kindName(e.type) : '', e.names, ...(e.on === 'alert_opened' ? e.alert_types.map((a) => ALERT_WORDS[a] ?? a) : [])]
    .filter(Boolean)
    .join(', ');
  return scope ? `${what} (${scope})` : what;
}

/** What a script starts with: how to call Vigil, then a loop over the apps. */
export const STARTER = `// vigil.read, vigil.write and vigil.execute call Vigil; vigil.executeAndWait starts one and waits for its run.
// inputs holds this run's inputs, trigger says what started it; YAML reads and writes YAML; log prints.
const stacks = await vigil.read('ListApps', {});
for (const s of stacks) log(\`\${s.name}: \${s.state}\`);
`;

/**
 * A new step of a kind, as Add a call, a script, a checkout or a group makes it: every field Core keeps, in the order
 * Core gives them back (its schema's), so the saved record reads the same as the draft that was saved.
 */
export function blank(kind: 'call'): CallStep;
export function blank(kind: StepKind): Step;
export function blank(kind: StepKind): Step {
  const base = { name: '', enabled: true, continue_on_error: false };
  if (kind === 'call') return { kind, ...base, call: 'Sleep', params: { duration_ms: 1000 }, targets: '' };
  if (kind === 'script') return { kind, ...base, source: STARTER, timeout_s: 3600 };
  if (kind === 'checkout')
    return {
      kind,
      ...base,
      server: '',
      git_provider: 'github.com',
      git_https: true,
      git_account: '',
      repo: '',
      branch: 'main',
      commit: '',
      path: '',
      commands: '',
    };
  return { kind: 'parallel', ...base, steps: [blank('call'), blank('call')] };
}

/** a webhook's addresses: a push to main, or to any branch */
export const hookVerbs = () => [
  { verb: 'main', label: t('workflow.runOnPushToMain') },
  { verb: '__ANY__', label: t('workflow.runOnAnyPush') },
];

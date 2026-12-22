/**
 * Starting a run and following it to its end, the same way everywhere:
 *
 *   <ExecButton name="DeployApp" params={{ app: id }} label={t('…')} variant="default" />
 *       Etro's Button, not drawn for someone who may not run it (who may act hides, never disables); its edge laps a
 *       line while the run works and seals done or failed when it ends. A run that fails says so in a toast too (the
 *       failing step's words) that stays until it is read or the same run goes through, with "Open logs" when an app's
 *       deploy failed because its container kept stopping; a cancelled one quietly; one that waits for approval says
 *       Requested.
 *   const run = useRunOn();  run(name, params)   the same for a button that also does other things (a menu item)
 *   waitForRun(id)           resolves when a run ends well, rejects with the failing step's words
 */
import { useState, type ReactNode } from 'react';
import { errorLine } from '@vigil/shared';
import { Button, type ButtonProps } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import { execute, errorText, read, ApprovalWaits, type ExecParams, type ExecuteName } from '../lib/api';
import { failed, succeeded } from '../lib/outcome';
import { go } from '../lib/router';
import { hrefOf } from '../lib/paths';
import { deployCrashed } from '../lib/crashed';
import { useLacksExecute } from '../lib/access';
import { store, type UpdateItem } from '../lib/store';
import { opWords, stageWords } from '../lib/format';
import { Why } from './why';
import { t, tk } from '../i18n';

/**
 * Why a finished run failed, in its own words: the last line its failing step printed (Core's "ux1 is not
 * connected: …"), else that step's name.
 */
export function failedWhy(u: Pick<UpdateItem, 'logs'>): string {
  const failed = u.logs.find((l) => !l.success);
  if (!failed) return t('parts.itFailed');
  // Core's own words (a refusal it kept the code of) in the reader's language
  const coded = u.logs.find((l) => !l.success && l.code);
  if (coded) return tk(coded.code!, coded.params, errorLine(coded.stderr) ?? coded.stderr);
  const said = errorLine(failed.stderr) ?? errorLine(failed.stdout);
  return said ? (said.length > 240 ? `${said.slice(0, 239)}…` : said) : t('parts.stageFailed', { stage: stageWords(failed.stage) });
}

/** A run someone cancelled: `waitForRun` rejects with it, and nothing says "failed" about it. */
class RunCancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'RunCancelled';
  }
}
export const isCancelled = (e: unknown) => e instanceof RunCancelled;

/** A run that failed: `waitForRun` rejects with it, in the failing step's words. */
class RunFailed extends Error {
  run: UpdateItem;
  constructor(run: UpdateItem) {
    super(failedWhy(run));
    this.name = 'RunFailed';
    this.run = run;
  }
}

/** The app whose deploy failed because its container kept stopping, when `e` says so: its log has the reason. */
const crashedApp = (e: unknown): string | undefined =>
  e instanceof RunFailed && e.run.target.type === 'App' && deployCrashed(e.run) ? e.run.target.id : undefined;

/** Whether the person may read an app's logs (its own permission, or its server's). */
export const mayReadLogs = (app: string): Promise<boolean> =>
  read('GetApp', { app }).then(
    (a) => !!a.permission?.specific?.includes('Logs'),
    () => false,
  );
export const logsHref = (app: string) => `${hrefOf('App', app)}?tab=logs`;

/** the same run on the same target: one that goes through takes away the failure an earlier try left (lib/run's key) */
const keyOf = (op: string, params?: unknown) => `run:${op}:${JSON.stringify(params ?? null)}`;

/** Says that a run did not start, in Core's words: a failure, so it stays until it is read. */
export function runStartToast(op: string, params: unknown, e: unknown, name?: string) {
  failed(keyOf(op, params), { title: t('app.opwordsVDidnTStart', { opWords: opWords(op), name: name || 'none' }), body: errorText(e) });
}
/** A run went through: the failure an earlier try of it left goes. */
export const runWentWell = (op: string, params: unknown) => succeeded(keyOf(op, params));

/**
 * Says how a run that did not go well ended: "Deploy failed" with the failing step's words, which stays until it is
 * read, or "Deploy cancelled". `params`: the run's own, so the next one that goes well takes the failure away.
 */
export function runEndToast(op: string, e: unknown, params?: unknown) {
  if (isCancelled(e)) return void toast.info(t('parts.opwordsCancelled', { opWords: opWords(op) }));
  const say = (action?: { label: string; onClick: () => void }) =>
    failed(keyOf(op, params), { title: t('parts.opwordsFailed', { opWords: opWords(op) }), body: errorText(e), action });
  const app = crashedApp(e);
  if (!app) return say();
  void mayReadLogs(app).then((may) => say(may ? { label: t('parts.openLogs'), onClick: () => void go(logsHref(app)) } : undefined));
}

/** Resolves when the run finishes well, rejects with the failing step's words when it does not. */
export async function waitForRun(id: string): Promise<UpdateItem> {
  const run = await store.finished(id);
  if (run.success) return run;
  if (run.cancelled) throw new RunCancelled();
  throw new RunFailed(run);
}

type Phase = { working: boolean; seal: 'done' | 'failed' | null; said?: string };

/** Start a run and follow it: answers the phase a button shows (working, then sealed done or failed). */
export function useRunOn() {
  const [phase, setPhase] = useState<Phase>({ working: false, seal: null });
  const run = async <N extends ExecuteName>(name: N, params: ExecParams<N>, onStarted?: (u: UpdateItem) => void) => {
    setPhase({ working: true, seal: null });
    let u: UpdateItem;
    try {
      u = await execute(name, params);
    } catch (e) {
      // approvals: asked for, not run (the app has said so, with a way to the request)
      if (e instanceof ApprovalWaits) return setPhase({ working: false, seal: 'done', said: t('approvals.requested') });
      runStartToast(name, params, e);
      return setPhase({ working: false, seal: 'failed' });
    }
    onStarted?.(u);
    try {
      const completed = await waitForRun(u.id);
      runWentWell(name, params);
      setPhase({ working: false, seal: 'done' });
      return completed;
    } catch (e) {
      // a run that failed says so where the person looks, as well as on the button; a cancelled one is no failure
      runEndToast(name, e, params);
      setPhase({ working: false, seal: isCancelled(e) ? null : 'failed' });
    }
  };
  return { run, phase, clear: () => setPhase({ working: false, seal: null }) };
}

/**
 * The button that starts a run. Not drawn for someone who may not run it; unavailable for another reason now (a deploy
 * under way, a thing that is not running), it stays focusable, marked aria-disabled with its press blocked, and says
 * `why` on hover and keyboard focus (components/why.tsx).
 */
export function ExecButton<N extends ExecuteName>(p: {
  name: N;
  params: ExecParams<N>;
  label: ReactNode;
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  icon?: ReactNode;
  className?: string;
  /** unavailable just now (aria-disabled: it keeps its place in the tab order) */
  disabled?: boolean;
  /** why it is unavailable when it is: said on hover and keyboard focus */
  why?: string;
  /** the run is under way already (the store's busy flag) */
  busy?: boolean;
  /** asked first (Stop asks) */
  confirm?: () => Promise<boolean> | boolean;
  onStarted?: (u: UpdateItem) => void;
  onSuccess?: (u: UpdateItem) => void;
}) {
  const lacks = useLacksExecute();
  const { run, phase } = useRunOn();
  if (lacks(p.name, p.params)) return null;
  return (
    <Why why={p.disabled ? p.why : undefined}>
      <Button
        variant={p.variant ?? 'outline'}
        size={p.size ?? 'sm'}
        className={p.className}
        disabled={p.disabled}
        focusableWhenDisabled
        working={phase.working || p.busy}
        seal={phase.seal}
        aria-busy={phase.working || p.busy || undefined}
        onClick={async () => {
          if (p.disabled) return;
          if (p.confirm && !(await p.confirm())) return;
          void run(p.name, p.params, p.onStarted).then((completed) => {
            if (completed) p.onSuccess?.(completed);
          });
        }}
      >
        {p.icon}
        {phase.said ?? p.label}
      </Button>
    </Why>
  );
}

/**
 * "Saved. Redeploy to apply.": a save of a deployment's or an app's settings that only take effect on its next
 * deploy (its image, ports, environment, compose file…) is remembered here, per resource, with the deploy it was
 * made after, until the resource deploys again (its last_deployed_at moves on; Core's own clock, so a browser clock
 * that differs changes nothing). Settings that act at once (alerts, links, polling, webhooks, checks, when it
 * deploys) never raise it. Kept in this browser only: it is a hint, Core keeps what is deployed. The compose file of an
 * app written in Vigil needs none: Core has both texts, so its page compares them for everyone (pages/app/release.ts).
 */
import { signal } from './signal';

const KEY = 'vigil:redeploy';
const load = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
};
const marks = signal<Record<string, number>>(load());

/** what an app uses without being deployed again, and its compose file, which is compared with the deployed one */
const LIVE = new Set([
  'compose',
  'links',
  'alerts_on',
  'check_updates',
  'auto_update',
  'auto_update_delay_minutes',
  'auto_update_windows',
  'auto_update_scope',
  'auto_update_except',
  'webhook_enabled',
  'webhook_secret',
  'push_always_deploys',
  'follow_tags',
  'follow_prereleases',
  'verify_s',
  'health_url',
  'health_expect',
  'rollback_on_failure',
  'checks',
  'deploy_on',
]);

/** whether a save of these changes waits for the next deploy */
const waitsForDeploy = (changes: Record<string, unknown>) => Object.keys(changes).some((k) => !LIVE.has(k));

function markSaved(id: string, deployedAt: number) {
  const kept = Object.fromEntries(Object.entries({ ...marks(), [id]: deployedAt }).slice(-100));
  marks.set(kept);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {}
}

/** saved since its last deploy (one it has had: a resource never deployed has nothing to apply yet) */
export const savedSinceDeploy = (id: string, lastDeployedAt?: number) => !!lastDeployedAt && marks()[id] === lastDeployedAt;

/** a page's save, marking the resource when what changed waits for the next deploy */
export function saveMarking(
  id: () => string,
  deployedAt: () => number | undefined,
  save: (c: Record<string, unknown>) => Promise<unknown>,
) {
  return async (c: Record<string, unknown>) => {
    const r = await save(c);
    const at = deployedAt();
    if (at && waitsForDeploy(c)) markSaved(id(), at);
    return r;
  };
}

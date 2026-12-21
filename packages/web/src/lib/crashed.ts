/** A container that stopped with an error, or keeps being restarted, as Docker lists it ("Exited (1) 5 seconds ago"). */
export const containerCrashed = (c: { state?: string; status?: string } | null | undefined): boolean =>
  c?.state === 'restarting' || (c?.state === 'exited' && /^Exited \([1-9]/.test(c.status ?? ''));

/**
 * Whether a deploy failed because something it started kept stopping: Verify saw a container restart or exit with an
 * error (Core's own rule, core/src/modules/deploy-safety.ts). Its log then says why, unless the run put an earlier
 * release back in its place. Pure.
 */
export function deployCrashed(u: { logs: { stage: string; success: boolean; stderr?: string }[]; other_data?: string }): boolean {
  try {
    if (JSON.parse(u.other_data ?? '{}').rolled_back?.ok) return false;
  } catch {
    // no more is known of the run than its log
  }
  return u.logs.some((l) => l.stage === 'Verify' && !l.success && /\bis restarting\b|\bexited with code [1-9]/.test(l.stderr ?? ''));
}

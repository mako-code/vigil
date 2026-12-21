/**
 * How many check probes Core starts per server each second. A check that is due when its server's
 * budget for this second is spent waits for the next second (it is not skipped), so a resource's twenty checks, or
 * many resources' checks on one server, reach it at a pace it and the database can keep. Pure (no Core state), so it
 * is tested on its own.
 */
export const PROBES_PER_SERVER_S = 10;

export class ProbeBudget {
  private second = -1;
  private used = new Map<string, number>();
  readonly perSecond: number;
  constructor(perSecond = PROBES_PER_SERVER_S) {
    this.perSecond = perSecond;
  }
  /** Take one probe for a server now; false when this second's are spent. */
  take(server: string, now = Date.now()): boolean {
    const s = Math.floor(now / 1000);
    if (s !== this.second) {
      this.second = s;
      this.used.clear();
    }
    const n = this.used.get(server) ?? 0;
    if (n >= this.perSecond) return false;
    this.used.set(server, n + 1);
    return true;
  }
}

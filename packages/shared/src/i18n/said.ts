/**
 * Vigil's own English kept with a record, said again by its code: what an uptime probe wrote (`probe.ts` errorWords and
 * its failures, stored in check results and a CheckFailing alert's data) is a fixed set of sentences, so the reader's
 * language can say it from the code these give (`coreText(code, params, locale)` in Core, `tk` in the UI). A text that
 * is none of them (a server's own words, an older record) gives undefined: it is shown as it was written. Pure.
 */
import type { Coded } from './core.ts';

const PROBE: [RegExp, string, (m: RegExpExecArray) => Record<string, unknown>][] = [
  [/^Connection refused$/, 'alert.probe.refused', () => ({})],
  [/^No answer in (\d+) s$/, 'alert.probe.noAnswerIn', (m) => ({ s: Number(m[1]) })],
  [/^The connection was closed before an answer$/, 'alert.probe.closed', () => ({})],
  [/^The name is not in DNS$/, 'alert.probe.noDns', () => ({})],
  [/^The address cannot be reached$/, 'alert.probe.unreachable', () => ({})],
  [/^The certificate has expired$/, 'alert.probe.certExpired', () => ({})],
  [/^The certificate is self-signed$/, 'alert.probe.certSelfSigned', () => ({})],
  [/^The certificate is for another name$/, 'alert.probe.certOtherName', () => ({})],
  [/^No host to connect to$/, 'alert.probe.noHost', () => ({})],
  [/^No port to connect to \(1 to 65535\)$/, 'alert.probe.noPort', () => ({})],
  [/^Not a URL$/, 'alert.probe.notUrl', () => ({})],
  [/^Only http and https URLs are probed$/, 'alert.probe.onlyHttp', () => ({})],
  [/^Answered (\d+), expected (.+)$/, 'alert.probe.answered', (m) => ({ code: m[1], expect: m[2] })],
  [/^The page (?:contains|holds) "(.*)"$/s, 'alert.probe.pageHolds', (m) => ({ keyword: m[1] })],
  [/^"(.*)" is not on the page$/s, 'alert.probe.notOnPage', (m) => ({ keyword: m[1] })],
  [/^Its server is not connected$/, 'alert.probe.serverNotConnected', () => ({})],
  [/^Not probed: (.*)$/s, 'alert.probe.notProbed', (m) => ({ why: m[1] })],
];

/** a probe's error by its code, or undefined for words that are not a probe's own */
export function probeSaid(error: unknown): Coded | undefined {
  const s = String(error ?? '').trim();
  for (const [re, code, params] of PROBE) {
    const m = re.exec(s);
    if (m) return { code, params: params(m) };
  }
  return undefined;
}

/**
 * What came of a GitHub App delivery, as Core keeps it (modules/github-app.ts `receive`, `routeEvent`,
 * `applyInstallationEvent`): one of a fixed set of sentences. A delivery that reached apps keeps a line per app in its
 * `triggered` list, each with a code of its own; this reads the sentence of the delivery as a whole.
 */
const DELIVERY: [RegExp, string, (m: RegExpExecArray) => Record<string, unknown>][] = [
  [/^Received$/, 'gh.delivery.received', () => ({})],
  [/^Pong: GitHub reaches Vigil$/, 'gh.delivery.pong', () => ({})],
  [/^Nothing to do for an unnamed event$/, 'gh.delivery.nothingToDoUnnamed', () => ({})],
  [/^Nothing to do for (.+)$/s, 'gh.delivery.nothingToDo', (m) => ({ event: m[1] })],
  [/^Failed: (.*)$/s, 'gh.delivery.failed', (m) => ({ why: m[1] })],
  [/^No repository in the (.+)$/s, 'gh.delivery.noRepo', (m) => ({ event: m[1] })],
  [/^Nothing in Vigil deploys (.+)$/s, 'gh.delivery.nothingDeploys', (m) => ({ repo: m[1] })],
  [/^Removed from (.+)$/s, 'gh.delivery.removed', (m) => ({ who: m[1] })],
  [/^Installed on (.+)$/s, 'gh.delivery.installed', (m) => ({ who: m[1] })],
  [/^Suspended on (.+)$/s, 'gh.delivery.suspended', (m) => ({ who: m[1] })],
  [/^Resumed on (.+)$/s, 'gh.delivery.resumed', (m) => ({ who: m[1] })],
  [/^(.+) accepted the app's new permissions$/s, 'gh.delivery.newPermissions', (m) => ({ who: m[1] })],
  [/^Repositories changed on (.+)$/s, 'gh.delivery.reposChanged', (m) => ({ who: m[1] })],
  [/^Installation (\S+) on (.+)$/s, 'gh.delivery.installation', (m) => ({ action: m[1], who: m[2] })],
  [
    /^(.+): (\d+) added, (\d+) removed( \(all repositories\))?$/s,
    'gh.delivery.reposCounted',
    (m) => ({ who: m[1], added: m[2], removed: m[3], all: m[4] ? 'yes' : 'no' }),
  ],
];

/** a delivery's outcome by its code, or undefined for words that are not one of the delivery's own sentences */
export function deliverySaid(outcome: unknown): Coded | undefined {
  const s = String(outcome ?? '').trim();
  for (const [re, code, params] of DELIVERY) {
    const m = re.exec(s);
    if (m) return { code, params: params(m) };
  }
  return undefined;
}

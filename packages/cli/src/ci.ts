/**
 * The CLI in CI: what a waited-for run comes to (its result, its exit status), and how it is told to GitHub Actions
 * (the step's outputs, the job summary). Pure, so the tests read them without a Core.
 *
 * Exit status: 0 the run succeeded; 1 it failed (or the call was refused); 2 it is pending: still running when
 * --timeout ended (it carries on in Vigil), or held up by the vulnerability policy until someone with Manage deploys
 * it anyway.
 */

export type RunStatus = 'success' | 'failure' | 'timeout' | 'held' | 'started';

export interface RunResult {
  run_id: string;
  operation: string;
  target: { type: string; name: string };
  status: RunStatus;
  success: boolean;
  /** the run's page in Vigil */
  url: string;
  duration_ms?: number;
  /** the commit it deployed (a git app), and the ref and images it was given */
  commit?: string;
  ref?: { kind: string; name: string };
  images?: Record<string, string>;
  /** an image app's image as it now runs */
  image?: string;
  /** the app's address (the resource's first link), for a GitHub Deployment's environment URL */
  app_url?: string;
  /** the stage that failed */
  failed_at?: string;
}

export const exitCodeOf = (s: RunStatus): number => (s === 'success' || s === 'started' ? 0 : s === 'timeout' || s === 'held' ? 2 : 1);

/** `90`, `90s`, `10m`, `1h`, `1h30m` as milliseconds; undefined for anything else. */
export function parseDuration(text: string): number | undefined {
  const t = String(text).trim();
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || !t || (!m[1] && !m[2] && !m[3])) return undefined;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** A duration in words for people: "48 s", "3 min 12 s". */
export function durationWords(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

const STATUS_WORD: Record<RunStatus, string> = {
  success: 'succeeded',
  failure: 'failed',
  timeout: 'still running when the wait ended',
  held: 'held up by the vulnerability policy',
  started: 'started',
};

/** Text from Vigil in a Markdown table cell: one line, no HTML, no table or link syntax of its own. */
const cell = (t: unknown) =>
  String(t ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/([|\\[\]`*_])/g, '\\$1')
    .slice(0, 300);

/** The job summary GitHub shows on the run's page: the result, the duration and a link to Vigil's run. */
export function summaryMarkdown(r: RunResult): string {
  const rows: [string, string][] = [
    ['Result', `**${STATUS_WORD[r.status]}**${r.failed_at ? ` at ${cell(r.failed_at)}` : ''}`],
    ['Target', `${cell(r.target.type)} ${cell(r.target.name)}`],
  ];
  if (r.duration_ms !== undefined) rows.push(['Duration', durationWords(r.duration_ms)]);
  if (r.commit) rows.push(['Commit', `\`${cell(r.commit.slice(0, 12))}\``]);
  if (r.image) rows.push(['Image', `\`${cell(r.image)}\``]);
  for (const [svc, img] of Object.entries(r.images ?? {})) rows.push([`Image of ${cell(svc)}`, `\`${cell(img)}\``]);
  if (/^https?:\/\//.test(r.app_url ?? '')) rows.push(['App', cell(r.app_url)]);
  if (/^https?:\/\//.test(r.url)) rows.push(['Run in Vigil', `[${cell(r.run_id)}](${encodeURI(r.url)})`]);
  return [
    `### Vigil: ${cell(r.operation)} ${cell(r.target.name)} ${STATUS_WORD[r.status]}`,
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '',
  ].join('\n');
}

/** The step's outputs, as lines for $GITHUB_OUTPUT (each value on one line). */
export function githubOutputs(r: RunResult): string {
  const one = (v: unknown) => String(v ?? '').replace(/[\r\n]+/g, ' ');
  return `update-id=${one(r.run_id)}\nstatus=${one(r.status)}\nurl=${one(r.url)}\napp-url=${one(r.app_url)}\n`;
}

/**
 * The CLI's sync commands, on files on this machine: `vigil validate` (offline: the reader and the schema bundled in
 * the CLI, no Core), `vigil plan` (Core's PlanBlueprintFiles: what applying them would change), and the output
 * for people (`file:line:col  words`), for GitHub Actions (`::error file=…,line=…,col=…::words` annotations and a
 * Markdown summary) and for scripts (`--json`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { isSyncFile, problemText, readSyncFiles, type SyncFile, type SyncProblem } from '@vigil/shared/sync-format';

/** The files under some paths (folders walked for .yaml, .yml and .json), and which were found by walking. */
export function collectFiles(paths: string[], cwd = process.cwd()): { files: SyncFile[]; walked: Set<string>; missing: string[] } {
  const files: SyncFile[] = [];
  const walked = new Set<string>();
  const missing: string[] = [];
  const rel = (p: string) => relative(cwd, p) || p;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir).sort()) {
      if (e === '.git' || e === 'node_modules') continue;
      const full = join(dir, e);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (isSyncFile(e)) {
        files.push({ path: rel(full), contents: readFileSync(full, 'utf8') });
        walked.add(rel(full));
      }
    }
  };
  for (const p of paths) {
    const full = isAbsolute(p) ? p : join(cwd, p);
    if (!existsSync(full)) {
      missing.push(p);
      continue;
    }
    if (statSync(full).isDirectory()) walk(full);
    else files.push({ path: rel(full), contents: readFileSync(full, 'utf8') });
  }
  return { files, walked, missing };
}

/** Offline: syntax, the schema (unknown keys are errors here), references between the files. */
export function validate(files: SyncFile[], walked: Set<string>): { problems: SyncProblem[]; declares: number; files: number } {
  const r = readSyncFiles(files, { unknownKeys: 'error', walked: (p) => walked.has(p) });
  // A file with an invalid kind can produce diagnostics without contributing a declaration.
  const counted = new Set(r.files.map((file) => file.path));
  for (const problem of r.problems) counted.add(problem.file);
  return {
    problems: r.problems,
    declares: r.resources.length + new Set(r.secrets.map((v) => `${v.path}/${v.name}`)).size + r.roles.length + r.groups.length,
    files: counted.size,
  };
}

/** `%`, CR and LF escaped as GitHub's workflow commands want them */
const ghData = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const ghProp = (s: string) => ghData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
/** One problem as a GitHub Actions annotation. */
export function githubAnnotation(
  p: { level: string; file: string; line?: number; col?: number; text?: string } & Partial<SyncProblem>,
): string {
  const words = (p.text ?? problemText(p as SyncProblem)).replace(/^\S+:\d+:\d+ {2}|^\S+ {2}/, '');
  const props = [`file=${ghProp(p.file)}`, ...(p.line ? [`line=${p.line}`] : []), ...(p.col ? [`col=${p.col}`] : [])].join(',');
  return `::${p.level === 'error' ? 'error' : 'warning'} ${props}::${ghData(words)}`;
}

export interface PlanAnswer {
  blueprint: string;
  ok: boolean;
  changes: number;
  problems: (SyncProblem & { text: string })[];
  resource_changes: Diff[];
  secret_changes: Diff[];
  group_changes: Diff[];
  deploys: { type: string; name: string; reason: string; after: string[] }[];
  unmanaged: { resources?: number; secrets?: number; user_groups?: number };
}
interface Diff {
  target: { type: string; id: string };
  name: string;
  kind: 'Create' | 'Update' | 'Delete';
  log: string;
  changes?: string[];
  file?: string;
  line?: number;
}
const SIGN = { Create: '+', Update: '~', Delete: '-' } as const;
const all = (p: PlanAnswer) => [...p.resource_changes, ...p.secret_changes, ...p.group_changes];

/** A plan for people: each change on a line, what changes in it, the deploys after, problems. */
export function planText(p: PlanAnswer): string {
  const out: string[] = [];
  for (const d of all(p)) {
    const at = d.file ? `  (${d.file}${d.line ? `:${d.line}` : ''})` : '';
    out.push(
      `${SIGN[d.kind]} ${d.target.type} ${d.name}${d.changes?.length ? `: ${d.changes.map((c) => c.replace(/^config\./, '')).join(', ')}` : ''}${at}`,
    );
  }
  for (const d of p.deploys)
    out.push(`> deploy ${d.type.toLowerCase()} ${d.name}: ${d.reason}${d.after.length ? ` (after ${d.after.join(', ')})` : ''}`);
  for (const x of p.problems) out.push(`${x.level === 'error' ? 'error' : 'warning'}: ${x.text}`);
  const n = all(p).length;
  out.push(
    !p.ok
      ? `The files have errors: nothing would be applied.`
      : n || p.deploys.length
        ? `${n} change${n === 1 ? '' : 's'}${p.deploys.length ? `, ${p.deploys.length} to deploy` : ''} for the blueprint ${p.blueprint}.`
        : `No changes: the blueprint ${p.blueprint} matches these files.`,
  );
  return out.join('\n');
}

/** The same as Markdown, for a pull request's comment or a job summary (one marker line, so it is found and updated). */
const PLAN_MARK = '<!-- vigil-blueprint-plan -->';
export function planMarkdown(p: PlanAnswer): string {
  const n = all(p).length;
  const head = !p.ok
    ? `### Vigil plan for the blueprint \`${p.blueprint}\`: errors`
    : n || p.deploys.length
      ? `### Vigil plan for the blueprint \`${p.blueprint}\`: ${n} change${n === 1 ? '' : 's'}${p.deploys.length ? `, ${p.deploys.length} to deploy` : ''}`
      : `### Vigil plan for the blueprint \`${p.blueprint}\`: no changes`;
  const out = [PLAN_MARK, head, ''];
  const errors = p.problems.filter((x) => x.level === 'error');
  const warnings = p.problems.filter((x) => x.level !== 'error');
  if (errors.length)
    out.push(
      '**Errors** (nothing is applied until they are fixed):',
      '',
      ...errors.map((x) => `- \`${x.text.split('  ')[0]}\` ${x.text.split('  ').slice(1).join('  ')}`),
      '',
    );
  if (warnings.length)
    out.push('**Warnings:**', '', ...warnings.map((x) => `- \`${x.text.split('  ')[0]}\` ${x.text.split('  ').slice(1).join('  ')}`), '');
  if (n) {
    out.push('| | Kind | Name | What changes | Where |', '|---|---|---|---|---|');
    for (const d of all(p))
      out.push(
        `| ${SIGN[d.kind]} | ${d.target.type} | ${md(d.name)} | ${d.kind === 'Update' ? (d.changes ?? []).map((c) => `\`${c.replace(/^config\./, '')}\``).join(', ') : d.kind === 'Create' ? 'new' : 'removed'} | ${d.file ? `\`${md(d.file)}${d.line ? `:${d.line}` : ''}\`` : ''} |`,
      );
    out.push('');
    const diffs = all(p).filter((d) => d.kind === 'Update' && d.log);
    if (diffs.length) {
      out.push('<details><summary>Diffs</summary>', '');
      for (const d of diffs) out.push(`**${d.target.type} ${md(d.name)}**`, '', '```diff', d.log.replace(/```/g, "'''"), '```', '');
      out.push('</details>', '');
    }
  }
  if (p.deploys.length)
    out.push('**Deploys after the changes:**', '', ...p.deploys.map((d) => `- ${d.type} ${md(d.name)}: ${d.reason}`), '');
  return out.join('\n');
}
const md = (s: string) => s.replace(/[|<>`]/g, (c) => `\\${c}`);

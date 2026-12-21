/**
 * A blueprint as its pages read it: where its files come from (written here, a git repo, files on Core), what its plan
 * holds (Core's BlueprintInfo: the changes an apply would make, the deploys after them, the problems in its files) and
 * what its files declare. Pure: words and counts, no React.
 */
import type { BlueprintConfig, BlueprintInfo, SyncDiff } from '@vigil/shared';
import type { HookVerb } from '../../components/RunParts';
import { t } from '../../i18n';

export type { BlueprintConfig };
/** one change of the plan: what it is, on what, and the documents before and after */
export type Change = SyncDiff;
/** what is wrong in the files, at file:line:col, as a coded message */
export type Problem = NonNullable<BlueprintInfo['problems']>[number];
/** the plan as Core sends it (a field it has nothing for may be missing) */
export type Plan = Partial<BlueprintInfo>;

export type Source = 'ui' | 'git' | 'host';
export const sourceOf = (c: Partial<Pick<BlueprintConfig, 'files_on_host' | 'repo'>>): Source =>
  c.files_on_host ? 'host' : c.repo ? 'git' : 'ui';

/** where the files are, in a few words: YAML in Vigil, the first path on Core, or the repo at its branch */
export function sourceWords(c: Partial<BlueprintConfig>): string {
  const s = sourceOf(c);
  if (s === 'ui') return t('blueprint.writtenHere');
  if (s === 'host') return c.paths?.[0] ?? t('blueprint.filesOnCore');
  return `${c.repo || t('blueprint.aLinkedRepo')}${c.branch ? ` @ ${c.branch}` : ''}`;
}

/** file:line:col, as far as it is known */
export const placeOf = (x: { file?: string; line?: number; col?: number }) =>
  x.file ? `${x.file}${x.line ? `:${x.line}${x.col ? `:${x.col}` : ''}` : ''}` : '';

/** how many things wait for an apply: the changes, and the deploys after them */
export const pendingOf = (p: Plan) =>
  (p.resource_changes?.length ?? 0) + (p.secret_changes?.length ?? 0) + (p.group_changes?.length ?? 0) + (p.pending_deploy?.to_deploy ?? 0);

/** what a push does at each of its webhook's addresses */
export const hookVerbs = (): HookVerb[] => [
  { verb: 'refresh', label: t('blueprint.checkOnPush') },
  { verb: 'apply', label: t('blueprint.executeOnPush') },
];

export const lineCount = (text: string | undefined) => (text ?? '').split('\n').length;

/** the kinds a file declares most, each with what it is (`kind: App`) */
export const FORMAT = (): [string, string][] => [
  ['App', t('blueprint.formatApp')],
  ['Build', t('blueprint.formatBuild')],
  ['Workflow', t('workflow.formatWorkflow')],
  ['NotificationChannel', t('blueprint.formatNotificationChannel')],
  ['Secret', t('blueprint.formatSecret')], // i18n-ignore: code (a kind)
  ['UserGroup', t('blueprint.formatUserGroup')],
  ['Role', t('blueprint.formatRole')], // i18n-ignore: code (a kind)
];

/** the kinds a text declares, each with how many documents of it (only the kinds it has) */
export const declares = (text: string): [string, number][] =>
  FORMAT()
    .map(([k]) => [k, (text.match(new RegExp(`^kind:\\s*${k}\\s*$`, 'gm')) ?? []).length] as [string, number])
    .filter(([, n]) => n);

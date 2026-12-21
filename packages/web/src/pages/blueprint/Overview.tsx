/**
 * A blueprint at a glance, the work beside what it is:
 *   main   what is wrong (only when something is), then its plan (blueprint/Plan): what an apply would change
 *   side   how it works (where its files are, what it manages, what starts it), its webhook, its last runs
 */
import type { UpdateItem } from '../../lib/store';
import { ago, dateTime } from '../../lib/format';
import { ALERT_WORDS } from '../../lib/alert-words';
import { Columns, Facts, Section } from '../../components/page';
import { ChangeLink, Problems } from '../../components/AutomateKit';
import { HookCard, LastRuns } from '../../components/RunParts';
import { Pending } from './Plan';
import { hookVerbs, sourceOf, sourceWords, type BlueprintConfig, type Plan } from './model';
import { t } from '../../i18n';

/** how it works: where its files are, what it manages, what it does with what they leave out, Commit, what starts it */
function About({ c, info, onTab }: { c: BlueprintConfig; info: Plan; onTab: (it: string) => void }) {
  const manages =
    [
      c.manage_resources && t('blueprint.manageResources'),
      c.include_secrets && t('blueprint.manageSecrets'),
      c.manage_user_groups && t('blueprint.manageGroupsAndRoles'),
    ]
      .filter(Boolean)
      .join(', ') || t('blueprint.manageNothing');
  const paths = sourceOf(c) !== 'ui' && c.paths?.length ? ` · ${c.paths.join(', ')}` : '';
  return (
    <Section title={t('blueprint.howItSyncs')} actions={<ChangeLink tab="settings" onTab={onTab} />}>
      {/* labels and values share the width (a long label wraps, never squeezes its value to a few letters a line) */}
      <Facts
        className="grid-cols-[minmax(6rem,2fr)_minmax(0,3fr)]"
        rows={[
          [t('blueprint.theFiles'), `${sourceWords(c)}${paths}`],
          [
            t('blueprint.itManages'),
            `${manages}${c.only_tags?.length ? t('blueprint.onlyWithJoin', { join: c.only_tags.join(', ') }) : t('blueprint.whateverTheirTags')}`,
          ],
          [t('blueprint.whatTheFilesLeaveOut'), c.delete ? t('blueprint.isDeleted') : t('blueprint.isLeftAlone')],
          [t('blueprint.commit'), c.managed ? t('blueprint.writesChangesBackIntoThe') : t('blueprint.offTheFilesAreOnly')],
          [t('blueprint.starts'), c.webhook_enabled ? t('blueprint.onAPushItsGit') : t('blueprint.byHandAScheduleOr')],
          [
            t('blueprint.whileChangesWait'),
            c.alert_while_pending
              ? t('blueprint.resourcesyncpendingupdatesAnAlert', { BlueprintChangesPending: ALERT_WORDS.BlueprintChangesPending })
              : t('blueprint.noAlert'),
          ],
          [
            t('blueprint.lastSynced'),
            info.last_synced_at ? (
              <span title={dateTime(info.last_synced_at)}>{ago(info.last_synced_at)}</span>
            ) : (
              t('blueprint.neverRunSyncAppliesWhat')
            ),
          ],
        ]}
      />
    </Section>
  );
}

export function Overview(p: { bp: { id: string; config: BlueprintConfig; info: Plan }; runs: UpdateItem[]; onTab: (it: string) => void }) {
  const c = p.bp.config;
  return (
    <Columns
      main={
        <>
          <Problems
            ids={[p.bp.id]}
            last={p.runs.find((u) => u.status === 'Complete' && u.operation === 'ApplyBlueprint')}
            what={t('parts.theLastSync')}
            skip={['BlueprintChangesPending']}
          />
          <Pending sync={p.bp} onEdit={() => p.onTab('files')} figures />
        </>
      }
      side={
        <>
          <About c={c} info={p.bp.info} onTab={p.onTab} />
          <HookCard kind="blueprint" id={p.bp.id} on={!!c.webhook_enabled} verbs={hookVerbs()} onTab={p.onTab} />
          <LastRuns runs={p.runs} onTab={p.onTab} />
        </>
      }
    />
  );
}

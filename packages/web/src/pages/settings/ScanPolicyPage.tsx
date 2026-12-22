/**
 * Settings › Vulnerability policy (Sign-in and security; everyone reads it, admins change it; Core: scan-gate.ts): what
 * it holds up now (only when anything is), the policy (the severity that holds an update up, asking first before
 * "never"; fixable only; every deploy; the ignore list written like a .trivyignore) with one save bar, the ignored ids
 * with their days, and beside them the latest changes. An app or deployment may have its own (its Settings tab); the
 * ignore lists add up. For someone who is not an admin the form reads as values.
 */
import { useMemo } from 'react';
import { Badge } from '@/etro/ui/badge';
import { ShieldAlertIcon } from '@/etro/ui/icons';
import { ignoreHolds, parseIgnoreList, type ScanPolicy } from '@vigil/shared';
import { read, write } from '../../lib/api';
import { ReadOnly } from '../../lib/access';
import { hrefOf } from '../../lib/paths';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { useAsk } from '../../components/AskFirst';
import { BoolRow, CodeRow, FormSection, SaveBar, SelectRow, useDraft } from '../../components/ConfigForm';
import { BLOCK_AT_OPTIONS, IgnoreLine } from '../../components/ScanPolicyRows';
import { policyWords } from '../../components/ScanHold';
import { refreshFacts } from '../../shell/settings-pages';
import { LatestChanges, SettingsPage, useAdmin, useOnFinished } from './kit';
import { RowList } from './rows';
import { toast } from '@/etro/ui/toast';
import { t } from '../../i18n';

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The ignore list's help line, its expiry token (exp:2026-12-31) a code token kept whole on its line. */

export function ScanPolicyPage() {
  const admin = useAdmin();
  const saved = useRead(() => read('GetScanPolicy', {}).then((r) => r.global), []);
  // saved by somebody else meanwhile: the save bar asks about it
  useOnFinished(['UpdateScanPolicy'], saved.refetch);
  const d = useDraft<ScanPolicy>(saved.value);
  const { ask, Asking } = useAsk();
  // no findings hold an update up any more: asked before it goes in the draft
  const draft = {
    draft: d.draft,
    set: (k: keyof ScanPolicy, v: unknown) => {
      if (k === 'block_at' && v === 'none')
        void ask({
          title: t('settings.scansOffAskTitle'),
          body: t('settings.scansOffAskBody'),
          confirm: t('settings.scansOffAskConfirm'),
          danger: true,
        }).then((yes) => yes && d.set('block_at', 'none' as ScanPolicy['block_at']));
      else d.set(k, v as never);
    },
  };
  // what the policy (Core's or their own) holds up now
  const alerts = useValue(store.alerts);
  const held = alerts.filter((a) => a.type === 'ImageUpdateBlocked' && !a.resolved);
  const entries = useMemo(() => parseIgnoreList(saved.value?.ignore ?? '').entries, [saved.value?.ignore]);
  const ended = entries.filter((e) => !ignoreHolds(e)).length;
  const save = async (c: Partial<ScanPolicy>) => {
    await write('UpdateScanPolicy', { policy: c });
    toast.success(t('settings.savedTheVulnerabilityPolicy'), { timeout: 1600 });
    saved.refetch();
    refreshFacts(true);
  };
  return (
    <SettingsPage
      title={t('settings.vulnerabilityPolicy')}
      description={
        saved.value
          ? t('settings.policyIgnored', { policy: sentence(policyWords(saved.value)), n: entries.length })
          : t('settings.readingThePolicy')
      }
      side={<LatestChanges title={t('settings.latestChangesHere')} match={{ ops: ['UpdateScanPolicy'] }} n={6} />}
    >
      {held.length ? (
        <Section title={t('settings.heldUpNow')} description={t('count.update', { n: held.length })} flush>
          <RowList label={t('settings.heldUpNow')}>
            {held.map((a) => (
              <li key={a.id}>
                <A
                  href={hrefOf(a.target.type, a.target.id)}
                  morph={false}
                  className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                >
                  <RowTile icon={ShieldAlertIcon} tone="warn" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex flex-wrap items-center gap-1.5 text-foreground">
                      {a.target_name ?? store.nameOf(a.target.type, a.target.id) ?? a.target.id}
                      <Badge variant="warning">{a.data?.kind === 'deploy' ? t('settings.deployHeldUp') : t('settings.updateHeldUp')}</Badge>
                    </span>
                    <span className="text-meta text-muted-foreground">{String(a.data?.words ?? '')}</span>
                  </span>
                </A>
              </li>
            ))}
          </RowList>
        </Section>
      ) : null}

      {saved.fault ? <FaultNotice of={saved} /> : null}
      {saved.value ? (
        <ReadOnly when={!admin}>
          <FormSection title={t('settings.beforeAnUpdate')} description={t('settings.anUpdateAnAutoUpdate')}>
            <SelectRow
              d={draft}
              k="block_at"
              label={t('settings.holdUpAt')}
              options={BLOCK_AT_OPTIONS}
              line={t('settings.theFindingsThatHoldAn')}
            />
            {d.draft.block_at !== 'none' ? (
              <>
                <BoolRow
                  d={d}
                  k="fixable_only"
                  label={t('settings.onlyFindingsWithAFix')}
                  line={t('settings.aFindingNoNewerPackage')}
                  dependent
                />
                <BoolRow
                  d={d}
                  k="every_deploy"
                  label={t('settings.everyDeploy')}
                  line={t('settings.notOnlyUpdatesEveryDeploy')}
                  dependent
                />
              </>
            ) : null}
          </FormSection>
          <FormSection title={t('settings.ignored')} description={t('settings.forEveryAppAndDeployment')}>
            <CodeRow
              d={d}
              k="ignore"
              label={t('settings.ignore')}
              lang="text"
              minHeight={96}
              placeholder={t('settings.waitingOnUpstreamCve2026')}
              line={<IgnoreLine />}
            />
          </FormSection>
          {!admin ? <p className="text-ui text-muted-foreground">{t('settings.onlyAdminsChangeCoreS')}</p> : null}
          <SaveBar
            dirty={d.dirty}
            count={Object.keys(d.changes).length}
            onReset={d.reset}
            conflict={d.conflictBar}
            onSave={() => save(d.changes)}
          />
        </ReadOnly>
      ) : !saved.fault ? (
        <p role="status" className="text-ui text-muted-foreground">
          {t('settings.readingThePolicy')}
        </p>
      ) : null}

      {entries.length ? (
        <Section
          title={t('settings.ignoredNow')}
          description={`${t('count.id', { n: entries.length })}${ended ? t('settings.endedPastTheirDay', { ended }) : ''}`}
          flush
        >
          <RowList label={t('settings.ignoredNow')}>
            {entries.map((e) => (
              <li key={e.id} className="grid gap-0.5 px-4 py-2 text-ui" data-ignored={e.id}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <code className="font-mono text-foreground">{e.id}</code>
                  {e.until ? (
                    <Badge variant={ignoreHolds(e) ? 'outline' : 'warning'}>
                      {ignoreHolds(e) ? t('settings.untilUntil', { until: e.until }) : t('settings.endedUntil', { until: e.until })}
                    </Badge>
                  ) : null}
                </span>
                <span className="text-meta text-muted-foreground">{e.reason ?? t('settings.noReasonGiven')}</span>
              </li>
            ))}
          </RowList>
        </Section>
      ) : null}
      <Asking />
    </SettingsPage>
  );
}

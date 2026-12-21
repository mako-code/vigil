/**
 * An app's or deployment's vulnerability policy, in its Settings tab (Core's scan-gate.ts): Core's policy in words
 * (Settings › Vulnerability policy) until it has its own, then its own severity, fixable only, reach and ignore list.
 * The ignore lists add up: what Settings ignores stays ignored here.
 *
 *   <ScanPolicyRows d={d} />   (the page's own useDraft; the fields are the config's scan_*)
 */
import { Token } from './app-parts';
import type { SCAN_BLOCK_SEVERITIES } from '@vigil/shared';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { A } from '../lib/router';
import { BoolRow, FormSection, CodeRow, SelectRow } from './ConfigForm';
import { FaultNotice } from './FaultNotice';
import { policyWords } from './ScanHold';
import { t } from '../i18n';

type Draft = { draft: Record<string, any>; set: (k: any, v: any) => void };
type Severity = (typeof SCAN_BLOCK_SEVERITIES)[number];

export const BLOCK_AT_OPTIONS: { value: Severity; label: string }[] = [
  {
    value: 'none',
    get label() {
      return t('parts.neverNoScanFirst');
    },
  },
  {
    value: 'CRITICAL',
    get label() {
      return t('parts.critical');
    },
  },
  {
    value: 'HIGH',
    get label() {
      return t('parts.highOrCritical');
    },
  },
  {
    value: 'MEDIUM',
    get label() {
      return t('parts.mediumOrWorse');
    },
  },
];
/** The ignore list's help, its exp: date drawn as a token that stays whole. */
export function IgnoreLine() {
  return (
    <>
      {t('parts.ignoreLine')
        .split(/(exp:\d{4}-\d{2}-\d{2})/)
        .map((part, i) => (i % 2 ? <Token key={i}>{part}</Token> : part))}
    </>
  );
}

export function ScanPolicyRows({ d }: { d: Draft }) {
  const core = useRead(() => read('GetScanPolicy', {}).then((r) => r.global), []);
  const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const own = !!d.draft.scan_policy_own;
  return (
    <FormSection title={t('parts.vulnerabilityPolicy')} description={t('parts.anUpdateSNewImage')}>
      <BoolRow
        d={d}
        k="scan_policy_own"
        label={t('parts.itsOwnPolicy2')}
        line={
          own ? (
            t('parts.insteadOfCoreSWhat')
          ) : core.fault ? (
            <FaultNotice of={core} inline />
          ) : (
            <span>
              {core.value
                ? t('parts.coreNowPolicy', { policy: sentence(policyWords(core.value)), ignored: core.value.ignore.trim() ? 'yes' : 'no' })
                : '…'}{' '}
              <A href="/settings/scans" morph={false} className="text-mark underline underline-offset-4">
                {t('parts.changeItInSettings')}
              </A>
            </span>
          )
        }
      />
      {own ? (
        <>
          <SelectRow
            d={d}
            k="scan_block_severity"
            label={t('parts.holdUpAt')}
            options={BLOCK_AT_OPTIONS}
            line={t('parts.theFindingsThatHoldAn')}
            dependent
          />
          {d.draft.scan_block_severity !== 'none' ? (
            <>
              <BoolRow
                d={d}
                k="scan_fixable_only"
                label={t('parts.onlyFindingsWithAFix')}
                line={t('parts.aFindingNoNewerPackage')}
                dependent
              />
              <BoolRow d={d} k="scan_every_deploy" label={t('parts.everyDeploy')} line={t('parts.notOnlyUpdatesAutoUpdates')} dependent />
              <CodeRow
                d={d}
                k="scan_ignore"
                label={t('parts.ignore')}
                lang="text"
                minHeight={96}
                placeholder={t('parts.waitingOnUpstreamCve2026')}
                line={<IgnoreLine />}
              />
            </>
          ) : null}
        </>
      ) : null}
    </FormSection>
  );
}

/**
 * Settings › Security policy (admins; Core: policy.ts, modules/policy.ts): who may make an account, who must use
 * two-step sign-in, what a password must be, when an account waits after wrong tries, how long sessions last, where
 * admin calls and API keys may come from, how long API keys last, and whether secrets may be shared by a link (the
 * secret manager's own setting, shown and saved here beside the rest). One save bar for all of it.
 *
 * Nothing is saved without a look at what it does: Save reads the preview (who must set two-step up and by when, which
 * keys are over the limit, how many sessions end, whether your own address is inside the admin networks) and shows it
 * in a dialog; a save that would shut you out is refused there, with Core's reason. The Networks section says the
 * address Core sees you at, and warns as soon as the ranges you type no longer hold it. With the policy locked by
 * Core's environment the page reads as values and says so. Beside the form: keys over the policy (Cap them) and the
 * latest changes.
 */
// i18n-dynamic: err.policy.
import { useMemo, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { AlertCircleIcon, AlertIcon, CalendarClockIcon, KeyIcon, LockIcon } from '@/etro/ui/icons';
import { ipInCidrs, parseCidr, POLICY_BOUNDS, type SecurityPolicy, type SecurityPolicyPreview } from '@vigil/shared';
import { ApiError, read, write } from '../../lib/api';
import { ReadOnly, useCanChange } from '../../lib/access';
import { ago, dateTime } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { Facts, Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { BoolRow, FormRow, FormSection, ListRow, NumberRow, SaveBar, SelectRow, useDraft } from '../../components/ConfigForm';
import { NOTHING_DONE } from '../../components/use-work';
import { act, AdminOnly, Chip, LatestChanges, SettingsPage, useOnFinished } from './kit';
import { Row, RowList } from './rows';
import { t } from '../../i18n';

/** the policy as the form holds it: one flat record, a field for each row */
interface Flat {
  sign_up: SecurityPolicy['accounts']['sign_up'];
  required: SecurityPolicy['two_step']['required'];
  groups: string[];
  grace_days: number;
  trust_provider_mfa: boolean;
  /** what counts as two-step for the people it names */
  counts: SecurityPolicy['two_step']['counts'];
  min_length: number;
  max_length: number;
  block_common: boolean;
  block_username: boolean;
  attempts: number;
  window_min: number;
  lock_min: number;
  notify_admins: boolean;
  idle_min: number;
  absolute_hours: number;
  admin_cidrs: string[];
  api_key_default_cidrs: string[];
  max_days: number;
  idle_days: number;
  require_expiry: boolean;
  /** share links for secrets (the secret manager's policy: GetSecretsPolicy, SetSecretsPolicy) */
  secret_links: 'off' | 'signed_in' | 'anyone';
  max_hours: number;
}
interface Sharing {
  enabled: boolean;
  max_hours: number;
  require_sign_in: boolean;
}
const SHARE_HOURS = [1, 24] as const;
const linksOf = (s: Sharing): Flat['secret_links'] => (!s.enabled ? 'off' : s.require_sign_in ? 'signed_in' : 'anyone');
const flat = (p: SecurityPolicy, s: Sharing): Flat => ({
  ...p.accounts,
  ...p.two_step,
  ...p.password,
  ...p.lockout,
  ...p.sessions,
  ...p.networks,
  ...p.api_keys,
  secret_links: linksOf(s),
  max_hours: s.max_hours,
});
const nested = (f: Flat): SecurityPolicy =>
  ({
    accounts: { sign_up: f.sign_up },
    two_step: {
      required: f.required,
      groups: f.required === 'groups' ? f.groups : [],
      grace_days: f.grace_days,
      trust_provider_mfa: f.trust_provider_mfa,
      counts: f.counts ?? 'any',
    },
    password: { min_length: f.min_length, max_length: f.max_length, block_common: f.block_common, block_username: f.block_username },
    lockout: { attempts: f.attempts, window_min: f.window_min, lock_min: f.lock_min, notify_admins: f.notify_admins },
    sessions: { idle_min: f.idle_min, absolute_hours: f.absolute_hours },
    networks: { admin_cidrs: f.admin_cidrs, api_key_default_cidrs: f.api_key_default_cidrs },
    api_keys: { max_days: f.max_days, idle_days: f.idle_days, require_expiry: f.require_expiry },
  }) as SecurityPolicy;
type Option = { value: string; label: string };

export function SecurityPolicyPage() {
  return (
    <AdminOnly title={t('security.securityPolicy')}>
      <Policy />
    </AdminOnly>
  );
}

function Policy() {
  const view = useRead(() => read('GetSecurityPolicy'), []);
  const groups = useRead(() => read('ListUserGroups', {}), []);
  // what the policy in force leaves to do (keys over it): read with an empty change
  const standing = useRead(() => read('PreviewSecurityPolicy', { policy: {} }), []);
  const sharing = useRead(() => read('GetSecretsPolicy').then((r) => r.sharing), []);
  // saved by somebody else meanwhile: the save bar asks about it
  useOnFinished(['UpdateSecurityPolicy'], view.refetch);
  useOnFinished(['SetSecretsPolicy'], sharing.refetch);
  const v = view.value;
  const saved = useMemo(() => (v && sharing.value ? flat(v.policy, sharing.value) : undefined), [v, sharing.value]);
  const d = useDraft<Flat>(saved);
  const locked = !!v?.locked;
  const limits = v?.limits;
  /** the draft as it was sent for the review: what is read there is what is saved, whatever was typed since */
  const [reviewed, setReviewed] = useState<Flat>();
  /** what it changes of the share links, in the words the review shows (the field's own name and values) */
  const sharingChanges: string[] = [];
  if (saved && reviewed) {
    if (reviewed.secret_links !== saved.secret_links)
      sharingChanges.push(`sharing.secret_links: ${saved.secret_links} → ${reviewed.secret_links}`); // i18n-ignore: field names
    if (reviewed.secret_links !== 'off' && reviewed.max_hours !== saved.max_hours)
      sharingChanges.push(`sharing.max_hours: ${saved.max_hours} → ${reviewed.max_hours}`); // i18n-ignore: field names
  }
  // the address Core sees this browser at, against the ranges in the draft
  const badRanges = (list: string[] | undefined) => (list ?? []).filter((c) => !parseCidr(c));
  const bad = [...badRanges(d.draft.admin_cidrs), ...badRanges(d.draft.api_key_default_cidrs)];
  const outside =
    !!v?.your_address &&
    (d.draft.admin_cidrs ?? []).length > 0 &&
    !badRanges(d.draft.admin_cidrs).length &&
    !ipInCidrs(v.your_address, d.draft.admin_cidrs);

  // who the draft's requirement names, and how many of them already have what each choice of "what counts" asks for:
  // asked of Core as the people or the groups change, shown under the choice before anything is saved
  const named = useRead(
    async () =>
      d.draft.required && d.draft.required !== 'off' && v
        ? (
            await read('PreviewSecurityPolicy', {
              policy: {
                two_step: {
                  ...v.policy.two_step,
                  required: d.draft.required,
                  groups: d.draft.required === 'groups' ? (d.draft.groups ?? []) : [],
                  // (who will need their key at sign-in depends on the choice in the draft)
                  counts: d.draft.counts ?? 'any',
                },
              },
            })
          ).two_step
        : null,
    [d.draft.required, (d.draft.groups ?? []).join(','), d.draft.counts, !!v],
  );
  const meets =
    named.value && !named.fault
      ? {
          n: named.value.meets[d.draft.counts ?? 'any'],
          covered: named.value.covered,
          // who will sign in only with their key from then on, and how many of them use an authenticator app now
          key: named.value.key_at_sign_in,
          app: named.value.code_refused,
        }
      : null;

  // Save: the preview first, then the dialog says what it does; the save bar waits for its answer
  const [pre, setPre] = useState<SecurityPolicyPreview | null>(null);
  const [preErr, setPreErr] = useState('');
  const [saving, setSaving] = useState(false);
  const settle = useRef<((ok: boolean) => void) | null>(null);
  const review = async () => {
    setPreErr('');
    // a value Core does not take (a range that is none, a number out of its bounds) is thrown: said on the save bar
    const draft = structuredClone(d.draft);
    const p = await read('PreviewSecurityPolicy', { policy: nested(structuredClone(draft)) });
    setReviewed(draft);
    setPre(p);
    return new Promise<boolean>((r) => (settle.current = r));
  };
  const close = (ok: boolean) => {
    setPre(null);
    settle.current?.(ok);
    settle.current = null;
  };
  const confirm = async () => {
    if (!reviewed) return;
    setSaving(true);
    setPreErr('');
    try {
      if (pre?.changes.length) {
        const r = await write('UpdateSecurityPolicy', {
          policy: nested(structuredClone(reviewed)),
        });
        view.mutate((x) => (x ? { ...x, policy: r.policy } : x));
      }
      if (sharingChanges.length) {
        await write('SetSecretsPolicy', {
          sharing: {
            enabled: reviewed.secret_links !== 'off',
            require_sign_in: reviewed.secret_links === 'signed_in',
            ...(reviewed.secret_links !== 'off' ? { max_hours: reviewed.max_hours } : {}),
          },
        });
        sharing.refetch();
      }
      standing.refetch();
      close(true);
    } catch (e) {
      setPreErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const cap = async () => {
    const r = await act(() => write('CapApiKeysToPolicy', {}), t('security.keysCapped'));
    if (r) standing.refetch();
  };

  const p = v?.policy;
  const sub = p
    ? [
        t('security.subTwoStep', { required: p.two_step.required, n: p.two_step.groups.length }),
        t('security.subSignUps', { mode: p.accounts.sign_up }),
        p.networks.admin_cidrs.length ? t('security.subNetworks', { n: p.networks.admin_cidrs.length }) : '',
        p.updated_at ? t('security.subChanged', { ago: ago(p.updated_at) }) : t('security.subNeverChanged'),
      ]
        .filter(Boolean)
        .join(' · ')
    : t('security.readingThePolicy');
  const groupOptions = useMemo<Option[]>(() => (groups.value ?? []).map((g) => ({ value: g.id, label: g.name })), [groups.value]);
  // groups the policy names that are gone (a policy from the environment names them by name)
  const goneGroups = groups.value
    ? (d.draft.groups ?? []).filter((g) => !groupOptions.some((o) => o.value === g || o.label === g)).length
    : 0;
  const over = standing.value?.api_keys.over_limit ?? [];

  return (
    <SettingsPage
      title={t('security.securityPolicy')}
      chips={locked ? <Chip tone="quiet">{t('security.setByTheEnvironment')}</Chip> : undefined}
      description={sub}
      side={
        <>
          {over.length ? (
            <Section
              title={t('security.keysOverPolicy')}
              description={t('security.nKeys', { n: over.length })}
              actions={
                !locked && p && p.api_keys.max_days > 0 ? (
                  <Button variant="outline" size="sm" onClick={() => void cap()}>
                    <CalendarClockIcon aria-hidden="true" />
                    {t('security.capThem', { n: p.api_keys.max_days })}
                  </Button>
                ) : undefined
              }
              flush
            >
              <RowList label={t('security.keysOverPolicy')}>
                {over.slice(0, 12).map((k) => (
                  <Row
                    key={k.key}
                    lead={<RowTile icon={KeyIcon} tone="warn" />}
                    title={k.name}
                    line={`${k.username} · ${k.expires ? t('security.endsAt', { at: dateTime(k.expires) }) : t('security.neverEnds')}`}
                  />
                ))}
              </RowList>
            </Section>
          ) : null}
          <LatestChanges
            title={t('settings.latestChangesHere')}
            match={{ ops: ['UpdateSecurityPolicy', 'CapApiKeysToPolicy', 'UnlockUser'] }}
            n={6}
          />
        </>
      }
    >
      {view.fault ? <FaultNotice of={view} /> : null}
      {sharing.fault ? <FaultNotice of={sharing} /> : null}
      {v && sharing.value && limits ? (
        <ReadOnly when={locked}>
          {locked ? (
            <Notice tone="info" icon={LockIcon}>
              <span className="font-medium">{t('security.lockedTitle')}</span> {t('security.lockedBody')}
            </Notice>
          ) : null}
          <FormSection title={t('security.accounts')} description={t('security.accountsLine')}>
            <SelectRow<Flat['sign_up']>
              d={d}
              k="sign_up"
              label={t('security.signUps')}
              line={
                v.registration_closed
                  ? t('security.signUpsClosedByEnv')
                  : d.draft.sign_up === 'off'
                    ? t('security.signUpsOffLine')
                    : t('security.signUpsApprovalLine')
              }
              options={[
                { value: 'off', label: t('security.signUpsOff') },
                { value: 'approval', label: t('security.signUpsApproval') },
              ]}
            />
          </FormSection>

          <FormSection title={t('security.twoStep')} description={t('security.twoStepLine')}>
            <SelectRow<Flat['required']>
              d={d}
              k="required"
              label={t('security.requiredFor')}
              line={t('security.requiredForLine')}
              options={[
                { value: 'off', label: t('security.nobody') },
                { value: 'admins', label: t('security.admins') },
                { value: 'everyone', label: t('security.everyone') },
                { value: 'groups', label: t('security.chosenGroups') },
              ]}
            />
            {d.draft.required === 'groups' ? (
              <FormRow
                label={t('security.groups')}
                description={
                  goneGroups ? (
                    <span className="text-warning-text" data-groups-gone="">
                      {t('security.groupsGone', { n: goneGroups, left: (d.draft.groups ?? []).length - goneGroups })}
                    </span>
                  ) : groupOptions.length ? (
                    t('security.groupsLine')
                  ) : (
                    t('security.noGroupsYet')
                  )
                }
                dependent
              >
                <GroupsPick options={groupOptions} value={d.draft.groups ?? []} onChange={(x) => d.set('groups', x)} />
              </FormRow>
            ) : null}
            {d.draft.required !== 'off' ? (
              <SelectRow<Flat['counts']>
                d={d}
                k="counts"
                label={t('security.whatCounts')}
                // what the choice means, and how many of the people named already have it (so a stronger kind is not
                // picked without seeing who it sends to the screen that sets one up)
                line={
                  <span className="grid gap-1" data-two-step-counts={d.draft.counts ?? 'any'}>
                    <span>
                      {d.draft.counts === 'device_bound'
                        ? t('security.countsDeviceBoundLine')
                        : d.draft.counts === 'phishing_resistant'
                          ? t('security.countsPhishingResistantLine')
                          : t('security.countsAnyLine')}
                    </span>
                    {meets ? (
                      <span className="text-foreground" data-two-step-meets={meets.n}>
                        {t('security.countsMeet', { n: meets.n, covered: meets.covered })}
                      </span>
                    ) : null}
                    {/* a stronger choice is held at sign-in too: said before a save, with how many it changes a sign-in for */}
                    {meets && d.draft.counts && d.draft.counts !== 'any' && meets.key > 0 ? (
                      <span className="text-foreground" data-two-step-key-at-sign-in={meets.key}>
                        {t('security.countsKeyAtSignIn', { n: meets.key, app: meets.app })}
                      </span>
                    ) : null}
                  </span>
                }
                options={[
                  { value: 'any', label: t('security.countsAny') },
                  { value: 'phishing_resistant', label: t('security.countsPhishingResistant') },
                  { value: 'device_bound', label: t('security.countsDeviceBound') },
                ]}
                dependent
              />
            ) : null}
            {d.draft.required !== 'off' ? (
              <NumberRow
                d={d}
                k="grace_days"
                label={t('security.grace')}
                line={t('security.graceLine')}
                min={POLICY_BOUNDS.grace_days[0]}
                max={POLICY_BOUNDS.grace_days[1]}
                suffix={t('security.days')}
                dependent
              />
            ) : null}
            <BoolRow d={d} k="trust_provider_mfa" label={t('security.trustProvider')} line={t('security.trustProviderLine')} />
          </FormSection>

          <FormSection title={t('security.passwords')} description={t('security.passwordsLine')}>
            <NumberRow
              d={d}
              k="min_length"
              label={t('security.shortest')}
              line={limits.password_min > 8 ? t('security.shortestEnvLine', { n: limits.password_min }) : undefined}
              min={Math.max(POLICY_BOUNDS.password_min[0], limits.password_min)}
              max={POLICY_BOUNDS.password_min[1]}
              suffix={t('security.characters')}
            />
            <NumberRow
              d={d}
              k="max_length"
              label={t('security.longest')}
              min={POLICY_BOUNDS.password_max[0]}
              max={POLICY_BOUNDS.password_max[1]}
              suffix={t('security.characters')}
            />
            <BoolRow d={d} k="block_common" label={t('security.refuseCommon')} line={t('security.refuseCommonLine')} />
            <BoolRow d={d} k="block_username" label={t('security.refuseUsername')} line={t('security.refuseUsernameLine')} />
          </FormSection>

          <FormSection title={t('security.lockout')} description={t('security.lockoutLine')}>
            <NumberRow
              d={d}
              k="attempts"
              label={t('security.wrongTries')}
              line={t('security.wrongTriesLine')}
              min={POLICY_BOUNDS.attempts[0]}
              max={POLICY_BOUNDS.attempts[1]}
            />
            <NumberRow
              d={d}
              k="window_min"
              label={t('security.within')}
              min={POLICY_BOUNDS.window_min[0]}
              max={POLICY_BOUNDS.window_min[1]}
              suffix={t('security.minutes')}
            />
            <NumberRow
              d={d}
              k="lock_min"
              label={t('security.thenWait')}
              line={t('security.thenWaitLine')}
              min={POLICY_BOUNDS.lock_min[0]}
              max={POLICY_BOUNDS.lock_min[1]}
              suffix={t('security.minutes')}
            />
            <BoolRow d={d} k="notify_admins" label={t('security.tellAdmins')} line={t('security.tellAdminsLine')} />
          </FormSection>

          <FormSection title={t('security.sessions')} description={t('security.sessionsLine')}>
            <NumberRow
              d={d}
              k="idle_min"
              label={t('security.idle')}
              line={limits.idle_min_max ? t('security.idleLine', { max: limits.idle_min_max }) : t('security.idleNoEnvLine')}
              min={limits.idle_min_max ? POLICY_BOUNDS.idle_min[0] : 0}
              max={limits.idle_min_max || POLICY_BOUNDS.idle_min[1]}
              suffix={t('security.minutes')}
            />
            <NumberRow
              d={d}
              k="absolute_hours"
              label={t('security.absolute')}
              line={t('security.absoluteLine', { max: limits.absolute_hours_max })}
              min={1}
              max={limits.absolute_hours_max}
              suffix={t('security.hours')}
            />
          </FormSection>

          <FormSection title={t('security.networks')} description={t('security.networksLine')}>
            <FormRow
              label={t('security.yourAddress')}
              description={v.trusted_proxies ? t('security.yourAddressProxyLine') : t('security.yourAddressDirectLine')}
            >
              <code className="font-mono text-ui text-foreground" data-your-address="">
                {v.your_address || t('security.unknown')}
              </code>
            </FormRow>
            <ListRow
              d={d}
              k="admin_cidrs"
              label={t('security.adminNetworks')}
              placeholder="10.0.0.0/8"
              line={t('security.adminNetworksLine')}
            />
            <ListRow
              d={d}
              k="api_key_default_cidrs"
              label={t('security.keyNetworks')}
              placeholder="192.168.0.0/16"
              line={t('security.keyNetworksLine')}
            />
          </FormSection>
          {bad.length ? (
            <Notice tone="fail" icon={AlertCircleIcon}>
              <span className="font-medium">{t('security.notARange')}</span> {t('security.notARangeBody', { value: bad.join(', ') })}
            </Notice>
          ) : null}
          {outside ? (
            <Notice tone="warn" icon={AlertIcon}>
              <span className="font-medium">{t('security.youWouldBeOutside')}</span>{' '}
              {t('security.youWouldBeOutsideBody', { address: v.your_address })}
            </Notice>
          ) : null}

          <FormSection title={t('security.apiKeys')} description={t('security.apiKeysLine')}>
            <NumberRow
              d={d}
              k="max_days"
              label={t('security.keyMaxDays')}
              line={t('security.keyMaxDaysLine')}
              min={0}
              max={POLICY_BOUNDS.key_max_days[1]}
              suffix={t('security.days')}
            />
            <BoolRow d={d} k="require_expiry" label={t('security.keyRequireExpiry')} line={t('security.keyRequireExpiryLine')} />
            <NumberRow
              d={d}
              k="idle_days"
              label={t('security.keyIdleDays')}
              line={t('security.keyIdleDaysLine')}
              min={0}
              max={POLICY_BOUNDS.key_idle_days[1]}
              suffix={t('security.days')}
            />
          </FormSection>

          <FormSection title={t('security.sharing')} description={t('security.sharingLine')}>
            <SelectRow<Flat['secret_links']>
              d={d}
              k="secret_links"
              label={t('security.shareLinks')}
              options={[
                { value: 'off', label: t('security.shareOff') },
                { value: 'signed_in', label: t('security.shareSignedIn') },
                { value: 'anyone', label: t('security.shareAnyone') },
              ]}
            />
            {d.draft.secret_links !== 'off' ? (
              <NumberRow
                d={d}
                k="max_hours"
                label={t('security.shareMaxHours')}
                min={SHARE_HOURS[0]}
                max={SHARE_HOURS[1]}
                suffix={t('security.hours')}
                dependent
              />
            ) : null}
          </FormSection>
          <SaveBar
            dirty={d.dirty}
            count={Object.keys(d.changes).length}
            onReset={d.reset}
            conflict={d.conflictBar}
            onSave={async () => {
              // a cancelled review saved nothing: Save goes back to rest, no done seal and no "Saved"
              if (!(await review())) return NOTHING_DONE;
              view.refetch();
            }}
          />
        </ReadOnly>
      ) : !view.fault && !sharing.fault ? (
        <p role="status" className="text-ui text-muted-foreground">
          {t('security.readingThePolicy')}
        </p>
      ) : null}
      <Review pre={pre} err={preErr} saving={saving} extra={sharingChanges} onClose={() => close(false)} onConfirm={() => void confirm()} />
    </SettingsPage>
  );
}

/** the groups two-step sign-in is required for (a row's control; on a read-only page their names) */
function GroupsPick({ options, value, onChange }: { options: Option[]; value: string[]; onChange: (v: string[]) => void }) {
  const canChange = useCanChange();
  const picked = options.filter((o) => value.includes(o.value));
  if (!canChange) return <span className="text-ui text-foreground">{picked.map((o) => o.label).join(', ') || t('forms.notSet')}</span>;
  return (
    <div className="w-full">
      <MultiSelect<Option>
        items={options}
        value={picked}
        onValueChange={(v) => onChange(v.map((o) => o.value))}
        itemToStringLabel={(o: Option) => o.label}
        isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
      >
        <SelectionInput label={t('security.groups')} placeholder={t('security.chooseGroups')} />
        <MultiSelectContent>
          <MultiSelectList>
            {(o: Option) => (
              <MultiSelectItem key={o.value} value={o}>
                {o.label}
              </MultiSelectItem>
            )}
          </MultiSelectList>
        </MultiSelectContent>
      </MultiSelect>
    </div>
  );
}

/** What a save does, before it is made: what changes, who it reaches, and Core's refusal when it would shut you out. */
function Review(p: {
  pre: SecurityPolicyPreview | null;
  err: string;
  saving: boolean;
  extra: string[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const r = p.pre;
  const changes = r ? [...r.changes, ...p.extra] : [];
  return (
    <Dialog open={!!r} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" data-dialog="policy-review">
        <DialogHeader>
          <DialogTitle>{t('security.reviewTitle')}</DialogTitle>
          <DialogDescription>{t('security.reviewLine')}</DialogDescription>
        </DialogHeader>
        {r ? (
          <div className="grid gap-4">
            {r.refusal ? (
              <Notice tone="fail" icon={AlertCircleIcon}>
                <span className="font-medium">{t('security.cannotSave')}</span>{' '}
                {new ApiError(409, t('security.cannotSave'), r.refusal.code, r.refusal.params).message}
              </Notice>
            ) : null}
            {p.err ? (
              <Notice tone="fail" icon={AlertCircleIcon}>
                <span className="font-medium">{t('settings.thatDidNotGoThrough')}</span> {p.err}
              </Notice>
            ) : null}
            <div className="grid gap-1.5">
              <h3 className="text-ui font-medium text-foreground">{t('security.whatChanges', { n: changes.length })}</h3>
              <ul className="grid gap-0.5 rounded-md bg-muted px-3 py-2 font-mono text-meta text-foreground" data-changes="">
                {changes.length ? changes.map((c) => <li key={c}>{c}</li>) : <li>{t('security.nothingChanges')}</li>}
              </ul>
            </div>
            <Facts
              rows={[
                [
                  t('security.twoStep'),
                  r.two_step.covered
                    ? r.two_step.must_enrol.length
                      ? t('security.mustEnrol', { n: r.two_step.must_enrol.length, covered: r.two_step.covered })
                      : t('security.allEnrolled', { covered: r.two_step.covered })
                    : t('security.nobodyAsked'),
                ],
                ...(r.two_step.key_at_sign_in
                  ? [
                      [
                        t('security.keyAtSignIn'),
                        t('security.countsKeyAtSignIn', { n: r.two_step.key_at_sign_in, app: r.two_step.code_refused }),
                      ] as [string, string],
                    ]
                  : []),
                [
                  t('security.sessions'),
                  r.sessions.would_end ? t('security.sessionsEnd', { n: r.sessions.would_end }) : t('security.noSessionEnds'),
                ],
                [
                  t('security.apiKeys'),
                  r.api_keys.over_limit.length || r.api_keys.idle.length
                    ? t('security.keysAffected', { over: r.api_keys.over_limit.length, idle: r.api_keys.idle.length })
                    : t('security.noKeyAffected'),
                ],
                [
                  t('security.networks'),
                  r.networks.you_are_inside
                    ? r.networks.admins_outside.length
                      ? t('security.adminsOutside', {
                          n: r.networks.admins_outside.length,
                          names: r.networks.admins_outside.map((a) => a.username).join(', '),
                        })
                      : t('security.youAreInside')
                    : t('security.youAreOutside', { address: r.networks.your_address }),
                ],
              ]}
            />
            {r.two_step.must_enrol.length ? (
              <div className="grid gap-1.5">
                <h3 className="text-ui font-medium text-foreground">{t('security.whoMustEnrol')}</h3>
                <ul className="grid gap-1 text-ui">
                  {r.two_step.must_enrol.slice(0, 8).map((u) => (
                    <li key={u.id} className="flex justify-between gap-3">
                      <span className="text-foreground">{u.username}</span>
                      <span className="text-muted-foreground">
                        {u.deadline <= Date.now() ? t('security.atTheirNextRequest') : t('security.by', { at: dateTime(u.deadline) })}
                      </span>
                    </li>
                  ))}
                </ul>
                {r.two_step.must_enrol.length > 8 ? (
                  <p className="text-meta text-muted-foreground">{t('security.andNMore', { n: r.two_step.must_enrol.length - 8 })}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!!r?.refusal || !changes.length} working={p.saving} onClick={p.onConfirm}>
            {t('security.saveThePolicy')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The pieces of approvals other pages use (the place itself is the Approvals page):
 *
 *   ProtectedChip      the "Protected" chip in an app's header
 *   Protection         the Settings section of an app or a secret environment: who approves, what is covered
 *   BreakGlassDialog   start a window: the reason, how long, the password again (and a code)
 *   BreakGlassBanner   the band over every page while this person's window is open: time left, End
 *   GlassLeft          one open window's time left, as a row's words
 */
import { useEffect, useState } from 'react';
import {
  APPROVAL_COVERS,
  APPROVAL_COVERS_DEFAULT,
  APPROVAL_EXPIRES_MAX_HOURS,
  APPROVAL_REQUIRED_MAX,
  BREAK_GLASS_DEFAULT_MINUTES,
  BREAK_GLASS_REASON_MIN,
  type ApprovalCover,
  type ApprovalPolicy,
  type ApprovalTargetType,
  type BreakGlass,
} from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubLabel,
} from '@/etro/ui/number-field';
import { toast } from '@/etro/ui/toast';
import { HourglassIcon, ShieldAlertIcon, ShieldCheckIcon, UnlockIcon } from '@/etro/ui/icons';
import { ApprovalWaits, read, write, errorText } from '../lib/api';
import { approvals } from '../lib/approvals';
import { asksToSignInAgain } from '../lib/sign-in-again';
import { duration } from '../lib/format';
import { useRead } from '../lib/reads';
import { A } from '../lib/router';
import { useValue } from '../lib/signal';
import { FaultNotice } from './FaultNotice';
import { SignInAgain } from './SignInAgain';
import { StrongProofFields, useStrongProof } from './StrongProof';
import { Facts, Section } from './page';
import { Why } from './why';
import { t, tk, locale } from '../i18n';

// i18n-dynamic: approvals.cover.
const coverWord = (c: ApprovalCover) => tk(`approvals.cover.${c}`);
// i18n-dynamic: approvals.coverLine.
const coverLine = (c: ApprovalCover) => tk(`approvals.coverLine.${c}`);
/** who approves, in words: the groups, or who it falls to when there is none */
export const approversWord = (p: Pick<ApprovalPolicy, 'approver_groups'> | undefined, type: ApprovalTargetType): string =>
  p?.approver_groups.length
    ? p.approver_groups.map((g) => g.name || t('approvals.aDeletedGroup')).join(', ')
    : type === 'App'
      ? t('approvals.whoeverManagesIt')
      : t('approvals.theAdmins');

export function ProtectedChip({ id }: { id: string | undefined }) {
  useValue(approvals.policies);
  const pol = approvals.policyOf('App', id);
  if (!pol) return null;
  return (
    <Badge variant="outline" title={t('approvals.nOfWhoApprove', { n: pol.required, who: approversWord(pol, 'App') })}>
      <ShieldCheckIcon aria-hidden="true" />
      {t('approvals.protected')}
    </Badge>
  );
}

/** A whole number in a field with steppers, and its unit after it. */
function Count({
  label,
  value,
  onChange,
  min,
  max,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <NumberField locale={locale()} value={value} onValueChange={(v) => onChange(v ?? min)} min={min} max={max} step={1}>
      <NumberFieldScrubLabel>{label}</NumberFieldScrubLabel>
      {/* the unit after the field, as every number field with one has it */}
      <span className="flex items-center gap-2">
        <NumberFieldGroup className="w-36">
          <NumberFieldDecrement />
          <NumberFieldInput />
          <NumberFieldIncrement />
        </NumberFieldGroup>
        {suffix ? <span className="text-ui text-muted-foreground">{suffix}</span> : null}
      </span>
    </NumberField>
  );
}

/**
 * A target's protection. Everyone who reads the page sees whether it needs approval, for what, and whose; an admin
 * sets it: the groups, how many approvals, what is covered (an app), and how long a request waits.
 */
export function Protection({ type, id, name }: { type: ApprovalTargetType; id: string; name: string }) {
  const isApp = type === 'App';
  const tick = useValue(approvals.tick);
  const got = useRead(() => read('GetApprovalPolicy', { target: { type, id } } as never), [type, id, tick]);
  const maySet = !!got.value?.may_set;
  const allGroups = useRead(() => read('ListUserGroups'), maySet ? [maySet] : null, { fallback: [] });
  const pol = got.value?.policy ?? null;
  const [groups, setGroups] = useState<string[]>([]);
  const [required, setRequired] = useState(1);
  const [hours, setHours] = useState(24);
  const [covers, setCovers] = useState<ApprovalCover[]>(APPROVAL_COVERS_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // the form follows what is stored whenever that is read again
  const stored = JSON.stringify(pol);
  useEffect(() => {
    setGroups(pol?.approver_groups.map((g) => g.id) ?? []);
    setRequired(pol?.required ?? 1);
    setHours(pol?.expires_hours ?? 24);
    setCovers(pol?.covers.length ? pol.covers : APPROVAL_COVERS_DEFAULT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);
  const same = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
  const dirty =
    !pol ||
    !same(
      groups,
      pol.approver_groups.map((g) => g.id),
    ) ||
    required !== pol.required ||
    hours !== pol.expires_hours ||
    (isApp && !same(covers, pol.covers));
  const done = (words: string) => {
    toast.success(words);
    approvals.refresh();
    got.refetch();
  };
  const save = async () => {
    setErr('');
    setBusy(true);
    try {
      const was = pol;
      await write('SetApprovalPolicy', {
        target: { type, id },
        approver_groups: groups,
        required,
        expires_hours: hours,
        ...(isApp ? { covers } : {}),
      } as never);
      done(was || !isApp ? t('approvals.protectionSaved') : t('approvals.nameIsProtected', { name }));
    } catch (e) {
      // a change that weakens the protection was not made: its request waits (said below, and by the toast)
      if (e instanceof ApprovalWaits) return void got.refetch();
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setErr('');
    setBusy(true);
    try {
      await write('DeleteApprovalPolicy', { target: { type, id } } as never);
      done(isApp ? t('approvals.nameIsNoLongerProtected', { name }) : t('approvals.theAdminsApproveAgain'));
    } catch (e) {
      if (e instanceof ApprovalWaits) return void got.refetch();
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = <T,>(set: (f: (cur: T[]) => T[]) => void, v: T, on: boolean) =>
    set((cur) => (on ? [...new Set([...cur, v])] : cur.filter((x) => x !== v)));
  const explained = isApp
    ? pol
      ? t('approvals.protectedExplained')
      : t('approvals.unprotectedExplained')
    : got.value?.protected
      ? t('approvals.envProtectedExplained')
      : t('approvals.envUnprotectedExplained');
  const facts = !got.value
    ? undefined
    : (isApp && !pol) || (!isApp && !got.value.protected)
      ? t('approvals.notProtected')
      : t('approvals.nOfWhoApprove', { n: pol?.required ?? 1, who: approversWord(pol ?? undefined, type) });
  // an admin reads every group; someone else (a role that manages secret environments) only their own, so the
  // policy's groups they are not in are shown too, and kept unless they untick them
  const listed = allGroups.value ?? [];
  const groupList = [
    ...listed,
    ...(pol?.approver_groups ?? []).filter((g) => !listed.some((x) => x.id === g.id)).map((g) => ({ id: g.id, name: g.name })),
  ];

  return (
    <Section title={t('approvals.protection')} description={facts}>
      <div className="grid gap-4">
        <FaultNotice of={got} />
        <p className="text-ui text-muted-foreground">{explained}</p>
        {got.value?.waiting ? (
          <p role="status" className="flex items-center gap-2 text-ui text-warning-text">
            <HourglassIcon aria-hidden="true" className="size-4 shrink-0" />
            <span>
              {t('approvals.weakeningWaits')}{' '}
              <A href={`/approvals/${got.value.waiting}`} className="text-mark underline underline-offset-4">
                {t('approvals.openRequest')}
              </A>
            </span>
          </p>
        ) : null}
        {maySet ? (
          <div className="grid gap-5">
            {isApp ? (
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-ui font-medium">{t('approvals.covers')}</legend>
                {[...APPROVAL_COVERS].map((c) => (
                  <label key={c} className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox checked={covers.includes(c)} onCheckedChange={(v) => toggle(setCovers, c, !!v)} className="mt-0.5" />
                    <span className="grid">
                      <span className="text-ui">{coverWord(c)}</span>
                      <span className="text-meta text-muted-foreground">{coverLine(c)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-ui font-medium">{t('approvals.approverGroups')}</legend>
              <p className="text-meta text-muted-foreground">
                {isApp ? t('approvals.noGroupMeansManagers') : t('approvals.noGroupMeansAdmins')}
              </p>
              {allGroups.fault ? (
                <FaultNotice of={allGroups} inline />
              ) : groupList.length ? (
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {groupList.map((g) => (
                    <label key={g.id} className="flex cursor-pointer items-center gap-2 text-ui">
                      <Checkbox checked={groups.includes(g.id)} onCheckedChange={(v) => toggle(setGroups, g.id, !!v)} />
                      {g.name || t('approvals.aDeletedGroup')}
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-meta text-muted-foreground">{t('approvals.noGroupsYet')}</p>
              )}
            </fieldset>
            <div className="flex flex-wrap gap-6">
              <Count label={t('approvals.approvalsNeeded')} value={required} onChange={setRequired} min={1} max={APPROVAL_REQUIRED_MAX} />
              <Count
                label={t('approvals.aRequestWaits')}
                value={hours}
                onChange={setHours}
                min={1}
                max={APPROVAL_EXPIRES_MAX_HOURS}
                suffix={t('approvals.hoursShort')}
              />
            </div>
            <p className="text-meta text-muted-foreground">{t('approvals.nobodyApprovesTheirOwn')}</p>
            {got.value?.protected ? <p className="text-meta text-muted-foreground">{t('approvals.weakeningLine')}</p> : null}
            {err ? (
              <p role="alert" className="text-ui text-destructive-text">
                {err}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {pol ? (
                <Button variant="ghost" disabled={busy} onClick={() => void remove()}>
                  <UnlockIcon aria-hidden="true" />
                  {isApp ? t('approvals.removeProtection') : t('approvals.removePolicy')}
                </Button>
              ) : null}
              {/* outlined: the page around it owns the view's one filled button (the app's Redeploy) */}
              <Button variant="outline" disabled={busy || !dirty || (isApp && !covers.length)} onClick={() => void save()}>
                <ShieldCheckIcon aria-hidden="true" />
                {pol || !isApp ? t('approvals.saveProtection') : t('approvals.protectThisApp')}
              </Button>
            </div>
          </div>
        ) : pol ? (
          <Facts
            rows={[
              [t('approvals.approvers'), approversWord(pol, type)],
              [t('approvals.approvalsNeeded'), String(pol.required)],
              ...(isApp ? ([[t('approvals.covers'), pol.covers.map(coverWord).join(', ')]] as [string, string][]) : []),
              [t('approvals.aRequestWaits'), t('approvals.nHours', { n: pol.expires_hours })],
            ]}
          />
        ) : got.value && isApp ? (
          <p className="text-ui text-muted-foreground">{t('approvals.anAdminProtects')}</p>
        ) : null}
        <A href="/approvals" className="justify-self-start text-ui text-mark underline underline-offset-4">
          {t('approvals.seeTheRequests')}
        </A>
      </div>
    </Section>
  );
}

export function BreakGlassDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const glass = useValue(approvals.glass);
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(BREAK_GLASS_DEFAULT_MINUTES);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Starting one asks for everything the account has, together (StrongProof.tsx): Core says what that is
  const proof = useStrongProof(glass.asks, open);
  useEffect(() => {
    if (open) setErr('');
  }, [open]);
  const shortReason =
    reason.trim().length < BREAK_GLASS_REASON_MIN ? t('approvals.needsReason', { min: BREAK_GLASS_REASON_MIN }) : undefined;
  // what Start still waits for, said on it
  const why = shortReason ?? proof.missing;
  /** `touch`: a touch of the key is the second step, in place of a code */
  const start = async (touch = false) => {
    if (busy || (touch ? !!(shortReason ?? proof.missingForKey) : !!why)) return;
    setErr('');
    setBusy(true);
    try {
      await write('StartBreakGlass', { reason: reason.trim(), minutes, ...(await proof.collect(touch)) });
      approvals.refresh();
      setReason('');
      onClose();
    } catch (e) {
      // no password and no second step: asked to sign in again, in that dialog
      if (asksToSignInAgain(e)) onClose();
      else setErr((e as Error).name === 'NotAllowedError' ? t('profile.itWasCancelledOrTook') : errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlertIcon aria-hidden="true" className="size-5 text-warning-text" />
            {t('approvals.breakGlass')}
          </DialogTitle>
          <DialogDescription>{t('approvals.breakGlassExplained')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel>{t('approvals.reason')}</FieldLabel>
            <Input value={reason} onChange={(e) => setReason(e.currentTarget.value)} placeholder={t('approvals.reasonExample')} />
            <FieldDescription>{t('approvals.reasonHint', { min: BREAK_GLASS_REASON_MIN })}</FieldDescription>
          </Field>
          <Count
            label={t('approvals.howLong')}
            value={minutes}
            onChange={setMinutes}
            min={1}
            max={glass.max_minutes}
            suffix={t('approvals.minutesShort')}
          />
          <StrongProofFields proof={proof} busy={busy} whyNotYet={shortReason} onTouch={() => void start(true)} />
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('approvals.cancel')}
          </Button>
          <Why why={busy ? undefined : why}>
            <Button data-break-glass="" disabled={busy} onClick={() => void start()}>
              {busy ? t('approvals.starting') : t('approvals.startBreakGlass')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
      {/* an account with no password and no second step starts one just after signing in: asked here when it is too old */}
      <SignInAgain />
    </Dialog>
  );
}

/** A clock for a window's time left: every second while one is open, read again when it runs out. */
function useLeft(glass: BreakGlass | null | undefined) {
  const [now, setNow] = useState(Date.now());
  const expires = glass?.expires_at;
  useEffect(() => {
    if (!expires) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (expires <= Date.now()) approvals.refresh();
    }, 1000);
    return () => clearInterval(timer);
  }, [expires]);
  return Math.max(0, (expires ?? 0) - now);
}
const two = (n: number) => String(n).padStart(2, '0');
// i18n-ignore: a clock's digits
const clockLeft = (ms: number) => `${two(Math.floor(Math.ceil(ms / 1000) / 60))}:${two(Math.ceil(ms / 1000) % 60)}`;

export async function endBreakGlass(id?: string): Promise<void> {
  try {
    await write('EndBreakGlass', id ? { id } : {});
    approvals.refresh();
  } catch (e) {
    toast.error(t('approvals.breakGlassDidNotEnd'), { description: errorText(e) });
  }
}

export function BreakGlassBanner() {
  const mine = useValue(approvals.glass).mine;
  const left = useLeft(mine);
  if (!mine) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="break-glass-band"
      // positioned, so it draws over the night sky (which the bar and the page draw over), as the bar does
      className="relative flex flex-wrap items-center gap-3 border-b border-warning/60 bg-warning/14 px-4 py-2 text-ui text-foreground"
    >
      <ShieldAlertIcon aria-hidden="true" className="size-4.5 shrink-0 text-warning-text" />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <b className="font-semibold">{t('approvals.breakGlassIsOn')}</b>
        {/* the reason is the admin's own words, in whatever language they wrote it */}
        <span className="min-w-0 text-muted-foreground">
          {t('approvals.whatYouDoNeedsNoApprovalReason')} <span translate="no">{mine.reason}</span>
        </span>
      </span>
      <span className="font-mono tabular-nums" title={t('approvals.timeLeft')}>
        {clockLeft(left)}
      </span>
      <Button variant="outline" size="xs" onClick={() => void endBreakGlass()}>
        {t('approvals.end')}
      </Button>
    </div>
  );
}

/** One open window's time left, as a row's words. */
export function GlassLeft({ glass }: { glass: BreakGlass }) {
  const left = useLeft(glass);
  return <span className="tabular-nums">{t('approvals.leftOfWindow', { time: duration(left) })}</span>;
}

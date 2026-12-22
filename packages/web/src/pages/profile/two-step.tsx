/**
 * Two-step sign-in on Your account › Sign-in. The card says where the account stands, from the one answer the sign-in
 * itself follows (Core's `two_step`, shared `twoStepStatus`): what the second step is today (an authenticator app, a
 * passkey, a security key, several), what the security policy asks of this person when it names them, and what is
 * still missing. Its buttons are the authenticator app's, on Etro's totp-setup and recovery-codes: Set up (your
 * password first) gives a code to scan and its key to type, and the six digits it shows turn it on as the sixth lands
 * (Core checks them); the recovery codes follow at once, kept (copy, download, new ones) until you tick that you saved
 * them. With an app, new recovery codes and removing it each ask for your password or a code first, as does making new
 * codes from the codes' own button. Passkeys and security keys are added in the card below.
 */
import { useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { AlertCircleIcon, CheckCircleIcon, ShieldCheckIcon } from '@/etro/ui/icons';
import { RecoveryCodes } from '@/etro/ui/recovery-codes';
import { TotpSetup } from '@/etro/ui/totp-setup';
import { toast } from '@/etro/ui/toast';
import { auth } from '../../lib/api';
import { useTrackDraft } from '../../lib/drafts';
import { Section } from '../../components/page';
import { dateTime } from '../../lib/format';
import { t } from '../../i18n';
import { act, Chip, Tile } from '../settings/kit';
import { asksPassword, hasKey, passwordWord, Reauth, words, type Me, type Proof } from './parts';

/** who issues the codes, as Core's link names it (its title) */
const issuerOf = (uri: string) => {
  try {
    return new URL(uri).searchParams.get('issuer') ?? '';
  } catch {
    return '';
  }
};

export function TwoStep({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  // they are not shown again: leaving without them asks first
  useTrackDraft(!!codes, undefined, true);
  const [asking, setAsking] = useState<null | 'on' | 'off' | 'codes'>(null);
  // the codes' own "Make new codes" waits on the proof dialog: settled by its answer
  const regenerating = useRef<{ resolve: (codes: string[]) => void; reject: (e: Error) => void } | null>(null);
  const proofArgs = { hasPassword: asksPassword(me), passwordLabel: passwordWord(me), hasKey: hasKey(me) };

  const begin = async (proof: Proof = {}) => {
    const r = await act(() => auth.post<{ secret: string; uri: string }>('totp/enroll', proof));
    if (r) setSetup(r);
    return !!r;
  };
  /** Core checks the six digits; a refusal is said in its words, and the cells clear for the next code */
  const verify = async (code: string) => {
    try {
      const r = await auth.post<{ recovery_codes: string[] }>('totp/confirm', { code });
      setCodes(r.recovery_codes);
      onChanged();
      return true;
    } catch (e) {
      toast.error(t('profile.thatCodeDidNotMatch'), { description: words(e) });
      return false;
    }
  };
  const newCodes = async (proof: Proof) => {
    const r = await act(() => auth.post<{ recovery_codes: string[] }>('totp/recovery-codes', proof));
    if (r) {
      if (regenerating.current) regenerating.current.resolve(r.recovery_codes);
      else setCodes(r.recovery_codes);
      regenerating.current = null;
    }
    return !!r;
  };
  const kept = () => {
    setSetup(null);
    setCodes(null);
  };

  // the authenticator app is this card's to set up and remove; whether two-step sign-in is on is the whole account's
  const app = !!me.totp_enabled;
  const status = me.two_step;
  // what a sign-in asks for after the first step, as one code the messages select on ("totp_passkey"; "none")
  const asks = status.asks.join('_') || 'none';
  const on = status.asks.length > 0;
  // other second steps stay when the app goes: said before it is removed, and after
  const others = status.has.some((k) => k !== 'totp');
  const busy = !!setup || !!codes;
  return (
    <Section
      id="profile-two-step"
      className="scroll-mt-24"
      title={t('profile.twoStepSignIn')}
      description={t('profile.aCodeFromAnApp')}
      actions={
        <>
          <span data-two-step-card={on ? 'on' : 'off'} data-two-step-asks={asks}>
            <Chip tone="quiet">{on ? t('profile.on') : t('profile.off')}</Chip>
          </span>
          {busy ? null : app ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setAsking('codes')} data-totp="codes">
                {t('profile.newRecoveryCodes')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAsking('off')} data-totp="off">
                {others ? t('profile.removeTheApp') : t('profile.turnOff')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => (asksPassword(me) || hasKey(me) ? setAsking('on') : void begin())}
              data-totp="set-up"
            >
              {others ? t('profile.addAnAuthenticatorApp') : t('profile.setUp')}
            </Button>
          )}
        </>
      }
    >
      {setup || codes ? (
        <div className="grid gap-6">
          {setup ? (
            <div className="grid gap-3" data-totp-setup="">
              <TotpSetup issuer={issuerOf(setup.uri)} account={me.username} secret={setup.secret} verify={(code) => verify(code)} />
              {codes ? null : (
                <Button variant="ghost" size="sm" className="justify-self-start" onClick={kept}>
                  {t('profile.cancel')}
                </Button>
              )}
            </div>
          ) : null}
          {codes ? (
            <div className="grid gap-3 border-t border-border pt-5 first:border-t-0 first:pt-0" data-recovery-codes="">
              <RecoveryCodes
                codes={codes}
                fileName="vigil-recovery-codes.txt" // i18n-ignore: a file's name
                title={t('profile.recoveryCodesTitle', { username: me.username })}
                regenerate={() =>
                  new Promise<string[]>((resolve, reject) => {
                    regenerating.current = { resolve, reject };
                    setAsking('codes');
                  })
                }
                onSaved={kept}
              />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-3">
          <div className="flex items-start gap-3">
            <Tile icon={ShieldCheckIcon} tone={on ? 'mark' : undefined} />
            <div className="grid min-w-0 gap-0.5">
              <span className="text-ui font-medium" data-two-step-is="">
                {on
                  ? t('profile.secondStepIs', { asks })
                  : me.has_password
                    ? t('profile.yourPasswordAloneSignsYou')
                    : t('profile.noSecondStep')}
              </span>
              <span className="text-ui text-muted-foreground">
                {on ? t('profile.secondStepLine', { n: status.asks.length }) : t('profile.withItOnSigningIn')}
              </span>
            </div>
          </div>
          {/* what the security policy asks of this person, and whether they have it: said only when it names them */}
          {status.required ? (
            <div className="flex items-start gap-3" data-two-step-policy={status.missing ? 'missing' : 'met'}>
              <Tile icon={status.missing ? AlertCircleIcon : CheckCircleIcon} tone={status.missing ? 'warn' : undefined} />
              <div className="grid min-w-0 gap-0.5">
                <span className="text-ui font-medium">{t('profile.policyAsks', { counts: status.counts })}</span>
                <span className="text-ui text-muted-foreground">
                  {status.missing
                    ? t('profile.policyMissing', { counts: status.counts, at: dateTime(status.deadline) })
                    : t('profile.policyMet')}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      )}
      <Reauth
        {...proofArgs}
        open={asking === 'on'}
        title={t('profile.setUpTwoStepSign')}
        body={t('profile.confirmItIsYouFirst')}
        confirm={t('profile.continue')}
        hasTotp={false}
        onClose={() => setAsking(null)}
        onConfirm={begin}
      />
      <Reauth
        {...proofArgs}
        open={asking === 'off'}
        title={others ? t('profile.removeTheAppTitle') : t('profile.turnOffTwoStepSign')}
        body={others ? t('profile.removeTheAppLine') : t('profile.yourPasswordAloneSignsYou2')}
        confirm={others ? t('profile.removeTheApp') : t('profile.turnOff')}
        hasTotp
        danger
        onClose={() => setAsking(null)}
        onConfirm={async (proof) => {
          const r = await act(() => auth.post('totp/disable', proof), others ? t('profile.appRemoved') : t('profile.twoStepSignInIs'));
          if (r) onChanged();
          return !!r;
        }}
      />
      <Reauth
        {...proofArgs}
        open={asking === 'codes'}
        title={t('profile.makeNewRecoveryCodes')}
        body={t('profile.theOldOnesStopWorking')}
        confirm={t('profile.makeNewCodes')}
        hasTotp
        onClose={() => {
          setAsking(null);
          // left without new codes: the codes' own button says the old ones still work
          regenerating.current?.reject(new Error('cancelled'));
          regenerating.current = null;
        }}
        onConfirm={newCodes}
      />
    </Section>
  );
}

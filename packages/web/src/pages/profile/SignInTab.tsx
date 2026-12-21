/**
 * Your account › Sign-in: what you do first, as sections (your password, the sign-in providers, two-step sign-in,
 * passkeys), and beside them how you sign in now (each way on or off, a press away from its section) and how each works.
 * `?section=password`, `sign-in`, `two-step` or `passkeys` opens the tab at that section (ProfilePage).
 */
import { useState, type FormEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { FingerprintIcon, KeyIcon, LockIcon, LogInIcon, QrCodeIcon, ShieldCheckIcon, IdCardIcon } from '@/etro/ui/icons';
import { PasswordInput } from '@/etro/ui/password-input';
import { auth } from '../../lib/api';
import { usePasswordRule, PASSWORD_WORDS } from '../../lib/sign-in-info';
import { useRead } from '../../lib/reads';
import { setQuery } from '../../lib/router';
import { useUser } from '../../lib/store';
import { dateTime } from '../../lib/format';
import type { Icon } from '../../lib/icons';
import { Columns, Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { t } from '../../i18n';
import { act, Tile } from '../settings/kit';
import { focusWanting, hasKey, HowRows, Reauth, Wants, type Me, type Proof } from './parts';
import { Passkeys, type PasskeyRow } from './passkeys';
import { Providers, type MyIdentities } from './providers';
import { SignInAgain } from '../../components/SignInAgain';
import { TwoStep } from './two-step';

export function SignInTab({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const passkeys = useRead(() => auth.get<PasskeyRow[]>('passkeys'), [], { fallback: [] });
  const mine = useRead(() => auth.get<MyIdentities>('sso/identities'), []);
  const user = useUser();
  const passwordSignIn = user?.password_sign_in !== false;
  const twoStep = user?.two_step;
  return (
    <Columns
      main={
        <>
          {passwordSignIn ? <Password me={me} onChanged={onChanged} /> : null}
          <Providers me={me} mine={mine} onChanged={onChanged} />
          {twoStep?.required && !twoStep.enrolled ? (
            <Notice tone="warn" icon={ShieldCheckIcon}>
              <strong className="font-medium">{t('security.twoStepAsked')}</strong>{' '}
              {t('security.twoStepAskedBy', { at: dateTime(twoStep.deadline) })}
              {/* the policy may ask for more than any second step: said, so the right thing is set up */}
              {twoStep.counts === 'device_bound'
                ? ` ${t('security.twoStepAskedBound')}`
                : twoStep.counts === 'phishing_resistant'
                  ? ` ${t('security.twoStepAskedKey')}`
                  : null}
            </Notice>
          ) : null}
          {/* the policy asks this person for their key and they have one: their app's code is no second step at sign-in */}
          {twoStep?.required && twoStep.enrolled && twoStep.counts !== 'any' && me.totp_enabled ? (
            <Notice tone="info" icon={ShieldCheckIcon}>
              <span data-app-code-not-taken="">{t('security.appCodeNotTakenAtSignIn')}</span>
            </Notice>
          ) : null}
          <TwoStep me={me} onChanged={onChanged} />
          <Passkeys me={me} keys={passkeys} onChanged={onChanged} />
          {/* asks when Core wants a fresh sign-in before a change here (an account with no password and no code) */}
          <SignInAgain />
        </>
      }
      side={
        <>
          <WaysIn
            me={me}
            passkeys={(passkeys.value ?? []).filter((k) => k.kind !== 'security_key').length}
            securityKeys={(passkeys.value ?? []).filter((k) => k.kind === 'security_key').length}
            passwordSignIn={passwordSignIn}
          />
          <Section title={t('profile.howLinkingWorks')}>
            <HowRows
              rows={[
                { icon: IdCardIcon, headline: t('profile.howLinkingIdentity'), line: t('profile.howLinkingIdentityLine') },
                {
                  icon: KeyIcon,
                  headline: t('profile.lastWayInStays'),
                  line: mine.value?.password_sign_in === false ? t('profile.passwordSignInOffLine') : t('profile.theLastWayInStaysLine'),
                },
              ]}
            />
          </Section>
          <Section title={t('profile.howItWorks')}>
            <HowRows
              rows={[
                { icon: QrCodeIcon, headline: t('profile.scanTheCode'), line: t('profile.withAnAuthenticatorAppIt') },
                { icon: LockIcon, headline: t('profile.enterACodeAfterYour'), line: t('profile.orUseAPasskeyInstead') },
                { icon: KeyIcon, headline: t('profile.keepTheRecoveryCodes'), line: t('profile.eachWorksOnceWhenYour') },
              ]}
            />
          </Section>
          <Section title={t('profile.howPasskeysWork')}>
            <HowRows
              rows={[
                { icon: FingerprintIcon, headline: t('profile.madeOnThisDevice'), line: t('profile.yourBrowserKeepsThePrivate') },
                { icon: LogInIcon, headline: t('profile.signInWithItAlone'), line: t('profile.noPasswordToTypeNothing') },
                { icon: ShieldCheckIcon, headline: t('profile.orAsTheSecondStep'), line: t('profile.afterYourPasswordInPlace') },
              ]}
            />
          </Section>
          <Section title={t('profile.howSecurityKeysWork')}>
            <HowRows
              rows={[
                { icon: KeyIcon, headline: t('profile.aKeyYouPlugInOrTap'), line: t('profile.aKeyYouPlugInOrTapLine') },
                { icon: ShieldCheckIcon, headline: t('profile.afterYourPasswordOnly'), line: t('profile.afterYourPasswordOnlyLine') },
              ]}
            />
          </Section>
        </>
      }
    />
  );
}

/** How you get in now: each way, on or off, a press away from its section. */
function WaysIn({
  me,
  passkeys,
  securityKeys,
  passwordSignIn,
}: {
  me: Me;
  passkeys: number;
  securityKeys: number;
  passwordSignIn: boolean;
}) {
  const way = (section: string, icon: Icon, on: boolean, headline: string, line: string) => ({ section, icon, on, headline, line });
  const ways = [
    passwordSignIn
      ? way(
          'password',
          KeyIcon,
          !!me.has_password,
          t('profile.password'),
          me.has_password ? t('profile.setChangingItSignsYou') : t('profile.notSet'),
        )
      : way('sign-in', LogInIcon, true, t('profile.signInProviders'), t('profile.passwordSignInOffLine')),
    way(
      'two-step',
      ShieldCheckIcon,
      !!me.totp_enabled,
      t('profile.twoStepCodes'),
      me.totp_enabled ? t('profile.onACodeFromYour') : t('profile.off'),
    ),
    way(
      'passkeys',
      FingerprintIcon,
      passkeys > 0,
      t('profile.passkeys'),
      passkeys ? t('profile.pkOtherPasskeysSignIn', { pk: passkeys }) : t('profile.noneYet'),
    ),
    // a security key is a second step, never a way in on its own: said as what it is, once there is one
    ...(securityKeys
      ? [way('security-keys', KeyIcon, true, t('profile.securityKeys'), t('profile.skOtherSecurityKeys', { sk: securityKeys }))]
      : []),
  ];
  return (
    <Section title={t('profile.howYouSignIn')} flush>
      <ul className="grid px-3 py-2" data-ways-in="">
        {ways.map((w) => (
          <li key={w.section}>
            <button
              type="button"
              onClick={() => setQuery({ section: w.section === 'security-keys' ? 'passkeys' : w.section })}
              className="flex w-full min-w-0 items-start gap-3 rounded-md px-2 py-2 text-start hover:bg-accent focus-visible:focus-ring"
            >
              <Tile icon={w.icon} tone={w.on ? 'mark' : undefined} />
              <span className="grid min-w-0 gap-0.5">
                <span className="text-ui font-medium">{w.headline}</span>
                <span className="text-ui text-muted-foreground">{w.line}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Your password: change it (the current one first), or set one; a directory user's password is the directory's. */
function Password({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [working, setWorking] = useState(false);
  /** a first password, for an account with a code or a key: asked for one before it is set */
  const [proving, setProving] = useState(false);
  // Change password always acts (the primary button is never disabled); a press with something
  // missing says what, under its field, and goes to the first one
  const [tried, setTried] = useState(false);
  const rule = usePasswordRule(next);
  const mismatch = !!again && again !== next;
  const wants = {
    current: me.has_password && !current ? t('profile.typeYourCurrentPassword') : undefined,
    next: rule.problem,
    again: mismatch ? t('profile.theTwoDoNotMatch') : !again ? t('profile.typeItAgain') : undefined,
  };
  const ready = !wants.current && !wants.next && !wants.again;
  // what a field says under it: the mismatch as you type, the rest once Change password was pressed
  const said = (k: keyof typeof wants) => ((k === 'again' && mismatch) || tried ? wants[k] : undefined);
  if (me.linked_logins?.Ldap)
    return (
      <Section id="profile-password" className="scroll-mt-24" title={t('profile.yourPassword')}>
        <p className="text-ui text-muted-foreground">{t('profile.youSignInWithYour')}</p>
      </Section>
    );
  const change = async (e: FormEvent) => {
    e.preventDefault();
    if (working) return;
    if (!ready) {
      setTried(true);
      focusWanting(e.currentTarget as HTMLFormElement);
      return;
    }
    if (!me.has_password && (me.totp_enabled || hasKey(me))) return setProving(true);
    await send();
  };
  const send = async (proof: Proof = {}) => {
    setWorking(true);
    // through /auth/password: every other session ends, this one keeps going with a fresh cookie
    const r = await act(
      () => auth.post('password', { ...proof, current: current || undefined, password: next }),
      me.has_password ? t('profile.passwordChanged') : t('profile.passwordSet'),
    );
    setWorking(false);
    if (r) {
      setCurrent('');
      setNext('');
      setAgain('');
      setTried(false);
      onChanged();
    }
    return !!r;
  };
  return (
    <Section
      id="profile-password"
      className="scroll-mt-24"
      title={me.has_password ? t('profile.changeYourPassword') : t('profile.setAPassword')}
      description={<span className="block first-letter:uppercase">{t('profile.signsYouOutEverywhereElse')}</span>}
    >
      <form className="grid max-w-md gap-4" onSubmit={(e) => void change(e)} data-password-form="">
        {/* the account's name, for the browser's password manager */}
        <input type="text" name="username" autoComplete="username" value={me.username} readOnly hidden />
        {me.has_password ? (
          <Field name="current" invalid={!!said('current')}>
            <FieldLabel>{t('profile.currentPassword')}</FieldLabel>
            <PasswordInput
              value={current}
              onChange={(e) => setCurrent(e.currentTarget.value)}
              autoComplete="current-password"
              aria-invalid={!!said('current') || undefined}
              messages={PASSWORD_WORDS()}
            />
            <Wants words={said('current')} />
          </Field>
        ) : null}
        <Field name="new" invalid={!!said('next')}>
          <FieldLabel>{t('profile.newPassword')}</FieldLabel>
          <PasswordInput
            value={next}
            onChange={(e) => setNext(e.currentTarget.value)}
            autoComplete="new-password"
            aria-invalid={!!said('next') || undefined}
            messages={PASSWORD_WORDS()}
          />
          {said('next') ? <Wants words={said('next')} /> : rule.hint && <FieldDescription>{rule.hint}</FieldDescription>}
        </Field>
        <Field name="again" invalid={!!said('again')}>
          <FieldLabel>{t('profile.newPasswordAgain')}</FieldLabel>
          <PasswordInput
            value={again}
            onChange={(e) => setAgain(e.currentTarget.value)}
            autoComplete="new-password"
            aria-invalid={!!said('again') || undefined}
            messages={PASSWORD_WORDS()}
          />
          <Wants words={said('again')} />
        </Field>
        <div>
          <Button type="submit" working={working}>
            {me.has_password ? t('profile.changePassword') : t('profile.setPassword')}
          </Button>
        </div>
      </form>
      <Reauth
        open={proving}
        title={t('profile.setAPassword')}
        body={t('profile.setPasswordProof')}
        confirm={t('profile.setPassword')}
        hasPassword={false}
        hasTotp={!!me.totp_enabled}
        hasKey={hasKey(me)}
        onClose={() => setProving(false)}
        onConfirm={send}
      />
    </Section>
  );
}

import { createContext, useContext } from 'react';
import type { SignInInfo } from '@vigil/shared';
import { t } from '../i18n';

export type AuthInfo = SignInInfo | undefined;
export const SignInContext = createContext<AuthInfo>(undefined);

/** what a password field's eye and caps-lock note say (Etro's PasswordInput `words`) */
export const PASSWORD_WORDS = () => ({
  shown: t('login.passwordShown'),
  hidden: t('login.passwordHidden'),
  capsLock: t('login.capsLockIsOn'),
});

export function passwordHint(minimum: number | undefined) {
  return minimum ? t('login.atLeastPasswordMinLength', { password_min_length: minimum }) : undefined;
}

export function usePasswordRule(value: string) {
  const minimum = useContext(SignInContext)?.password_min_length;
  const hint = passwordHint(minimum);
  const problem = [...value].length < (minimum ?? 1) ? (hint ?? t('security.chooseAPassword')) : undefined;
  return { hint, problem };
}

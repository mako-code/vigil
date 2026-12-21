/**
 * The sign-in providers that are on, as the sign-in page knows them (a name and an icon each: /auth/info), read once
 * and kept: a session's method (`oidc:authentik`) is worded with the provider's name wherever sessions are listed.
 */
import { signal } from './signal';
import type { PublicSignInProvider } from '@vigil/shared';
import { auth } from './api';

const providers = signal<PublicSignInProvider[]>([]);
let asked = false;
const signInProviders = (): PublicSignInProvider[] => {
  if (!asked) {
    asked = true;
    // best-effort: a provider's name for the words; without it the provider's id is said
    void auth
      .info()
      .then((i: { providers?: PublicSignInProvider[] }) => providers.set(i?.providers ?? []))
      .catch(() => {});
  }
  return providers();
};

/** A provider's name by its id; one that is off or gone is named by its id. */
export const providerName = (id: string) => signInProviders().find((p) => p.id === id)?.name ?? id;

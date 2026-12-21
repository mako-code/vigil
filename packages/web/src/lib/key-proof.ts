/**
 * A touch of one of the account's own passkeys or security keys, as a proof that it is still its person: Core hands
 * out a challenge for this person and this purpose (`/auth/proof/options`), the browser asks for the key, and the
 * answer goes with the change as `assertion`. Thrown: the person cancelled, the key is not there, or Core refused
 * (the account has no key, or waits after too many wrong tries).
 */
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { auth } from './api';

/** `strong`: for break-glass and the super admin handover, whose proof takes only the keys that count for this person */
export async function proveWithKey(o: { strong?: boolean } = {}): Promise<unknown> {
  const options = await auth.post<PublicKeyCredentialRequestOptionsJSON>('proof/options', o.strong ? { strong: true } : {});
  return startAuthentication({ optionsJSON: options });
}

/**
 * "Sign in again first": what Core answers when an account with no password and no code from an authenticator asks to
 * change how it signs in (or to restore Core's database) with a session whose sign-in is more than ten minutes old
 * (`err.authExtra.signInAgainFirst`). For such an account the proof that it is still its person is a fresh sign-in,
 * so the page offers one: `components/SignInAgain.tsx` asks, signs out and lands back on the same page.
 *
 * A page that can get this refusal draws `<SignInAgain />` once; whatever catches the refusal asks
 * `asksToSignInAgain(e)` and says nothing more itself when that answers true (a page without the dialog says the
 * refusal in Core's words, as it says any other).
 */
import { signal } from './signal';

const SIGN_IN_AGAIN = 'err.authExtra.signInAgainFirst';

/** set while the dialog asks: the minutes Core's rule gives after a sign-in */
export const signInAgain = signal<{ minutes: number } | null>(null);

let hosts = 0;
/** A `<SignInAgain />` is drawn (until what this returns is called). */
export function hostSignInAgain(): () => void {
  hosts++;
  return () => {
    hosts--;
    if (hosts < 1) signInAgain.set(null);
  };
}

/** Whether `e` is that refusal and a dialog is there to ask: it now asks. */
export function asksToSignInAgain(e: unknown): boolean {
  const x = e as { code?: unknown; params?: { minutes?: unknown } } | null;
  if (!x || x.code !== SIGN_IN_AGAIN || hosts < 1) return false;
  signInAgain.set({ minutes: Number(x.params?.minutes) || 10 });
  return true;
}

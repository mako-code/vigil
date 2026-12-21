/**
 * A share link, read and opened (the page: SharePage.tsx; Core's side: modules/secret-shares.ts).
 *
 * The link is `/share/<id>#<key>`. The id names the encrypted value Core holds; the key (32 bytes, base64url) is in the
 * fragment, which a browser never sends. This module keeps the key in memory only: it is never written to storage, a
 * log, history state or the title, and it leaves the address once the link is spent (`forgetKey`).
 *
 * `openShare` is the one view: a GET of the page's own address that asks for JSON. Core deletes the value as it
 * answers, so it is called only when the person asks to see the secret, never as the page loads.
 */

const ID = /^[A-Za-z0-9_-]{22}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

export interface ShareLink {
  /** the page's own path, `/share/<id>`: where the one view is asked for */
  path: string;
  key: string;
}

/** The link in an address: undefined when its id or its key is missing or incomplete. */
export function readLink(at: { pathname: string; hash: string }): ShareLink | undefined {
  const id = at.pathname.split('/').filter(Boolean).pop() ?? '';
  const key = at.hash.slice(1);
  return ID.test(id) && KEY.test(key) ? { path: at.pathname, key } : undefined;
}

/** What asking for the one view came to. */
export type Opened =
  /** the value, decrypted here */
  | { is: 'shown'; value: string }
  /** opened already, expired, taken back by hand, or never there: Core answers all of them alike */
  | { is: 'used' }
  /** the saved secret it was made from changed or is gone, so Core took the link back */
  | { is: 'back' }
  /** Core gave the value, and this key does not open it: the link is spent all the same */
  | { is: 'bad' }
  /** this link is only for someone signed in to Vigil: nothing was spent */
  | { is: 'signin' }
  /** too many requests from this address in a minute: nothing was spent */
  | { is: 'slow' }
  /** no answer, or Core failed: try again */
  | { is: 'failed' };

/** the link is spent once Core has answered with any of these: its key has no further use */
export const spent = (o: Opened): boolean => o.is === 'shown' || o.is === 'used' || o.is === 'back' || o.is === 'bad';

const bytes = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/** AES-256-GCM as the sender wrote it (@vigil/shared share-link.ts): 12 bytes of nonce, then the ciphertext and its tag. */
async function decrypt(ciphertext: string, key: string, subtle: SubtleCrypto): Promise<string> {
  const raw = bytes(ciphertext);
  const k = await subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, k, raw.slice(12));
  return new TextDecoder().decode(plain);
}

/** Ask Core for the one view and decrypt it. The key goes nowhere but into `subtle`. */
export async function openShare(
  link: ShareLink,
  with_: { fetch: typeof fetch; subtle: SubtleCrypto } = { fetch: globalThis.fetch.bind(globalThis), subtle: globalThis.crypto.subtle },
): Promise<Opened> {
  let answer: Response;
  try {
    answer = await with_.fetch(link.path, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return { is: 'failed' };
  }
  if (answer.status === 401) return { is: 'signin' };
  if (answer.status === 429) return { is: 'slow' };
  if (answer.status >= 500) return { is: 'failed' };
  if (answer.status === 410) return { is: 'back' };
  if (!answer.ok) return { is: 'used' };
  try {
    const { ciphertext } = (await answer.json()) as { ciphertext: string };
    return { is: 'shown', value: await decrypt(ciphertext, link.key, with_.subtle) };
  } catch {
    return { is: 'bad' };
  }
}

/** The key leaves the address (and this entry of the tab's history): the link is spent, so nothing needs it again. */
export function forgetKey(): void {
  history.replaceState(null, '', location.pathname);
}

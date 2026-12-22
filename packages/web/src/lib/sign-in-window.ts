/**
 * Signing in through a provider while the page under the sign-in keeps what was typed on it: the provider opens in a
 * window of its own, and the page never leaves. Whoever signs in anywhere in this browser says so to its other windows
 * (they share the session's cookie), so each that waits under a sign-in can go on; the window opened for the provider
 * closes itself then.
 */
/** in the opened window's own storage: which page opened it. It is there again when the provider sends it back */
const MARK = 'vigil:sign-in-window';
const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('vigil:signed-in');
let opened: { id: string; window: Window } | undefined;

/** Open the provider beside the page. False when the browser blocked the window. Call it from the press itself. */
export function openSignIn(href: string): boolean {
  closeSignIn();
  const [width, height] = [520, 720];
  const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
  const top = Math.round(window.screenY + (window.outerHeight - height) / 2);
  // empty first: it is this origin's until it goes to the provider, so it can be marked
  const win = window.open('', '_blank', `popup,width=${width},height=${height},left=${left},top=${top}`);
  if (!win || win.closed) return false;
  const id = `${Date.now()}-${Math.random()}`;
  try {
    win.sessionStorage.setItem(MARK, id);
    // the provider's page gets no hold on this one
    win.opener = null;
  } catch {}
  opened = { id, window: win };
  win.location.href = new URL(href, window.location.href).href;
  return true;
}

/** The sign-in is over: the window opened for it goes. */
export function closeSignIn() {
  opened?.window.close();
  opened = undefined;
}

/** This window is signed in: the browser's others hear it. True when it was only opened to sign in, and closes. */
export function tellSignedIn(): boolean {
  let id = '';
  try {
    id = sessionStorage.getItem(MARK) ?? '';
    sessionStorage.removeItem(MARK);
  } catch {}
  channel?.postMessage(id);
  if (id) window.close();
  return !!id;
}

/** Someone signed in in another window; `mine` when it is the one this page opened. */
export const onSignedIn = (heard: (mine: boolean) => void) =>
  channel?.addEventListener('message', (e) => heard(!!opened && e.data === opened.id));

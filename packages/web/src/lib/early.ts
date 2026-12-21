/**
 * The first reads of a fresh load, asked for by public/boot.js before the app's code is even read: who is signed in,
 * the sign-in's facts, and what the window draws beside them (the store's first reads). The code that would ask for
 * each takes its answer here instead, once (App, the store), so the window's first frame has it rather than asking for
 * it after the window is up.
 *
 * An early read is taken only with the params boot.js asked with (else it is asked again with the caller's); an answer
 * Core refused (nobody signed in yet, a session that may only set up two-step sign-in) or that never came is asked again
 * the usual way, through lib/api, which says what a refusal means. Nothing is kept beyond this page load.
 */
type Asked = Promise<Response>;
interface Early {
  auth: { me?: Asked; info?: Asked };
  reads: Record<string, { body: string; answer: Asked } | undefined>;
}
const early = (globalThis as { __vigilEarly?: Early }).__vigilEarly;

export const reloadDocument = (globalThis as { __vigilReload?: () => Promise<void> }).__vigilReload ?? (() => window.location.reload());

/** `/auth/me` or `/auth/info` as boot.js asked for it (once; undefined when it did not, or it was taken) */
export function earlyAuth(path: 'me' | 'info'): Asked | undefined {
  const asked = early?.auth[path];
  if (early) delete early.auth[path];
  return asked;
}

/**
 * A read's answer from boot.js's early ask when it asked with these params and Core answered it; else `ask()`, which
 * reads it now. Each early answer is taken once: a later read of the same is always asked anew.
 */
export function earlyRead<T>(name: string, params: object, ask: () => Promise<T>): Promise<T> {
  const asked = early?.reads[name];
  if (!asked) return ask();
  delete early!.reads[name];
  if (asked.body !== JSON.stringify(params)) return ask();
  return asked.answer.then(
    (r) => (r.ok ? (r.json() as Promise<T>).catch(ask) : ask()),
    () => ask(),
  );
}

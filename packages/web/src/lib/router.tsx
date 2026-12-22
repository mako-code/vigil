/**
 * Vigil's router and page stage. One page is on screen at a time; a new address draws its page in place of the last.
 *
 *   - a page change keeps the current page visible until the new page is ready, with no entrance animation;
 *   - a thing becoming its page (an app row → the app): the row grows into the page's header, a native view transition
 *     between the element that wears `data-morph-key="<key>"` and the page header that wears the same key (PageHeader
 *     `morphKey`); back, the header goes home into its row. The page's chunk is fetched first, so the header is drawn in
 *     the transition's own frame;
 *   - a tab change on a page: Etro's tabs glide their indicator; the body rises a few px (styles/motion.css);
 *   - Reduce motion (the system's, or Etro's `data-paradigm="reduced"`): every page and tab is there at once, a morph too.
 */
import {
  createContext,
  Suspense,
  use,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ComponentType,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { signal, useValue } from './signal';
import { createPageAccess, PageAccessContext } from './access';
import { createPageReads, PageReadsContext } from './reads';
import { anyDirty, isForced, mayLeave } from './drafts';
import { preloadable } from '../i18n/lazy';
import { Boundary } from './Boundary';
import { pathParam } from './paths';

/* ---------------------------------------------------------------- pages in chunks of their own */

type Chunk<P> = () => Promise<ComponentType<P>>;
/** A page that is a chunk of its own: `page(() => import('./pages/AppPage'), 'AppPage')`. */
export interface PageRef<P = any> {
  chunk: Chunk<P>;
}

export function page<K extends string, M extends Record<K, ComponentType<any>>>(
  load: () => Promise<M>,
  name: K,
): PageRef<ComponentProps<M[K]>> {
  const chunk = preloadable(async () => (await load())[name]);
  return { chunk };
}

/** A destination can change the window's navigation as well as its page. Prepare both before switching. */
type NavigationLoader = (pathname: string) => Promise<void> | undefined;
let loadNavigation: NavigationLoader | undefined;
export function setNavigationLoader(loader: NavigationLoader) {
  loadNavigation = loader;
}

/**
 * The chunks at `pathname`, fetched now: settles once the page can be drawn at once (its code and its words
 * are here), or its chunk failed (the stage then says so). A fresh load asks for it with its first reads and draws the
 * window when it is here (App), so the window's first frame has the page in it: a page drawn before its chunk came
 * would show the stage's empty fallback, and React holds a fallback on screen a while (up to 300 ms) before the page
 * replaces it.
 */
export function preparePage(pathname: string, shell?: Promise<unknown>): Promise<void> {
  const m = match(pathname);
  // On first load the shell registers the Settings navigation loader. Start fetching the page in parallel.
  const view = m?.route.target.chunk();
  const navigation = shell ? shell.then(() => loadNavigation?.(pathname)) : loadNavigation?.(pathname);
  return Promise.all([view, navigation]).then(
    () => {},
    () => {},
  );
}

// Fetch a link's code and translations on intent. No API reads until the user actually visits.
function warmLink(a: HTMLAnchorElement) {
  if (a.origin === window.location.origin && !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) {
    void preparePage(a.pathname);
  }
}

/* ---------------------------------------------------------------- the routes */

/**
 * the reads a page asks for as it is first drawn, by the path's params and who is signed in (`/auth/me`'s user): each
 * `[name, params]` exactly as the page asks, and only what that person's page will ask (an admin's page, for an admin)
 */
export type FirstReads = (params: Record<string, string>, me: { admin?: boolean; super_admin?: boolean }) => Promise<void>[];
interface Route {
  path: string;
  pattern: RegExp;
  keys: string[];
  target: PageRef;
  /** props the page always gets (a list's type) */
  props: Record<string, unknown>;
  first?: FirstReads;
}
const routes: Route[] = [];

/**
 * Register a route: `route('/apps/:id', AppPage)`; the page gets the path's params (`id`) and `props` as its props.
 * `first`: the reads the page asks for as it is drawn, asked for ahead on a fresh load (`readFirst`).
 */
export function route(path: string, target: PageRef, props: Record<string, unknown> = {}, first?: FirstReads) {
  const keys: string[] = [];
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')).replace(/\/$/, '') + '/?$');
  routes.push({ path, pattern, keys, target, props, first });
}

/**
 * The first reads of the page at `pathname` (its route's `first`), asked for now (lib/api `readAhead`): a fresh load
 * asks once Core has said who is signed in, beside the page's chunk, so the page's first draw has them. Settles when
 * every one is answered or failed.
 */
export function readFirst(pathname: string, me: { admin?: boolean; super_admin?: boolean }): Promise<void> {
  const m = match(pathname);
  const reads = m?.route.first?.(m.params, me) ?? [];
  return Promise.all(reads).then(() => {});
}

function match(pathname: string): { route: Route; params: Record<string, string> } | null {
  for (const r of routes) {
    const m = pathname.match(r.pattern);
    if (!m) continue;
    const params: Record<string, string> = {};
    for (const [index, key] of r.keys.entries()) {
      const value = pathParam(m[index + 1]);
      if (value === undefined) return null;
      params[key] = value;
    }
    return { route: r, params };
  }
  return null;
}

/* ---------------------------------------------------------------- where the app is */

export type Loc = { pathname: string; search: string; hash: string };
const here = (): Loc => ({ pathname: window.location.pathname, search: window.location.search, hash: window.location.hash });
/** where the app is (`location()` anywhere, `useLocation()` in a component) */
export const location = signal<Loc>(here());
export const useLocation = () => useValue(location);
/** the address's query, in a component */
export function useQuery(): URLSearchParams {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search), [search]);
}
export const query = () => new URLSearchParams(location().search);

// Most query changes only switch filters or tabs. These two forms own separate drafts and replace one another.
function leavesPage(from: Loc, to: Pick<Loc, 'pathname' | 'search'>) {
  const image = (search: string) => new URLSearchParams(search).get('from') === 'image';
  // Your account's tabs: recovery codes on screen go with theirs
  const tab = (search: string) => new URLSearchParams(search).get('tab');
  return (
    from.pathname !== to.pathname ||
    (from.pathname === '/apps/new' && image(from.search) !== image(to.search)) ||
    (from.pathname === '/profile' && tab(from.search) !== tab(to.search))
  );
}

export const prefersReducedMotion = () =>
  document.documentElement.dataset.paradigm === 'reduced' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

type ViewTransitionDoc = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void>; ready: Promise<void> };
};
const MORPH = 'vigil-morph';
/**
 * On <html> while a morph plays: styles/motion.css hides the old page's picture by it, for that transition alone. Etro
 * plays its own changes as view transitions too (a colour pair, the theme) and draws the old page under the new one.
 */
const MORPH_ATTR = 'data-vigil-morph';
/** the morph playing now: one that was cut short by the next leaves the mark to it */
let morphing: object | null = null;
// A slower import must never replace a newer navigation, even inside a delayed view transition.
let navigation = 0;

/**
 * Draw a new address. With `key` and `from`, the element `from` grows into the new page's element that wears the
 * same `data-morph-key` (a view transition; skipped under Reduce motion and where the browser has none).
 */
async function show(to: Loc, how: { push?: boolean; replace?: boolean; key?: string; from?: HTMLElement | null }) {
  const request = ++navigation;
  // Keep the old page and its navigation together until both parts of the destination are ready.
  await preparePage(to.pathname);
  if (request !== navigation) return;
  const commit = () => {
    if (request !== navigation) return;
    if (how.push) history.pushState({ key: how.key }, '', to.pathname + to.search + to.hash);
    else if (how.replace) history.replaceState({ key: how.key }, '', to.pathname + to.search + to.hash);
    location.set(to);
  };
  const doc = document as ViewTransitionDoc;
  const from = how.from?.isConnected ? how.from : null;
  if (!how.key || !from || !doc.startViewTransition || prefersReducedMotion()) return commit();
  const key = how.key;
  from.style.viewTransitionName = MORPH;
  let target: HTMLElement | null = null;
  const root = document.documentElement;
  root.setAttribute(MORPH_ATTR, '');
  const t = doc.startViewTransition(() => {
    from.style.viewTransitionName = '';
    flushSync(commit);
    target = document.querySelector<HTMLElement>(`[data-morph-key="${CSS.escape(key)}"]`);
    if (target) target.style.viewTransitionName = MORPH;
  });
  morphing = t;
  // skipped (the next page change began before this one drew, the tab was hidden): `ready` rejects with an AbortError,
  // and the page has changed all the same
  t.ready.catch(() => {});
  void t.finished.finally(() => {
    if (target) target.style.viewTransitionName = '';
    if (morphing !== t) return;
    morphing = null;
    root.removeAttribute(MORPH_ATTR);
  });
}

/**
 * Go somewhere. `from`: the element this page grows from (it, or an ancestor, wears data-morph-key). With an unsaved
 * draft on the page, it asks first ("Leave without saving?", lib/drafts); `force` leaves without asking, for a page
 * whose resource has just been deleted or a draft just saved elsewhere.
 */
export function go(href: string, o: { from?: Element | null; replace?: boolean; force?: boolean } = {}) {
  const request = ++navigation;
  const url = new URL(href, window.location.origin);
  const was = location();
  if (url.pathname === was.pathname && url.search === was.search) return;
  if (!o.force && !isForced() && leavesPage(was, url)) {
    const from = o.from;
    void mayLeave().then(
      (ok) => ok && request === navigation && go(href, { ...o, from: from && from.isConnected ? from : null, force: true }),
    );
    return;
  }
  const src = (o.from as HTMLElement | null)?.closest?.<HTMLElement>('[data-morph-key]') ?? null;
  void show(
    { pathname: url.pathname, search: url.search, hash: url.hash },
    { push: !o.replace, replace: o.replace, key: src?.dataset.morphKey, from: src },
  );
}

/** Change the query (tabs, filters) without a page change. */
export function setQuery(params: Record<string, string | null | undefined>, replace = true) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  if (url.href !== window.location.href) navigation++;
  if (replace) history.replaceState(history.state, '', url);
  else history.pushState(history.state, '', url);
  location.set({ pathname: url.pathname, search: url.search, hash: url.hash });
}

window.addEventListener('popstate', () => {
  const request = ++navigation;
  const to = here();
  const was = location();
  if (leavesPage(was, to) && !isForced() && anyDirty()) {
    // back or forward with an unsaved draft: the address is put back while the person is asked; leaving goes on to
    // where they were going (the browser's own step cannot be cancelled, so it is taken again as an entry of ours)
    history.pushState(history.state, '', was.pathname + was.search + was.hash);
    void mayLeave().then((ok) => {
      if (!ok || request !== navigation) return;
      history.replaceState(history.state, '', to.pathname + to.search + to.hash);
      void back(to);
    });
    return;
  }
  void back(to);
});
/** back (or forward) from a thing's page to the list it came from: its header goes home into its row */
function back(to: Loc) {
  const header = document.querySelector<HTMLElement>('[data-morph-target][data-morph-key]');
  const key = header?.dataset.morphKey;
  return show(to, { key, from: header });
}

/** An anchor that navigates in place (and lets modified clicks open new tabs). `morph={false}`: no row-to-page growth. */
export function A({ morph, onClick, ...p }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; morph?: boolean }) {
  return (
    <a
      {...p}
      onFocus={(e) => {
        p.onFocus?.(e);
        warmLink(e.currentTarget);
      }}
      onPointerEnter={(e) => {
        p.onPointerEnter?.(e);
        if (e.pointerType === 'mouse') warmLink(e.currentTarget);
      }}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0 || p.target === '_blank') return;
        if (/^https?:\/\//.test(p.href) && !p.href.startsWith(window.location.origin)) return;
        e.preventDefault();
        go(p.href, { from: morph === false ? null : e.currentTarget });
      }}
    />
  );
}

/**
 * The page's tab from ?tab=: one of `ids` (the tabs the page shows this person now), else the first. An unknown tab,
 * or one the person may not open, lands on the page's first tab instead of an empty body.
 */
export function useTab<T extends string>(ids: readonly T[]): T {
  const t = useQuery().get('tab') as T;
  return ids.includes(t) ? t : ids[0]!;
}

/* ---------------------------------------------------------------- the stage */

/** the error page's "Try again": draws the page that failed anew */
const RetryContext = createContext<() => void>(() => {});
export const useRetryPage = () => useContext(RetryContext);

function Loaded({ chunk, props }: { chunk: Chunk<any>; props: Record<string, unknown> }) {
  const C = use(chunk());
  return <C {...props} />;
}

export function Stage(p: { notFound: (error?: unknown) => ReactNode; loading: ReactNode; readNotice: ReactNode }) {
  const { pathname } = useLocation();
  const [attempt, setAttempt] = useState(0);
  const m = match(pathname);
  return (
    <PageSlot key={`${pathname}#${attempt}`}>
      <RetryContext.Provider value={() => setAttempt((n) => n + 1)}>
        <Boundary fallback={(e) => p.notFound(e)}>
          {p.readNotice}
          <Suspense fallback={p.loading}>
            {!m ? p.notFound() : <Loaded chunk={m.route.target.chunk} props={{ ...m.params, ...m.route.props }} />}
          </Suspense>
        </Boundary>
      </RetryContext.Provider>
    </PageSlot>
  );
}

/** One page on the stage, with what its parts share: the person's level on its resource and its failed reads. */
function PageSlot({ children }: { children: ReactNode }) {
  const access = useMemo(createPageAccess, []);
  const reads = useMemo(createPageReads, []);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.closest('[data-slot=page-shell-scroll]')?.scrollTo?.({ top: 0 });
  }, []);
  return (
    <div ref={el} className="page-slot" data-page-slot="">
      <PageAccessContext.Provider value={access}>
        <PageReadsContext.Provider value={reads}>{children}</PageReadsContext.Provider>
      </PageAccessContext.Provider>
    </div>
  );
}

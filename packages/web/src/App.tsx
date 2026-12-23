/**
 * Vigil: who you are first (sign in, or make the first account on a new install), then the window. The root reads the
 * language and the catalogs (useWords), so a switch, or a page's words arriving, draws every word again in place.
 */
import { SignInContext, type AuthInfo } from './lib/sign-in-info';
import { lazyTranslated, preloadable } from './i18n/lazy';
import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react';
import { auth, type CurrentUser, setRestrictedHandler, setUnauthorizedHandler, write } from './lib/api';
import { setCoreDefault, setLanguageSaver, useWords } from './i18n';
import { approvals } from './lib/approvals';
import { earlyAuth } from './lib/early';
import { connected, onLiveRefresh, reconnectNow, setRefusedHandler, startLive } from './lib/live';
import { preparePage, readFirst } from './lib/router';
import { signal, useValue } from './lib/signal';
import { forgetSecrets } from './lib/secrets';
import { onSignedIn, tellSignedIn } from './lib/sign-in-window';
import { store, useUser } from './lib/store';
import { useDialogFocusLabels } from './lib/dialog-focus';
import { startWorker } from './lib/pwa';
import { sayNotSaved } from './lib/saved';
import { Unreachable } from './pages/Unreachable';
import './routes';

const loadShell = preloadable(() => import('./shell/Shell'));
const loadLogin = preloadable(() => import('./pages/Login'));
const SignInOver = lazyTranslated(() => import('./components/SignInOver').then((m) => ({ default: m.SignInOver })));
const EnrolGate = lazyTranslated(() => import('./pages/EnrolGate').then((m) => ({ default: m.EnrolGate })));

/** the session ended while the window was open: the sign-in is asked for over it, so nothing typed there is lost */
const ended = signal(false);
/** how often it has: a sign-in answers the ending it was asked for */
let endings = 0;
const sessionOver = () => {
  const user = store.user();
  if (!user || user.restricted) return store.setUser(null);
  if (ended()) return;
  endings++;
  ended.set(true);
  forgetSecrets();
};
setUnauthorizedHandler(sessionOver);
// a Core that is down, or a proxy answering for it, says nothing about the session: only Core's own "nobody" does
setRefusedHandler(() => {
  if (store.user() && !ended())
    auth.me().then(
      // (someone else's session is not this window's either)
      (me) => (me && me.id === store.user()?.id) || sessionOver(),
      () => {},
    );
});
/** signed in again over the page: it goes on, for the same person as it was (App draws the shell anew for another) */
function goOn(me: CurrentUser, live = false) {
  store.setUser(me);
  ended.set(false);
  if (me.restricted) return;
  if (!live) reconnectNow();
  boot();
}
/**
 * The browser may be signed in again by another of its windows. The same person's page goes on by itself. Someone else
 * who signed in elsewhere leaves this page, and what was typed on it, waiting for its own person; only through the
 * window this page opened (`mine`) do they take its place, as they do by signing in here. `live`: the socket has just
 * opened with the new session.
 */
const resume = (mine = false, live = false) => {
  if (!ended()) return;
  auth.me().then(
    (me) => {
      if (me && ended() && (mine || (me.id === store.user()?.id && !me.restricted))) goOn(me, live);
    },
    () => {},
  );
};
onSignedIn((mine) => resume(mine));
connected.subscribe(() => connected() === 'open' && resume(false, true));
document.addEventListener('visibilitychange', () => document.hidden || resume());
// the grace ran out while the app was open: who am I says so, and the app shows only the way to set two-step up
setRestrictedHandler(
  () =>
    void auth
      .me()
      .then((me) => me?.restricted && store.setUser(me))
      .catch(() => {}),
);
// a refused save of the language is said (the choice is worn here at once either way)
// (a session that may only set two-step up may save nothing: the choice stays in this browser)
setLanguageSaver((language) => (store.user()?.restricted ? Promise.resolve() : write('SetUserLanguage', { language }).catch(sayNotSaved)));

/** the signed-in window's live parts start once, for a full session */
function boot() {
  startLive();
  void store.refreshAll();
  approvals.start();
}

/**
 * The page at the address the app was opened on, fetched after sign-in alongside the first reads
 * (public/boot.js): the window is first drawn with it in (router `preparePage`), never as a window with an empty pane
 * that the page fills a moment later. Then the page's own first reads (routes.tsx, router `readFirst`), asked for as
 * soon as Core has said who is signed in, so the page is drawn with what it shows. Each waited for only so long
 * (FIRST_PAGE_WAIT_MS for the page's code, FIRST_READS_WAIT_MS more for its reads): on a network or a Core that slow,
 * the window comes first and the rest follows as it arrives.
 */
const FIRST_PAGE_WAIT_MS = 2000;
const FIRST_READS_WAIT_MS = 150;
const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const windowReady = (reads: Promise<void>) =>
  Promise.race([
    preparePage(window.location.pathname, loadShell()).then(() => Promise.race([reads, after(FIRST_READS_WAIT_MS)])),
    after(FIRST_PAGE_WAIT_MS),
  ]);

const waiting = <div className="h-dvh bg-background" aria-busy="true" />;

export function App() {
  return (
    <Suspense fallback={waiting}>
      <Session />
    </Suspense>
  );
}

function Session() {
  // every word follows the language and the catalogs (i18n/index.tsx)
  const { locale } = useWords();
  useDialogFocusLabels(locale);
  const user = useUser();
  const over = useValue(ended);
  const ending = endings;
  // sign-ins over the page whose session did not last until the page went on: the next one starts afresh
  const [lost, setLost] = useState(0);
  const [info, setInfo] = useState<AuthInfo>();
  const [infoFailed, setInfoFailed] = useState(false);
  const [checked, setChecked] = useState(false);
  // Core did not answer (offline, or Core down): say so, never the sign-in page or anything from before
  const [unreachable, setUnreachable] = useState(false);
  const [trying, setTrying] = useState(false);
  const infoRequest = useRef(0);
  // a sign-in asked for after this page was signed in is drawn from the ways in there are now, not from those of when
  // the page was opened (the first password is changed by then, a provider may have been added)
  const asks = over || !user;
  const [asked, setAsked] = useState(asks);
  const [asksAnew, setAsksAnew] = useState(false);
  if (asks !== asked) {
    setAsked(asks);
    setAsksAnew(asks);
  }
  const readInfo = useCallback(() => {
    const request = ++infoRequest.current;
    auth.info(earlyAuth('info')).then(
      (next) => {
        if (request !== infoRequest.current) return;
        setCoreDefault(next.default_language);
        setInfo(next);
        setInfoFailed(false);
        setAsksAnew(false);
      },
      () => {
        if (request !== infoRequest.current) return;
        setInfoFailed(true);
        setAsksAnew(false);
      },
    );
  }, []);
  const who = useCallback(async () => {
    setTrying(true);
    try {
      const me = await auth.me(earlyAuth('me'));
      setUnreachable(false);
      // the window a sign-in over another page opened for the provider: it closes here, with nothing drawn in it
      if (me && !me.restricted && tellSignedIn()) await after(1000);
      store.setUser(me);
      if (!me) {
        // Settle the form before first paint. The view boundary handles a failed import when use() reads it.
        await loadLogin().catch(() => {});
      } else if (!me.restricted) {
        boot();
        await windowReady(readFirst(window.location.pathname, me));
      }
    } catch {
      setUnreachable(true);
    } finally {
      setTrying(false);
      setChecked(true);
    }
  }, []);
  useEffect(() => {
    startWorker();
    readInfo();
    void who();
    return onLiveRefresh(
      (e) => e.type === 'run' && e.run.operation === 'UpdateSecurityPolicy' && e.run.status === 'Complete' && e.run.success,
      readInfo,
      50,
    );
  }, [readInfo, who]);
  useEffect(() => {
    if (!asksAnew) return;
    readInfo();
    // a Core that does not answer is no reason to leave the page uncovered
    const late = setTimeout(() => setAsksAnew(false), 3000);
    return () => clearTimeout(late);
  }, [asksAnew, readInfo]);

  if (!checked) return waiting;
  if (unreachable) return <Unreachable busy={trying} onRetry={() => (trying ? undefined : (infoFailed && readInfo(), void who()))} />;
  if (!info && !infoFailed) return waiting;
  if (!user) {
    if (asksAnew) return waiting;
    const { Login } = use(loadLogin());
    return (
      <Login
        info={info}
        onIn={async (u) => {
          // the full account as /auth/me gives it (what they may add, linked logins), the same shape as on reload
          const me = (await auth.me().catch(() => null)) ?? u;
          if (!me?.restricted && tellSignedIn()) await after(1000);
          if (!me?.restricted) await Promise.race([preparePage(window.location.pathname, loadShell()), after(FIRST_PAGE_WAIT_MS)]);
          store.setUser(me);
          if (!me?.restricted) boot();
        }}
      />
    );
  }
  if (user.restricted) return <EnrolGate info={info} onDone={() => (tellSignedIn(), boot())} />;
  const { Shell } = use(loadShell());
  return (
    <SignInContext value={info}>
      {/* a window for each person: someone else signing in over it finds nothing of the one before */}
      <Shell key={user.id} brand={info} />
      {over && !asksAnew ? (
        <Suspense fallback={null}>
          <SignInOver
            key={`${ending}-${lost}`}
            info={info}
            onIn={async (u) => {
              const me = await auth.me().catch(() => (ending === endings ? u : null));
              // that session is over again already: the page stays covered, and what was typed into a later sign-in stays
              if (!me) return void (ending === endings && setLost((n) => n + 1));
              // (its socket may have been quicker)
              if (ended()) goOn(me);
              if (!me.restricted) tellSignedIn();
            }}
          />
        </Suspense>
      ) : null}
    </SignInContext>
  );
}

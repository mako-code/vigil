/**
 * The window: Etro's PageShell (a docked sidebar sized by its seam on a desktop, a drawer under 840 px) with Vigil's
 * sidebar (shell/Sidebar: the mark, search, "Deploy an app", every place in its group with its count, Settings, the
 * account, whose menu ends with the "Built with Etro" credit), and beside it the page under Etro's TopBar (the crumbs, the connection,
 * Activity, alerts, the theme). The page's title rolls into the bar once its header scrolls away. On a phone, bottom
 * tabs: Dashboard, Apps, Servers, Alerts, and More, which opens the drawer (shell/PhoneTabs). Under the bar and the
 * page, in the pane's upper right, the night sky while the person keeps it on (components/sky: its code is a chunk of
 * its own, fetched once the sky is on). While the person's break-glass window is open, its band sits under the bar,
 * over every page: what it is for, the time left, End (components/Approvals `BreakGlassBanner`, fetched then too).
 *
 * Keys: ⌘K the command bar, G then a letter a place (lib/go-keys), ⌘⇧L dark and light, Shift+/ the shortcut sheet,
 * ⌘\ the sidebar (PageShell's own).
 */
import { lazyTranslated } from '../i18n/lazy';
import { OptionalArt } from '../lib/Boundary';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { PageShell, type PageShellApi } from '@/etro/ui/page-shell';
import { TopBar } from '@/etro/ui/top-bar';
import { Button } from '@/etro/ui/button';
import { ThemeToggle } from '@/etro/ui/theme-toggle';
import { PanelLeftIcon, SearchIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { placeOf, visit } from '../lib/places';
import { go, setNavigationLoader, Stage, useLocation } from '../lib/router';
import { useMediaQuery } from '../lib/media';
import { useValue } from '../lib/signal';
import { store, useUser } from '../lib/store';
import { watchPins } from '../lib/pins';
import { connected, starting } from '../lib/live';
import { approvals } from '../lib/approvals';
import { follow } from '../lib/go-keys';
import { availableKeys, navigationKeys } from '../lib/navigation-keys';
import { installFocusKeeper } from '../lib/focus';
import { remember } from '../lib/recent';
import { useDocumentTitle, usePageTitle } from '../lib/title';
import { ShellContext } from '../components/page';
import { makeSlot, PageSlotHost } from './PageSlotHost';
import { NotFound } from '../pages/NotFound';
import { DeletedNotice } from '../components/DeletedNotice';
import { PageReadNotice } from '../components/FaultNotice';
import { t } from '../i18n';
import { currentTheme, setTheme, sky, skyPlace, THEME_KEY, themeChoice } from '../theme';
import type { CoreBrand } from './Brand';
import { preloadSettingsNav, Sidebar } from './Sidebar';
import { Crumbs } from './Crumbs';
import { ActivityButton, AlertsButton } from './Popovers';
import { Omnibar } from './Omnibar';
import { PhoneTabs } from './PhoneTabs';
import { KeysSheet, LeaveGuard } from './Dialogs';
import { keysOpen, omniOpen, outside } from './state';

const NightSky = lazy(() => import('../components/sky/StarChart').then((m) => ({ default: m.NightSky })));
/** the break-glass band, fetched the first time a window of this person's is open (most never open one) */
const BreakGlassBanner = lazyTranslated(() => import('../components/Approvals').then((m) => ({ default: m.BreakGlassBanner })));

// The same preparation for a first load, a link, a keyboard shortcut and Back.
setNavigationLoader((pathname) => (placeOf(pathname) === 'settings' ? preloadSettingsNav() : undefined));

export function Shell({ brand }: { brand?: CoreBrand }) {
  const { pathname, search: query } = useLocation();
  const at = placeOf(pathname);
  const core = useValue(store.core) ?? brand;
  const account = useUser()?.id;
  // Save width changes only while the docked pane can be measured. A phone layout reports zero.
  const dockedLayout = useMediaQuery('(min-width: 840px)');
  useEffect(() => {
    if (!account) return;
    const stopPins = watchPins(account);
    const stopKeys = navigationKeys.watch(account);
    return () => {
      stopPins();
      stopKeys();
    };
  }, [account]);
  const title = usePageTitle();
  useDocumentTitle(title, core?.title);
  const search = useRef<HTMLButtonElement>(null);
  // the shell's own controls (its drawer, its scroll box), for the phone's tabs, which PageShell does not hand them
  const shellApi = useRef<PageShellApi | null>(null);
  // the page keeps its state when the window crosses the desktop width: PageShell draws its pane in a split view on a
  // desktop and bare under it, which would draw what it holds anew (an import under way back at its first step). The page
  // lives in a node of its own, drawn here, and moves into whichever slot PageShell draws (PageSlotHost)
  const page = useMemo(() => makeSlot('min-h-full'), []);
  const drafts = useMemo(() => makeSlot(), []);
  const draftSlot = <PageSlotHost slot={drafts} dock />;
  // the scroll box of whichever slot holds the page now
  const scroller = useMemo<RefObject<HTMLDivElement | null>>(
    () => ({
      get current() {
        return (shellApi.current?.scroller.current as HTMLDivElement | null | undefined) ?? null;
      },
    }),
    [],
  );
  // the sky's code is fetched once the sky is on, and kept (it fades itself out when turned off)
  const skyOn = useValue(sky);
  const place = useValue(skyPlace);
  const [skyWanted, setSkyWanted] = useState(skyOn);
  const glassOpen = !!useValue(approvals.glass).mine;
  useEffect(() => {
    if (skyOn) setSkyWanted(true);
  }, [skyOn]);
  const [titleShown, setTitleShown] = useState(true);
  useEffect(() => {
    setTitleShown(true);
  }, [pathname]);
  // the person is at this place: its group opens on it next time; a page with a name is one opened lately
  useEffect(() => {
    visit(at);
  }, [at]);
  // where Settings' "Back to Vigil" goes: the last page outside Settings
  useEffect(() => {
    if (at !== 'settings') outside.set(pathname + query);
  }, [at, pathname, query]);
  useEffect(() => {
    if (title) remember(pathname, title);
  }, [pathname, title, account]);

  useEffect(() => {
    const offFocus = installFocusKeeper();
    // G, then a letter: a place (lib/go-keys); ⌘K, ⌘⇧L, Shift+/
    let armed = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.defaultPrevented || e.isComposing) {
        armed = 0;
        return;
      }
      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable ||
          !!el.closest?.('.cm-editor, .xterm, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=combobox]'));
      const mod = e.metaKey || e.ctrlKey;
      if (mod || typing || e.altKey || e.key === '?') armed = 0;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        return omniOpen.set(true);
      }
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        return setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
      }
      if (!typing && !mod && !e.altKey && e.key === '?') {
        e.preventDefault();
        return keysOpen.set(true);
      }
      const r = follow(
        armed,
        { key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, typing },
        Date.now(),
        armed ? availableKeys() : undefined,
      );
      armed = r.armed;
      if (r.take) e.preventDefault();
      if (r.go) go(r.go.href);
    };
    window.addEventListener('keydown', onKey);
    return () => (window.removeEventListener('keydown', onKey), offFocus());
  }, []);

  return (
    <div className="h-dvh">
      <PageShell
        id="vigil"
        label={core?.title ?? 'Vigil' /* i18n-ignore: the product's name */}
        autoSaveId={account && dockedLayout ? `vigil:${account}` : undefined}
        onCommand={() => omniOpen.set(true)}
        sidebar={(api) => <Sidebar at={at} core={core} onSearch={() => omniOpen.set(true)} onGo={api.closeDrawer} />}
        dock={draftSlot}
        tabs={
          <>
            {draftSlot}
            <PhoneTabs
              at={at}
              onMore={() => shellApi.current?.toggleSidebar()}
              onTop={() => shellApi.current?.scroller.current?.scrollTo?.({ top: 0 })}
            />
          </>
        }
        topbar={(api) => {
          shellApi.current = api;
          return (
            <>
              {/* first in the pane, so the bar and the page draw over it */}
              {skyWanted ? (
                <OptionalArt>
                  <NightSky place={place} />
                </OptionalArt>
              ) : null}
              <TopBar
                label={t('shell.whereYouAre')}
                scroller={api.scroller}
                start={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={api.sidebarShown ? t('shell.hideSidebar') : t('shell.showSidebar')}
                    aria-keyshortcuts="Meta+\ Control+\"
                    onClick={api.toggleSidebar}
                  >
                    <PanelLeftIcon aria-hidden="true" />
                  </Button>
                }
                trail={<Crumbs title={title} />}
                title={title}
                titleShown={!titleShown}
                end={
                  <>
                    {api.mode !== 'desktop' ? (
                      <Button
                        ref={search}
                        variant="ghost"
                        size="icon"
                        aria-label={t('shell.searchAndCommands')}
                        onClick={() => omniOpen.set(true)}
                      >
                        <SearchIcon aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Connection />
                    <ActivityButton />
                    <AlertsButton />
                    <ThemeToggle
                      storageKey={THEME_KEY}
                      // it wears and keeps the theme itself, with its wash; the choice everyone reads follows
                      onThemeChange={(next) => themeChoice.set(next)}
                      label={t('shell.switchDarkAndLight')}
                    />
                  </>
                }
              />
              {/* while your break-glass window is open: under the bar, over every page, never scrolled away */}
              {glassOpen ? (
                <Suspense fallback={null}>
                  <BreakGlassBanner />
                </Suspense>
              ) : null}
            </>
          );
        }}
      >
        {() => <PageSlotHost slot={page} />}
      </PageShell>
      {createPortal(
        <ShellContext.Provider value={{ scroller, draftHost: drafts.host, onTitleShownChange: setTitleShown }}>
          <main id="page" className="min-h-full" data-page-scroll="">
            <Stage
              readNotice={
                <>
                  <DeletedNotice />
                  <PageReadNotice />
                </>
              }
              notFound={(e) => <NotFound error={e} />}
              loading={<div className="h-40" aria-busy="true" />}
            />
          </main>
        </ShellContext.Provider>,
        page.host,
      )}
      <Omnibar origin={search} />
      <KeysSheet />
      <LeaveGuard />
    </div>
  );
}

/**
 * how the socket to Core stands: a dot and its word (Live, Connecting…, Reconnecting…). While a fresh load's first
 * connection is made (lib/live `starting`) it holds its place unseen and says nothing, then shows Live in it.
 */
function Connection() {
  const c = useValue(connected);
  const quiet = useValue(starting) && c !== 'open';
  const word = c === 'open' || quiet ? t('parts.live') : c === 'connecting' ? t('parts.connectingDots') : t('parts.reconnectingDots');
  return (
    <span
      className={cn('mx-1 hidden items-center gap-1.5 text-meta text-muted-foreground sm:inline-flex', quiet && 'invisible')}
      title={t('shell.connection')}
      role="status"
      aria-hidden={quiet || undefined}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full', c === 'open' ? 'bg-foreground' : c === 'connecting' ? 'bg-muted-foreground' : 'bg-warning')}
      />
      {word}
    </span>
  );
}

/**
 * The sidebar (Etro's sidebar parts, in the PageShell's docked pane or its drawer under 840 px): Vigil's mark and name,
 * search (⌘K) and "Deploy an app", then every place of lib/places.ts in its group with its count (amber when something
 * there wants the person), Settings and the account at the foot (whose menu ends with the "Built with Etro" credit). The current place's
 * tint glides from row to row (Etro's SidebarMenuButton). Inside Settings, the settings' own navigation takes the
 * places' room, with "Back to Vigil" at its top (shell/SettingsNav: one vertical nav at a time); its code comes when
 * Settings is first opened or its link is focused. A group's name folds its places away and brings them back,
 * kept in this browser (`vigil:nav-folded`); the place you are in, folded away, lights its group's name.
 */
import { Suspense, use, useState } from 'react';
import { usePlatform } from '@/etro/hooks/use-platform';
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '@/etro/ui/sidebar';
import { Button } from '@/etro/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { PlusIcon, SearchIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { GROUPS, placeIcon, shownGroups } from '../lib/places';
import { useValue } from '../lib/signal';
import { store } from '../lib/store';
import { approvals } from '../lib/approvals';
import { secretCount } from '../lib/secret-api';
import { useMayDeployApp } from '../lib/attach';
import { A, go } from '../lib/router';
import { NEW_APP_MORPH } from '../lib/paths';
import { fmt, t } from '../i18n';
import { preloadable } from '../i18n/lazy';
import { Boundary } from '../lib/Boundary';
import { ReloadNotice } from '../components/ReloadNotice';
import { outside } from './state';
import { Account } from './Account';
import { Brand, type CoreBrand } from './Brand';

const FOLD_KEY = 'vigil:nav-folded';
// Keep every link at its full hit size. Give up space between groups first on shorter screens.
const groupPadding = 'py-1 [@media(max-height:55rem)]:py-0';
const readFolded = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const loadSettingsNav = preloadable(() => import('./SettingsNav'));

function SettingsFallback({ error, onGo }: { error: unknown; onGo: () => void }) {
  const back = useValue(outside);
  const name = useValue(store.core)?.title ?? 'Vigil';
  return (
    <>
      <A href={back} onClick={onGo} className="block p-4 text-sm underline">
        {t('shell.backTo', { name })}
      </A>
      <ReloadNotice error={error} message={t('app.reloadMenu')} />
    </>
  );
}

function SettingsNav({ onGo }: { onGo: () => void }) {
  const m = use(loadSettingsNav());
  return <m.SettingsNav onGo={onGo} />;
}
/** The router loads the settings navigation alongside the destination, also on the first visit. */
export const preloadSettingsNav = (): Promise<void> =>
  loadSettingsNav().then(
    () => {},
    () => {},
  );

export function Sidebar({ at, core, onSearch, onGo }: { at: string; core?: CoreBrand; onSearch: () => void; onGo: () => void }) {
  // every count follows what it counts
  useValue(store.lists);
  useValue(store.alerts);
  useValue(store.unseen);
  useValue(approvals.waiting);
  useValue(secretCount);
  const mayDeploy = useMayDeployApp();
  const platform = usePlatform();
  // read on every draw: a group's and a place's label are the language worn now (never kept from an earlier draw)
  const groups = shownGroups().filter((g) => g.id !== 'settings');
  const settings = GROUPS.find((g) => g.id === 'settings')!.items[0]!;
  const SettingsIcon = placeIcon('settings');
  const inSettings = at === 'settings';
  const [folded, setFolded] = useState(readFolded);
  const fold = (id: string, open: boolean) => {
    const next = open ? folded.filter((x) => x !== id) : [...new Set([...folded, id])];
    setFolded(next);
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify(next));
    } catch {}
  };
  return (
    <SidebarProvider shortcut={false} className="h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <SidebarHeader className="gap-3 px-3 pt-3 [@media(max-height:52rem)]:gap-2">
        <A
          href="/"
          morph={false}
          onClick={onGo}
          className="flex items-center gap-2 rounded-md px-1 py-1 outline-none focus-visible:focus-ring"
        >
          <Brand core={core} sidebar />
          {core?.version ? <span className="shrink-0 text-meta text-muted-foreground tabular-nums">v{core.version}</span> : null}
        </A>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            className="min-w-0 flex-1 justify-start gap-2 font-normal text-muted-foreground"
            aria-haspopup="dialog"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => {
              onGo();
              onSearch();
            }}
          >
            <SearchIcon aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">{t('shell.searchOrJump')}</span>
            {!platform.isMobile ? (
              <kbd aria-hidden="true" className="shrink-0 rounded-sm border border-border px-1 text-meta">
                {`${platform.modLabel}${platform.isApple ? '' : ' '}K`}
              </kbd>
            ) : null}
          </Button>
          {mayDeploy ? (
            <span data-morph-key={NEW_APP_MORPH}>
              <Button
                variant="secondary"
                size="icon"
                aria-label={t('shell.deployAnApp')}
                title={t('shell.deployAnApp')}
                onClick={(e) => {
                  onGo();
                  go('/apps/new', { from: e.currentTarget });
                }}
              >
                <PlusIcon aria-hidden="true" />
              </Button>
            </span>
          ) : null}
        </div>
      </SidebarHeader>
      {/* the places (or Settings' pages) scroll between the search and the foot; an edge with more beyond it shows a
          shade (styles/app.css .scroll-edge), so a cut row reads as more to scroll, never as the end */}
      <SidebarContent className="scroll-edge overflow-y-auto overscroll-contain">
        {inSettings ? (
          <Boundary fallback={(error) => <SettingsFallback error={error} onGo={onGo} />}>
            <Suspense fallback={null}>
              <SettingsNav onGo={onGo} />
            </Suspense>
          </Boundary>
        ) : (
          <nav aria-label={t('shell.places')}>
            {groups.map((g) => {
              const rows = (
                <SidebarMenu className="[@media(max-height:52rem)]:gap-0">
                  {g.items.map((p) => (
                    <PlaceRow
                      key={p.id}
                      id={p.id}
                      label={p.label}
                      href={p.href}
                      current={at === p.id}
                      count={p.count?.()}
                      warn={p.warn?.()}
                      onGo={onGo}
                    />
                  ))}
                </SidebarMenu>
              );
              // a group of its one place (Dashboard) has no name to fold by
              if (!(g.items.length > 1 || g.label !== g.items[0]?.label))
                return (
                  <SidebarGroup key={g.id} className={groupPadding}>
                    {rows}
                  </SidebarGroup>
                );
              const open = !folded.includes(g.id);
              const hereInside = !open && g.items.some((p) => p.id === at);
              return (
                <SidebarGroup key={g.id} className={groupPadding}>
                  <Collapsible open={open} onOpenChange={(o) => fold(g.id, o)}>
                    <SidebarGroupLabel className="p-0">
                      <CollapsibleTrigger
                        data-active={hereInside ? '' : undefined}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left outline-none hover:text-sidebar-foreground focus-visible:focus-ring',
                          hereInside && 'bg-selected text-sidebar-foreground',
                        )}
                      >
                        {g.label}
                        <CollapsibleIcon open={open} size={14} className="text-muted-foreground" />
                      </CollapsibleTrigger>
                    </SidebarGroupLabel>
                    <CollapsibleContent>{rows}</CollapsibleContent>
                  </Collapsible>
                </SidebarGroup>
              );
            })}
          </nav>
        )}
      </SidebarContent>
      <SidebarFooter className="gap-2 px-2 pb-3 [@media(max-height:52rem)]:gap-1">
        {inSettings ? null : (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton render={<A href={settings.href} morph={false} onClick={onGo} />}>
                <SettingsIcon aria-hidden="true" />
                <span>{settings.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
        <Account onGo={onGo} />
      </SidebarFooter>
    </SidebarProvider>
  );
}

function PlaceRow({
  id,
  label,
  href,
  current,
  count,
  warn,
  onGo,
}: {
  id: string;
  label: string;
  href: string;
  current: boolean;
  count?: number;
  warn?: number;
  onGo: () => void;
}) {
  const Icon = placeIcon(id);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={current} render={<A href={href} morph={false} onClick={onGo} />}>
        <Icon aria-hidden="true" />
        <span>{label}</span>
        {warn ? (
          <SidebarMenuBadge className="text-warning-text" title={t('shell.wantsYou', { n: warn })}>
            {fmt().int(warn)}
          </SidebarMenuBadge>
        ) : count ? (
          <SidebarMenuBadge>{count >= 100 ? '99+' : fmt().int(count)}</SidebarMenuBadge>
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

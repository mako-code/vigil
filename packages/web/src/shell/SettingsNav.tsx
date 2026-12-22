/**
 * Settings' own navigation, in the sidebar in place of the places while a settings page is open: one
 * vertical nav at a time. "Back to Vigil" at its top goes back to the page the person was on before
 * Settings; then the settings pages this person may open, in their five groups (shell/settings-pages), each with its
 * quiet fact, the current one lit (Etro's SidebarMenuButton glides its tint from row to row). In the drawer under
 * 840 px it is the drawer's content, as the places are. The current page's row is scrolled into sight when the page
 * changes (the nearest edge, so a row already in sight stays where it is).
 */
import { useEffect, useRef } from 'react';
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from '@/etro/ui/sidebar';
import { ArrowLeftIcon } from '@/etro/ui/icons';
import { A, useLocation } from '../lib/router';
import { useValue } from '../lib/signal';
import { store } from '../lib/store';
import { fmt, t } from '../i18n';
import { facts, isCurrentPage, refreshFacts, settingsGroups } from './settings-pages';
import { outside } from './state';

export function SettingsNav({ onGo }: { onGo: () => void }) {
  const { pathname } = useLocation();
  useValue(facts);
  useValue(store.tags);
  const core = useValue(store.core);
  const back = useValue(outside);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    refreshFacts();
  }, [pathname]);
  useEffect(() => {
    nav.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [pathname]);
  const name = core?.title ?? 'Vigil'; // i18n-ignore: the product's name
  return (
    <nav ref={nav} aria-label={t('settings.settingsPages')} data-settings-nav="">
      <SidebarGroup className="py-1">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton render={<A href={back} morph={false} onClick={onGo} data-back-to-vigil="" />}>
              <ArrowLeftIcon aria-hidden="true" />
              <span>{t('shell.backTo', { name })}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      {settingsGroups().map((g) => (
        <SidebarGroup key={g.id} className="py-1" role="group" aria-label={g.label?.() ?? t('settings.overview')}>
          {g.label ? <SidebarGroupLabel>{g.label()}</SidebarGroupLabel> : null}
          <SidebarMenu>
            {g.pages.map((p) => {
              const Icon = p.icon;
              const warn = p.warn?.();
              const fact = p.fact?.();
              return (
                <SidebarMenuItem key={p.id}>
                  <SidebarMenuButton isActive={isCurrentPage(p, pathname)} render={<A href={p.href} morph={false} onClick={onGo} />}>
                    <Icon aria-hidden="true" />
                    <span>{p.label()}</span>
                    {warn ? (
                      <SidebarMenuBadge className="text-warning-text" title={t('settings.waitingcountWaiting', { waitingCount: warn })}>
                        {fmt().int(warn)}
                      </SidebarMenuBadge>
                    ) : fact ? (
                      <SidebarMenuBadge>{fact}</SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </nav>
  );
}

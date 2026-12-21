/**
 * The page's name, as the page says it: the browser tab ("web · Vigil"), the crumbs' last entry and the top bar's title
 * once the header scrolls away all read it. A page names itself with `useTitle(name)` while it is mounted;
 * ResourceHeader and ListHeader (components/page.tsx) do it for the page from their `title` (or `titleText` when the
 * title is not plain text). It comes from the page's data, never from the page's DOM: a header holds a state chip, a
 * port, hidden words for screen readers, none of which belong in a name.
 */
import { useEffect } from 'react';
import { signal, useValue } from './signal';
import { useLocation } from './router';
import { t } from '../i18n';
import { ALL_PLACES, placeOf } from './places';

const named = signal<{ owner: object; title: string } | null>(null);

/** Name the page `title` while the calling component is mounted (undefined: not known yet). */
export function useTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const owner = {};
    named.set({ owner, title });
    return () => named.set((was) => (was?.owner === owner ? null : was));
  }, [title]);
}

/** The page's name (the dashboard is "Dashboard"; a page that has not named itself: its place's, else undefined). */
export function usePageTitle(): string | undefined {
  const { pathname } = useLocation();
  const n = useValue(named);
  if (pathname === '/') return t('app.dashboard');
  return n?.title ?? ALL_PLACES.find((p) => p.id === placeOf(pathname))?.label;
}

/** The tab's title: the page's name and Core's ("Apps · Vigil"). */
export function useDocumentTitle(page: string | undefined, brand: string | undefined) {
  useEffect(() => {
    const name = brand || 'Vigil'; // i18n-ignore: the product's name
    document.title = page ? `${page} · ${name}` : name;
  }, [page, brand]);
}

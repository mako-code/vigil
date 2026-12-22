/**
 * What Core's own pages share (the share link's page, the GitHub App hand-over): pages outside the app, each a
 * document and an entry of its own (vite.own.config.ts), served by Core under a policy of its own (own-pages.ts in
 * Core). They stand on the same ground as the sign-in page (pages/sign-in-frame): the wordmark over a flat card, the
 * version and Etro's credit quiet at the foot. No router, no session, no store, no service worker.
 */
import { StrictMode, type ComponentProps, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { EtroLocaleProvider } from '@/etro/lib/etro-locale';
import { BuiltWithEtro } from '@/etro/ui/built-with-etro';
import { Card } from '@/etro/ui/card';
import { EtroProvider } from '@/etro/ui/etro-provider';
import { cn } from '@/etro/lib/utils';
import type { Locale } from '@vigil/shared/i18n/locales';
import { VigilWordmark } from '../shell/VigilMark';

declare const __VIGIL_VERSION__: string;

/** the theme follows the system while the page is open, unless this browser wears one in Vigil (read only) */
function followSystemTheme() {
  const light = matchMedia('(prefers-color-scheme: light)');
  light.addEventListener('change', () => {
    let worn: string | null = null;
    try {
      worn = localStorage.getItem('vigil:theme');
    } catch {
      // a private window keeps nothing
    }
    if (worn !== 'dark' && worn !== 'light') document.documentElement.classList.toggle('dark', !light.matches);
  });
}

/**
 * Draw a page: under Etro's provider in Vigil's default colour pair, Etro's own words (a button's "Loading") in the
 * page's language. The theme is on <html> before the first paint (own-public/theme.js).
 */
export function mount(page: ReactNode, locale: Locale) {
  document.documentElement.lang = locale;
  followSystemTheme();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <EtroLocaleProvider locale={locale}>
        <EtroProvider palette="current" paradigm="balanced">
          {page}
        </EtroProvider>
      </EtroLocaleProvider>
    </StrictMode>,
  );
}

/** The ground, the wordmark, the page's one card and the foot: placed as the sign-in page's column, from the top. */
export function OwnPage({ card, children }: { card?: ComponentProps<typeof Card>; children: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col bg-background text-ui text-foreground">
      <main className="flex flex-1 items-start justify-center px-4 pt-10 pb-8 sm:px-6 sm:pt-28 sm:pb-24">
        <div className="grid w-full max-w-sm min-w-0 grid-cols-1 content-start gap-8 transition-opacity duration-(--etro-dur-reveal) starting:opacity-0 reduced:transition-none">
          <div className="flex items-center justify-center">
            <VigilWordmark className="h-10 text-foreground sm:h-11" />
          </div>
          {/* a flat card from a tablet's width up; on a phone the column stands on the ground itself */}
          <Card {...card} className={cn('gap-0 py-0 max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent sm:p-8', card?.className)}>
            {children}
          </Card>
        </div>
      </main>
      <footer className="flex items-center justify-center gap-3 px-6 py-5 text-meta text-muted-foreground">
        <span data-version="">v{__VIGIL_VERSION__}</span>
        <span aria-hidden="true" className="h-3 w-px bg-border" />
        <BuiltWithEtro variant="plain" size="sm" target="_blank" rel="noopener noreferrer" />
      </footer>
    </div>
  );
}

/** A step's name and what it asks, as the sign-in page says its own. */
export function Heading({ title, line }: { title: string; line: string }) {
  return (
    <div className="grid grid-cols-1 gap-1.5">
      <h1 data-title="" tabIndex={-1} className="text-display text-2xl text-balance break-words hyphens-auto outline-none">
        {title}
      </h1>
      <p className="text-body text-pretty text-muted-foreground">{line}</p>
    </div>
  );
}

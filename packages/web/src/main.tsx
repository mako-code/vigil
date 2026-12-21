/**
 * Boot: the styles (Tailwind, Etro's theme and Vigil's motion: styles/app.css), the theme and the colour pair the person
 * wears (public/boot.js put them on <html> before the first paint; theme.ts keeps them), the person's language's words
 * (English comes with the code; another language in chunks), then the app under Etro's provider, which wears the pair
 * and plays a change of it from the swatch pressed.
 */
import './styles/app.css';
import './styles/glass.css';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { EtroProvider } from '@/etro/ui/etro-provider';
import { Toaster } from '@/etro/ui/toast';
import { Boundary } from './lib/Boundary';
import { ReloadNotice } from './components/ReloadNotice';
import { App } from './App';
import { EtroLocaleProvider } from '@/etro/lib/etro-locale';
import { locale, wordsReady } from './i18n/t';
import { useValue } from './lib/signal';
import { followSystemTheme, pair, PAIRS, setPair, type Pair } from './theme';

/** Etro's provider in the pair the person wears (Etro's vivid tier: theme.ts) */
function Look({ children }: { children: ReactNode }) {
  const language = useValue(locale);
  const worn = useValue(pair);
  return (
    <EtroLocaleProvider locale={language}>
      <EtroProvider
        palette={worn}
        palettes={PAIRS}
        // a picker inside the provider (Etro's usePalette) chooses through theme.ts, which keeps the choice
        onPaletteChange={(p) => PAIRS.includes(p as Pair) && setPair(p as Pair)}
        paradigm="balanced"
        transition={{ palette: 'auto' }}
      >
        {children}
      </EtroProvider>
    </EtroLocaleProvider>
  );
}

if (!document.documentElement.hasAttribute('data-entry-failed')) {
  followSystemTheme();
  await wordsReady();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Look>
        <Boundary fallback={(error) => <ReloadNotice error={error} />}>
          <App />
        </Boundary>
        <Toaster />
      </Look>
    </StrictMode>,
  );
}

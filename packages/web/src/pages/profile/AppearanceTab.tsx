/**
 * Your account › Appearance: first what applies in this browser (the language, kept
 * with your account; the theme; the night sky; installing Vigil as an app, offered only when the browser offers it, by
 * hand on iPhone and iPad, or said once installed), then the colour: the pairs Vigil offers (theme.ts `PAIRS`), each a
 * swatch in its own two colours, worn by the whole app and kept on the account.
 */
import type { ReactNode } from 'react';
import { LOCALE_NAMES } from '@vigil/shared/i18n/locales';
import { Button } from '@/etro/ui/button';
import { CheckIcon, DownloadIcon, GlobeIcon, MonitorIcon, MoonIcon, SunIcon } from '@/etro/ui/icons';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { cn } from '@/etro/lib/utils';
import { useValue } from '../../lib/signal';
import {
  glass as glassSignal,
  pair,
  pairName,
  PAIRS,
  setGlass,
  setSky,
  setSkyPlace,
  sky as skySignal,
  skyPlace,
  themeChoice,
  usePickPair,
  wearTheme,
  type SkyPlace,
  type ThemeChoice,
} from '../../theme';
import { install, installByHand, installOffer, runningAsApp } from '../../lib/pwa';
import { Section } from '../../components/page';
import { choice, chooseLanguage, LOCALES, t } from '../../i18n';

/** A setting's row: what it is and a line on it, its control beside them (under them on a narrow screen). */
function PrefRow({ label, line, id, children }: { label: string; line?: string; id: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-8 gap-y-2 border-b border-border py-3 first:pt-0 last:border-b-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="grid min-w-0 gap-0.5">
        <span id={id} className="text-ui font-medium">
          {label}
        </span>
        {line ? <span className="text-ui text-muted-foreground">{line}</span> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function AppearanceTab() {
  const lang = useValue(choice);
  // the one theme choice the account menu, the top bar and the keys share (theme.ts): a change anywhere shows here
  const theme = useValue(themeChoice);
  const sky = useValue(skySignal);
  const place = useValue(skyPlace);
  const glass = useValue(glassSignal);
  const installed = useValue(runningAsApp);
  const worn = useValue(pair);
  const pick = usePickPair();
  return (
    <div className="grid max-w-[60rem] gap-5">
      <Section title={t('settings.inThisBrowser')}>
        <PrefRow id="ap-language" label={t('settings.language')} line={t('settings.languageLine')}>
          <SegmentedControl<string>
            aria-labelledby="ap-language"
            value={lang ?? 'browser'}
            onValueChange={(l) => chooseLanguage(l === 'browser' ? null : (l as (typeof LOCALES)[number]))}
            size="sm"
          >
            {LOCALES.map((l) => (
              <SegmentedControlItem key={l} value={l} lang={l}>
                {LOCALE_NAMES[l]}
              </SegmentedControlItem>
            ))}
            <SegmentedControlItem value="browser" title={t('shell.languageBrowserTitle')}>
              <GlobeIcon aria-hidden="true" />
              {t('shell.languageBrowser')}
            </SegmentedControlItem>
          </SegmentedControl>
        </PrefRow>
        <PrefRow id="ap-theme" label={t('settings.theme')} line={t('settings.darkLightOrAsThis')}>
          <SegmentedControl<ThemeChoice> aria-labelledby="ap-theme" value={theme} onValueChange={wearTheme} size="sm">
            <SegmentedControlItem value="light">
              <SunIcon aria-hidden="true" />
              {t('shell.light')}
            </SegmentedControlItem>
            <SegmentedControlItem value="dark">
              <MoonIcon aria-hidden="true" />
              {t('shell.dark')}
            </SegmentedControlItem>
            <SegmentedControlItem value="system">
              <MonitorIcon aria-hidden="true" />
              {t('shell.system')}
            </SegmentedControlItem>
          </SegmentedControl>
        </PrefRow>
        <PrefRow id="ap-sky" label={t('settings.nightSkyBehindTheWork')} line={t('settings.starsOnTheWindowS')}>
          <Switch checked={sky} onCheckedChange={setSky} aria-label={t('settings.nightSky')} data-sky-switch="" />
        </PrefRow>
        {sky ? (
          <PrefRow id="ap-sky-place" label={t('settings.skyPlace')} line={t('settings.skyPlaceLine')}>
            <SegmentedControl<SkyPlace>
              aria-labelledby="ap-sky-place"
              value={place}
              onValueChange={setSkyPlace}
              size="sm"
              data-sky-place=""
            >
              <SegmentedControlItem value="corner">{t('settings.skyCorner')}</SegmentedControlItem>
              <SegmentedControlItem value="center">{t('settings.skyCentred')}</SegmentedControlItem>
            </SegmentedControl>
          </PrefRow>
        ) : null}
        <PrefRow id="ap-glass" label={t('settings.translucentSurfaces')} line={t('settings.translucentSurfacesLine')}>
          <Switch checked={glass} onCheckedChange={setGlass} aria-labelledby="ap-glass" data-glass-switch="" />
        </PrefRow>
        {installOffer() ? (
          <PrefRow id="ap-install" label={t('settings.installVigilAsAnApp')} line={t('settings.itsOwnWindowAndIcon')}>
            <Button size="sm" variant="outline" onClick={() => void install()} data-install="">
              <DownloadIcon aria-hidden="true" />
              {t('settings.install')}
            </Button>
          </PrefRow>
        ) : !installed && installByHand() ? (
          <PrefRow id="ap-install" label={t('settings.installVigilAsAnApp')} line={t('settings.inSafariShareThenAdd')}>
            {null}
          </PrefRow>
        ) : null}
        {installed ? (
          <PrefRow id="ap-installed" label={t('settings.vigilIsInstalledAsAn')} line={t('settings.thisWindowIsTheApp')}>
            {null}
          </PrefRow>
        ) : null}
      </Section>
      <Section title={t('settings.wearingSchemename', { schemeName: pairName(worn) })} description={t('settings.accentLine')}>
        <div
          role="radiogroup"
          aria-label={t('settings.accentColour')}
          className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4"
          data-palettes=""
          onKeyDown={(e) => {
            const backward = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
            if (!backward && e.key !== 'ArrowRight' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const index = (PAIRS.indexOf(worn) + (backward ? -1 : 1) + PAIRS.length) % PAIRS.length;
            const next = e.currentTarget.querySelector<HTMLButtonElement>(`[data-palette-choice="${PAIRS[index]}"]`);
            next?.focus();
            next?.click();
          }}
        >
          {PAIRS.map((p) => {
            const on = p === worn;
            return (
              <Button
                key={p}
                type="button"
                variant="ghost"
                role="radio"
                tabIndex={on ? 0 : -1}
                aria-checked={on}
                data-palette-choice={p}
                onClick={(e) => pick(p, e)}
                className={cn(
                  'h-auto min-w-0 justify-start gap-2.5 rounded-lg border px-2.5 py-2 text-start text-ui font-normal',
                  on ? 'border-mark-edge bg-mark-wash' : 'border-transparent',
                )}
              >
                {/* the pair in its own colours: what you choose, and the system at work */}
                <span
                  data-palette={p}
                  aria-hidden="true"
                  className="relative grid size-7 shrink-0 place-items-center rounded-full bg-mark text-mark-foreground"
                >
                  {on ? <CheckIcon className="size-3.5" /> : null}
                  <span className="absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full bg-signal ring-2 ring-card" />
                </span>
                <span className="min-w-0 truncate">{pairName(p)}</span>
              </Button>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

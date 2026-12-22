/**
 * The account at the sidebar's foot: who is signed in and their role; pressed, a
 * popover with what they wear (the theme: light, dark or the system's; the colour pair: every one Vigil offers, as a
 * swatch in its own colour; the language: each by its own name, or the browser's) and what is theirs: Your account, Appearance (its tab), the keyboard shortcuts, the API reference, the
 * documentation Core serves, then sign out. Settings is not here: it configures Vigil for everyone, at the sidebar's
 * foot.
 */
import { useRef, useState, type ReactNode } from 'react';
import { LOCALE_NAMES } from '@vigil/shared/i18n/locales';
import { Popover, PopoverContent, PopoverTrigger } from '@/etro/ui/popover';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Button } from '@/etro/ui/button';
import { Separator } from '@/etro/ui/separator';
import { BuiltWithEtro } from '@/etro/ui/built-with-etro';
import { BookOpenIcon, ChevronsUpDownIcon, KeyboardIcon, LogOutIcon, PaletteIcon, UserIcon, CodeIcon } from '@/etro/ui/icons';
import { auth } from '../lib/api';
import { hangUp } from '../lib/live';
import { useValue } from '../lib/signal';
import { useUser } from '../lib/store';
import { go } from '../lib/router';
import { choice, chooseLanguage, LOCALES, t } from '../i18n';
import { pair, pairName, PAIRS, themeChoice, usePickPair, wearTheme, type ThemeChoice } from '../theme';
import { keysOpen } from './state';

/**
 * A press inside the menu while a change of colour pair (or theme) plays. Etro plays it as a view transition, during
 * which every press lands on <html>: to the popover that reads as a press outside it, and the menu closed under the
 * next swatch pressed. Etro's engine hands the press on to the swatch itself.
 */
function pressedWithin(e: Event, menu: HTMLElement | null): boolean {
  const root = document.documentElement;
  if (!menu || !(e instanceof MouseEvent) || e.target !== root || !root.hasAttribute('data-etro-transition')) return false;
  const r = menu.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

/** the person's role in the words the Users page uses (Super admin, Admin, Member) */
const roleWord = (u: any) => (u?.super_admin ? t('settings.superAdmin') : u?.admin ? t('settings.admin') : t('settings.member'));

export function Account({ onGo }: { onGo: () => void }) {
  const user = useUser();
  const lang = useValue(choice);
  const worn = useValue(pair);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const pick = usePickPair();
  // the theme chosen anywhere (theme.ts): the menu shows it, and sets it through the same signal
  const theme = useValue(themeChoice);
  const name = user?.username ?? t('shell.you');
  const close = () => (setOpen(false), onGo());
  const link = (href: string) => () => (close(), go(href));
  return (
    <Popover
      open={open}
      onOpenChange={(next, how) => {
        if (!next && how.reason === 'outside-press' && pressedWithin(how.event, menu.current)) return how.cancel();
        setOpen(next);
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left" />}>
        <span
          aria-hidden="true"
          className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-ui font-medium text-secondary-foreground"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="grid min-w-0 flex-1 leading-tight">
          <span className="truncate text-ui font-medium">{name}</span>
          <span className="truncate text-meta text-muted-foreground">{roleWord(user)}</span>
        </span>
        {/* the name a screen reader says holds the words on the button (WCAG 2.5.3), then what it opens */}
        <span className="sr-only">{t('shell.yourAccount')}</span>
        <ChevronsUpDownIcon aria-hidden="true" className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent ref={menu} side="top" align="start" className="w-80 p-0">
        <div className="grid gap-4 p-4">
          <div className="grid gap-1.5">
            <span className="text-meta text-muted-foreground">{t('shell.theme')}</span>
            <SegmentedControl<ThemeChoice> aria-label={t('shell.theme')} value={theme} onValueChange={(c) => wearTheme(c)} size="sm">
              <SegmentedControlItem value="light">{t('shell.light')}</SegmentedControlItem>
              <SegmentedControlItem value="dark">{t('shell.dark')}</SegmentedControlItem>
              <SegmentedControlItem value="system">{t('shell.system')}</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <div className="grid gap-1.5">
            <span className="text-meta text-muted-foreground" id="vigil-colour">
              {t('shell.colour')}
            </span>
            {/* each swatch wears its own pair (Etro's data-palette on any element): its fill is that pair's mark */}
            <div role="group" aria-labelledby="vigil-colour" className="flex flex-wrap gap-1.5">
              {PAIRS.map((p) => (
                <button
                  key={p}
                  type="button"
                  data-palette={p}
                  data-pair={p}
                  aria-pressed={p === worn}
                  aria-label={pairName(p)}
                  title={pairName(p)}
                  onClick={(e) => pick(p, e)}
                  className="grid size-7 place-items-center rounded-full outline-none ring-offset-2 ring-offset-popover focus-visible:focus-ring aria-pressed:ring-2 aria-pressed:ring-mark"
                >
                  <span aria-hidden="true" className="size-5 rounded-full bg-mark" />
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-1.5">
            <span className="text-meta text-muted-foreground">{t('shell.language')}</span>
            <SegmentedControl<string>
              aria-label={t('shell.language')}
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
                {t('shell.languageBrowser')}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </div>
        <nav className="grid gap-0.5 border-t border-border p-2" aria-label={t('shell.yourAccount')}>
          <Item icon={<UserIcon />} label={t('shell.yourAccount')} onClick={link('/profile')} />
          <Item icon={<PaletteIcon />} label={t('shell.appearance')} onClick={link('/profile?tab=appearance')} />
          <Item
            icon={<KeyboardIcon />}
            label={t('shell.keyboardShortcuts')}
            hint="?"
            onClick={() => {
              close();
              keysOpen.set(true);
            }}
          />
          <Item icon={<CodeIcon />} label={t('shell.apiReference')} onClick={link('/api')} />
          {/* the documentation Core serves at /docs: a site of its own, in a tab of its own */}
          <Item
            icon={<BookOpenIcon />}
            label={t('shell.documentation')}
            onClick={() => (close(), window.open('/docs/', '_blank', 'noopener'))}
          />
          <Separator className="my-1" />
          <Item
            icon={<LogOutIcon />}
            label={t('shell.signOut')}
            onClick={async () => {
              hangUp();
              await auth.logout().catch(() => {});
              // the sign-in page stays (with one provider and no password it would go straight back in)
              try {
                sessionStorage.setItem('vigil:stay-on-sign-in', '1');
              } catch {}
              window.location.href = '/';
            }}
          />
          {/* Etro's credit (its licence asks for "Built with Etro" in the interface; linking to Etro), quiet at the menu's
              foot; the sign-in page's footer and Settings › Core carry it too */}
          <Separator className="my-1" />
          <div className="px-2 pt-0.5 pb-1 text-muted-foreground">
            <BuiltWithEtro variant="plain" size="sm" />
          </div>
        </nav>
      </PopoverContent>
    </Popover>
  );
}

function Item({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint?: string; onClick: () => void }) {
  return (
    <Button variant="ghost" className="w-full justify-start gap-2.5 font-normal [&_svg]:text-muted-foreground" onClick={onClick}>
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {hint ? (
        <kbd aria-hidden="true" className="rounded-sm border border-border px-1 text-meta text-muted-foreground">
          {hint}
        </kbd>
      ) : null}
    </Button>
  );
}

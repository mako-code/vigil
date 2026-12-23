/**
 * What the screens before the window share (Login, EnrolGate): Core's brand (its logo, VIGIL_LOGO_URL, where one is
 * set, Vigil's mark otherwise; its title, VIGIL_TITLE), the ground they stand on, the tab's title, and a sign-in
 * provider's way in.
 */
import { OptionalArt } from '../lib/Boundary';
import { lazy, useEffect, type ReactNode } from 'react';
import type { PublicSignInProvider, SignInIcon } from '@vigil/shared';
import { Avatar, AvatarFallback, toneFor } from '@/etro/ui/avatar';
import { BuiltWithEtro } from '@/etro/ui/built-with-etro';
import { buttonVariants } from '@/etro/ui/button';
import { CloudIcon, FingerprintIcon, GlobeIcon, IdCardIcon, KeyRoundIcon, LockIcon, ShieldIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../lib/icons';
import type { AuthInfo } from '../lib/sign-in-info';
import { Brand, PRODUCT } from '../shell/Brand';
import { t } from '../i18n';

/** the night sky, centred across the ground: its code a chunk of its own, fetched after the page has drawn */
const NightSky = lazy(() => import('../components/sky/StarChart').then((m) => ({ default: m.NightSky })));

/** The tab says the step and Core's title before anyone signs in ("Sign in · Vigil"), and Core's title once it goes. */
export function useBrandTitle(brand: string | undefined, step: string) {
  useEffect(() => {
    const name = brand || PRODUCT;
    document.title = `${step} · ${name}`;
    return () => void (document.title = name);
  }, [brand, step]);
}

/**
 * The ground: the app's own background, flat. One column (narrow for signing in, `wide` for the two-step setup), set
 * from the top at one height on every screen of a size (Core's own pages, own/OwnPage.tsx, stand at the same one), so
 * the brand never moves and a column that grows, such as by a refusal's line, grows downward: Core's brand at its
 * head, then the screen. At the foot, quiet, the version Core runs and the credit Etro's licence asks for. The column
 * fades in once as the page first draws (Reduce motion: there at once). Behind it all, while the person keeps the sky
 * on, the night sky turns slowly, centred and reaching past every corner (components/sky; still under Reduce motion).
 */
export function SignInFrame({ info, wide, children }: { info: AuthInfo; wide?: boolean; children: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col bg-background text-ui text-foreground">
      <div aria-hidden="true" className="fixed inset-0 -z-10">
        <OptionalArt>
          <NightSky place="center" />
        </OptionalArt>
      </div>
      <main className="flex flex-1 items-start justify-center px-4 pt-10 pb-8 sm:px-6 sm:pt-28 sm:pb-24">
        <div
          className={cn(
            'grid w-full min-w-0 grid-cols-1 content-start gap-8 transition-opacity duration-(--etro-dur-reveal) starting:opacity-0 reduced:transition-none',
            wide ? 'max-w-2xl' : 'max-w-sm',
          )}
        >
          <div className="flex items-center justify-center gap-2.5" data-sign-in-brand="">
            <Brand core={info} />
          </div>
          {children}
        </div>
      </main>
      <footer className="flex items-center justify-center gap-3 px-6 py-5 text-meta text-muted-foreground">
        {info?.version ? (
          <>
            <span data-sign-in-version="">v{info.version}</span>
            <span aria-hidden="true" className="h-3 w-px bg-border" />
          </>
        ) : null}
        <BuiltWithEtro variant="plain" size="sm" />
      </footer>
    </div>
  );
}

/** each provider icon an admin can choose (Settings › Sign-in); a brand's own is drawn as its initials, never a logo */
const SIGN_IN_ICON: Partial<Record<SignInIcon, Icon>> = {
  key: KeyRoundIcon,
  shield: ShieldIcon,
  badge: IdCardIcon,
  lock: LockIcon,
  fingerprint: FingerprintIcon,
  cloud: CloudIcon,
  public: GlobeIcon,
};

/** A provider's icon: its glyph, or its initials on a tile. */
export function ProviderIcon({ provider }: { provider: PublicSignInProvider }) {
  const Glyph = SIGN_IN_ICON[provider.icon];
  if (Glyph) return <Glyph aria-hidden="true" />;
  return (
    <Avatar size="sm" className="size-5 rounded-sm" aria-hidden="true">
      <AvatarFallback tone={toneFor(provider.name)} className="rounded-sm text-meta">
        {provider.name.slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * "Continue with <provider>": a page of Core's own (it leaves the app for the provider), so a plain link drawn as a
 * button, never the router's. `primary` is the view's one filled button, in the person's colour as every one is
 * (styles/app.css reads the slot and variant a button carries). `onOpen` opens the provider beside the page instead of
 * leaving it.
 */
export function ProviderLink({
  provider,
  href,
  primary,
  onOpen,
}: {
  provider: PublicSignInProvider;
  href: string;
  primary?: boolean;
  onOpen?: () => void;
}) {
  const variant = primary ? 'default' : 'outline';
  return (
    <a
      href={href}
      onClick={
        onOpen &&
        ((e) => {
          e.preventDefault();
          onOpen();
        })
      }
      data-provider={provider.id}
      data-slot="button"
      data-variant={variant}
      className={cn(buttonVariants({ variant }), 'w-full')}
    >
      <ProviderIcon provider={provider} />
      <span className="min-w-0 truncate">{t('login.continueWith', { name: provider.name })}</span>
    </a>
  );
}

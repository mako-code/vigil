/**
 * An unknown path, or a page whose thing is not there (the Stage's error boundary hands over the error): a centred
 * composition (Vigil's mark on its tile, the title in display type, a line, the way back to the list it belongs to)
 * and, under it, a card of the places worth going. "No app with that id" and a link to the list; one that is there but
 * not theirs to read says so in Core's words; another failure says what Core said, keeps the resource's header when the
 * list knows it, and offers Try again (the page drawn anew).
 */
import type { ReactNode } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Button, buttonVariants } from '@/etro/ui/button';
import { ArrowLeftIcon, ChevronRightIcon, RefreshIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ViewLoadError } from '../i18n/lazy';
import { reloadApp } from '../lib/pwa';
import { ApiError } from '../lib/api';
import { useFaultShown, type ReadFault } from '../lib/reads';
import { A, useLocation, useRetryPage } from '../lib/router';
import { pathParam, TYPE_OF_SLUG } from '../lib/paths';
import { PLACE_ICON, type Icon } from '../lib/icons';
import { useValue } from '../lib/signal';
import { store } from '../lib/store';
import { Page, ResourceHeader, Section } from '../components/page';
import { VigilMark } from '../shell/VigilMark';
import { t } from '../i18n';
import { useTitle } from '../lib/title';

/** what a detail path names, for its not-found state: "No app with that id" and the way back to its list */
function missing(pathname: string, denied: boolean): { title: string; href: string; back: string } | undefined {
  const [, first, second, third] = pathname.split('/');
  const typed = (type: ResourceType, href: string) => ({
    // one that is there but not theirs to read is never said not to exist (Core's own words say what they need)
    title: denied ? t('app.noAccessToThisNoun', { type }) : t('app.noNounWithThatId', { type }),
    href,
    back: t('app.backToTolowercase', { type }),
  });
  const type = TYPE_OF_SLUG[first ?? ''];
  if (type) return typed(type, `/${first}`);
  // a notification channel's page lives on Alerts › Channels
  if (first === 'alerts' && second === 'channels' && third) return typed('NotificationChannel', '/alerts?tab=channels');
  if (first === 'secrets' && second === 's') return { title: t('app.noSecretWithThatId'), href: '/secrets', back: t('app.backToSecrets') };
  if (first === 'activity') return { title: t('app.noRunWithThatId'), href: '/activity', back: t('app.backToTheRuns') };
  if (first === 'settings' && second === 'users')
    return { title: t('app.noUserWithThatId'), href: '/settings/users', back: t('app.backToUsers') };
  if (first === 'settings' && second === 'groups')
    return { title: t('app.noGroupWithThatId'), href: '/settings/groups', back: t('app.backToGroups') };
  if (first === 'containers')
    return {
      title: t('app.noContainerWithThatName'),
      href: second ? `/servers/${second}?tab=containers` : '/containers',
      back: t('app.backToItsServer'),
    };
  if (first === 'volumes')
    return {
      title: t('app.noVolumeNamed', { name: pathParam(third) ?? '' }),
      href: second ? `/servers/${second}?tab=volumes` : '/servers',
      back: t('app.backToItsServer'),
    };
  return undefined;
}

/** the places worth going from nowhere */
const places = (): { href: string; icon: Icon; title: string; line: string }[] => [
  { href: '/', icon: PLACE_ICON.dashboard!, title: t('app.dashboard'), line: t('app.whatRunsWhatFailedWhat') },
  { href: '/apps', icon: PLACE_ICON.apps!, title: t('app.apps'), line: t('app.composeProjectsOnYourServers') },
  { href: '/servers', icon: PLACE_ICON.servers!, title: t('app.servers'), line: t('app.theHostsVigilKeepsWatch') },
  { href: '/activity', icon: PLACE_ICON.activity!, title: t('app.activity'), line: t('app.everythingThatRanAndWho') },
  { href: '/settings', icon: PLACE_ICON.settings!, title: t('app.settings'), line: t('app.peopleAccountsAndCore') },
];

/** the tile of a page that failed */
const classFailed = 'border-destructive/40 text-destructive-text';

/**
 * The calm composition Not found and Core can't be reached share: Vigil's mark on its tile (red when something failed),
 * a word over the title, the title, a line, the actions.
 */
export function Lost({
  eyebrow,
  title,
  line,
  failed,
  heading = 'h1',
  actions,
  className,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  line: ReactNode;
  failed?: boolean;
  heading?: 'h1' | 'h2';
  actions?: ReactNode;
  className?: string;
}) {
  const H = heading;
  return (
    <section className={cn('mx-auto grid w-full max-w-xl justify-items-center gap-2 px-4 pt-16 pb-8 text-center', className)}>
      <span
        aria-hidden="true"
        className={cn(
          'mb-3 grid size-16 place-items-center rounded-2xl border bg-card',
          failed ? classFailed : 'border-border text-foreground',
        )}
      >
        <VigilMark className="size-12" />
      </span>
      <span className="text-meta font-medium text-muted-foreground">{eyebrow}</span>
      <H className="text-display text-3xl text-balance">{title}</H>
      <p className="max-w-md text-body text-pretty break-words text-muted-foreground">{line}</p>
      {actions ? <div className="mt-4 flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </section>
  );
}

function explain(pathname: string, error: unknown) {
  if (error === undefined) {
    return { kind: 'gone', title: t('app.nothingKeepsWatchHere'), line: t('app.pathnameIsNotAPlace', { pathname }) } as const;
  }
  const denied = error instanceof ApiError && error.status === 403;
  const what = missing(pathname, denied);
  if (denied || (error instanceof ApiError && error.status === 404)) {
    return {
      kind: denied ? 'denied' : 'gone',
      title: what?.title ?? t('app.nothingKeepsWatchHere'),
      line: denied ? error.message : t('app.itMayHaveBeenRenamed'),
      what,
    } as const;
  }
  if (error instanceof ViewLoadError) {
    return { kind: 'reload', title: t('app.reloadToContinue'), line: t('app.reloadForThisPage'), what } as const;
  }
  return { kind: 'retry', title: t('app.thisPageCouldNotBe'), line: error instanceof Error ? error.message : String(error), what } as const;
}

/**
 * A resource's page in place of itself, once Core has answered that there is no such resource or that it is not theirs
 * (lib/resource `gone`): the same words and the way back to its list.
 */
export function NotHere({ of }: { of: { fault: ReadFault | undefined } }) {
  useFaultShown(of.fault);
  const { kind, message } = of.fault ?? { kind: 'notFound', message: '' };
  return <NotFound error={new ApiError(kind === 'forbidden' ? 403 : 404, message)} />;
}

export function NotFound({ error }: { error?: unknown }) {
  const { pathname } = useLocation();
  const retry = useRetryPage();
  const lists = useValue(store.lists);
  const { kind, title, line, what } = explain(pathname, error);
  const denied = kind === 'denied';
  const gone = denied || kind === 'gone';
  const needsReload = kind === 'reload';
  useTitle(title);
  // a page that failed (not a missing thing): its resource's header stays when the list knows it, so the person sees
  // which app it was, and "Try again" draws the page anew
  const known = (() => {
    if (gone) return undefined;
    const [, first, second] = pathname.split('/');
    const type = TYPE_OF_SLUG[first ?? ''];
    const id = pathParam(second);
    const item = type && id ? lists[type]?.find((x) => x.id === id || x.name === id) : undefined;
    return type && item ? { type, item } : undefined;
  })();
  // a link drawn as a button (the router's, so it keeps the app)
  const back = (
    <A href={what?.href ?? '/'} morph={false} className={buttonVariants({ variant: gone ? 'default' : 'ghost' })} data-not-found-back="">
      <ArrowLeftIcon aria-hidden="true" />
      {what?.back ?? t('app.backToTheDashboard')}
    </A>
  );
  return (
    <Page kind={known ? 'resource' : 'read'} className="pt-2">
      {known ? <ResourceHeader morphKey={known.item.id} type={known.type} title={known.item.name} state={known.item.state} /> : null}
      <div data-page-part={known ? '1' : '0'} data-not-found={denied ? 'denied' : gone ? 'gone' : 'failed'}>
        <Lost
          heading={known ? 'h2' : 'h1'}
          failed={!gone}
          eyebrow={denied ? t('app.notYoursToOpen') : gone ? t('app.notHere') : t('app.somethingWentWrong')}
          title={title}
          line={line}
          actions={
            gone ? (
              back
            ) : (
              <>
                <Button onClick={needsReload ? reloadApp : retry}>
                  <RefreshIcon aria-hidden="true" />
                  {needsReload ? t('app.reload') : t('app.tryAgain')}
                </Button>
                {back}
              </>
            )
          }
        />
      </div>
      {gone ? (
        <div data-page-part="2" className="px-4">
          <Section title={t('app.placesToGo')} flush className="mx-auto w-full max-w-xl">
            <ul className="divide-y divide-border">
              {places()
                .filter((x) => x.href !== what?.href)
                .map((x) => (
                  <li key={x.href}>
                    <A
                      href={x.href}
                      morph={false}
                      className="flex items-center gap-3 px-5 py-3 outline-none hover:bg-accent focus-visible:focus-ring-inset"
                    >
                      <span
                        aria-hidden="true"
                        className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground [&_svg]:size-4"
                      >
                        <x.icon />
                      </span>
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="text-ui font-medium">{x.title}</span>
                        <span className="text-ui text-muted-foreground">{x.line}</span>
                      </span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    </A>
                  </li>
                ))}
            </ul>
          </Section>
        </div>
      ) : null}
    </Page>
  );
}

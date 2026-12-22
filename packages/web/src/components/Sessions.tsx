/**
 * A person's sessions: where they are signed in (the device, from its user agent), how they signed in, from which
 * address, since when and when last active. Each is a row of Core's (users.ts): signing one out ends that row.
 *
 *   <Sessions />                                   your own (Your account › Sessions): "this one" is marked, any one
 *                                                  can be signed out, all the others at once, or every one
 *   <Sessions user={{ id, username }} mayRevoke /> someone else's (their page, for admins): one or all signed out; an
 *                                                  admin's and a super admin's only by a super admin (`mayRevoke`)
 */
// i18n-dynamic: audit.method.
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { ChevronDownIcon, LaptopIcon, LogOutIcon, SmartphoneIcon, TerminalIcon } from '@/etro/ui/icons';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { providerOfMethod, type SessionInfo } from '@vigil/shared';
import { ApiError, read, write } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { hangUp, reconnectNow } from '../lib/live';
import { failed, succeeded } from '../lib/outcome';
import { useRead } from '../lib/reads';
import { providerName } from '../lib/sign-in';
import { FaultNotice } from './FaultNotice';
import { useAsk } from './AskFirst';
import { Section } from './page';
import { RowTile } from './SidePanels';
import { t, tk } from '../i18n';

/** A device in words, from a user agent: "Firefox on macOS". Unknown ones say so. */
export function deviceWords(ua: string): string {
  if (!ua) return t('audit.unknownDevice');
  // i18n-ignore: browsers' and systems' names
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : /^vigil-cli/i.test(ua)
            ? t('audit.vigilCli')
            : /^curl\//.test(ua)
              ? 'curl'
              : '';
  // i18n-ignore: systems' names
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  if (browser && os) return t('audit.browserOnOs', { browser, os });
  return browser || os || ua.slice(0, 40);
}
/** a phone or tablet, a command line, or a computer */
const deviceIcon = (ua: string) =>
  /iPhone|iPad|Android|Mobile/.test(ua) ? SmartphoneIcon : /^vigil-cli|^curl\//i.test(ua) ? TerminalIcon : LaptopIcon;
const methodWords = (s: SessionInfo) => {
  // through a sign-in provider (`oidc:<id>`): its name, as long as it is still set up
  const via = providerOfMethod(s.method);
  const m = via ? t('audit.methodProvider', { name: providerName(via.id) }) : tk(`audit.method.${s.method}`, undefined, s.method);
  return s.second_factor
    ? t('audit.methodAndSecond', { method: m, second: tk(`audit.method.${s.second_factor}`, undefined, s.second_factor) })
    : m;
};

/** a write whose failure is said in a toast; undefined when it failed */
async function said<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    succeeded('sessions');
    if (done) toast.success(done, { timeout: 1600 });
    return r;
  } catch (e) {
    failed('sessions', { title: t('settings.thatDidNotGoThrough'), body: e instanceof ApiError ? e.message : String(e) });
    return undefined;
  }
}

/** how many sessions a list shows before "Show N more" */
const FIRST = 10;

export function Sessions(p: {
  /** someone else's (an admin's view): their id and name */
  user?: { id: string; username: string };
  /** whether this admin may sign them out */
  mayRevoke?: boolean;
}) {
  const own = !p.user;
  const { ask, Asking } = useAsk();
  const r = useRead(() => (p.user ? read('ListUserSessions', { user: p.user.id }) : read('ListMySessions')), [p.user?.id ?? 'me']);
  const list = r.value ?? [];
  const others = list.filter((s) => !s.current).length;
  // the one you are reading this in first, then the others newest first (as Core lists them)
  const ordered = [...list].sort((a, b) => Number(!!b.current) - Number(!!a.current));
  const may = own || p.mayRevoke !== false;
  const [all, setAll] = useState(false);
  const shown = all ? ordered : ordered.slice(0, FIRST);

  const out = async (s: SessionInfo) => {
    if (s.current) hangUp();
    const done = await said(
      () => (own ? write('RevokeMySession', { id: s.id }) : write('RevokeUserSessions', { user: p.user!.id, id: s.id })),
      t('audit.signedOut'),
    );
    // this browser's own session: there is nobody signed in here any more
    if (done !== undefined && s.current) return void (window.location.href = '/');
    reconnectNow();
    r.refetch();
  };
  const outMany = async (which: 'others' | 'all') => {
    const yes = await ask({
      title:
        which === 'others'
          ? t('audit.signOutEverywhereElse')
          : own
            ? t('audit.signOutEverywhere')
            : t('audit.signUsernameOut', { username: p.user?.username ?? '' }),
      body: which === 'others' ? t('audit.othersLine', { n: others }) : own ? t('audit.everywhereLine') : t('audit.themLine'),
      confirm: t('audit.signOut'),
      danger: true,
    });
    if (!yes) return;
    const here = own && which === 'all';
    if (here) hangUp();
    const done = await said(() =>
      own ? write(which === 'others' ? 'RevokeMyOtherSessions' : 'SignOutEverywhere') : write('RevokeUserSessions', { user: p.user!.id }),
    );
    if (done === undefined) return reconnectNow();
    if (here) return void (window.location.href = '/');
    r.refetch();
  };

  return (
    <Section
      title={own ? t('audit.signedInNow') : t('audit.sessions')}
      description={
        own
          ? r.value
            ? t('audit.sessionsCount', { n: list.length })
            : undefined
          : t('audit.theirSessionsLine', { username: p.user!.username })
      }
      flush
      actions={
        may && (own ? others > 0 : list.length > 0) ? (
          <Button variant="outline" size="sm" onClick={() => void outMany(own ? 'others' : 'all')}>
            <LogOutIcon aria-hidden="true" />
            {own ? t('audit.signOutEverywhereElse') : t('audit.signThemOut')}
          </Button>
        ) : undefined
      }
    >
      {r.fault ? (
        <div className="p-4">
          <FaultNotice of={r} />
        </div>
      ) : !ordered.length ? (
        <p role={r.loading ? 'status' : undefined} className="px-5 py-3 text-ui text-muted-foreground">
          {r.loading ? t('audit.readingSessions') : own ? t('audit.noSessions') : t('audit.notSignedInAnywhere')}
        </p>
      ) : (
        <ul aria-label={t('audit.sessions')} className="grid divide-y divide-border">
          {shown.map((s) => (
            <li key={s.id} data-session={s.id} className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-ui">
              <RowTile icon={deviceIcon(s.user_agent)} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex min-w-0 flex-wrap items-center gap-2 text-foreground">
                  {deviceWords(s.user_agent)}
                  {s.current ? (
                    <span className={cn('rounded-sm bg-secondary px-1.5 text-meta text-secondary-foreground')}>{t('audit.thisOne')}</span>
                  ) : null}
                </span>
                {/* the parts stand apart by their gap: no separator to hang at a line's end or start the next */}
                <span className="flex min-w-0 flex-wrap gap-x-3 text-meta text-muted-foreground">
                  {[
                    methodWords(s),
                    s.ip,
                    t('audit.signedInAt', { when: dateTime(s.created_at) }),
                    t('audit.activeAgo', { ago: ago(s.last_seen_at) }),
                  ]
                    .filter(Boolean)
                    .map((part, i) => (
                      <span key={i} className="min-w-0 break-words">
                        {part}
                      </span>
                    ))}
                </span>
              </span>
              {may ? (
                <Button variant="ghost" size="sm" onClick={() => void out(s)}>
                  {t('audit.signOut')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {ordered.length > FIRST ? (
        <div className="border-t border-border px-5 py-1.5">
          <Button variant="ghost" size="xs" className="-ms-2" aria-expanded={all} onClick={() => setAll(!all)}>
            <ChevronDownIcon aria-hidden="true" className={all ? 'rotate-180' : undefined} />
            {all ? t('audit.showFewer') : t('audit.showNMore', { n: ordered.length - FIRST })}
          </Button>
        </div>
      ) : null}
      {own && list.length > 0 ? (
        <div className="border-t border-border px-5 py-2.5">
          <Button type="button" variant="ghost" size="sm" className="-ms-3 text-destructive-text" onClick={() => void outMany('all')}>
            <LogOutIcon aria-hidden="true" />
            {t('audit.signOutEverywhere')}
          </Button>
        </div>
      ) : null}
      <Asking />
    </Section>
  );
}

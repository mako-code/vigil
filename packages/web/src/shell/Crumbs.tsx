/**
 * Where you are, in the top bar (Etro's BreadcrumbTrail): the place's group, the place (a link back to its list), and
 * the page's own name when it is deeper than the list ("Fleet / Servers / local"; an app's service: "Apps / shop / web";
 * the group is left out where it has the place's own name). The last crumb is the page. A page that moved follows its
 * new home: a channel is "Watch / Alerts / Channels / rs-hook", a volume "Fleet / Servers / local / Volumes / data".
 * The trail keeps to one line of the bar and never cuts a word: the earliest crumbs give way whole, and the page's own
 * name, when it alone is too long, ends at a word with "…" (a screen reader still hears it whole), or gives way too when
 * not even its first word fits.
 */
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { BreadcrumbTrail, type BreadcrumbEntry } from '@/etro/ui/breadcrumb';
import { ALL_PLACES, groupOf, placeOf } from '../lib/places';
import { pathParam } from '../lib/paths';
import { A, useLocation } from '../lib/router';
import { useList } from '../lib/store';
import { t } from '../i18n';

/** the router's link for the trail: Etro hands it each entry's href and its own props */
const Link = ((p: { href?: string }) => <A href={p.href ?? '/'} morph={false} {...p} />) as unknown as (p: object) => ReactElement;

export function Crumbs({ title }: { title?: string }) {
  const { pathname: path } = useLocation();
  const apps = useList('App');
  const servers = useList('Server');
  const id = placeOf(path);
  const place = ALL_PLACES.find((x) => x.id === id);
  const out: BreadcrumbEntry[] = [];
  if (!place) {
    // your account is no place (the account menu opens it): a part of it with a name of its own says whose it is
    const account = t('settings.yourAccount');
    if (path === '/profile' && title && title !== account) out.push({ label: account, href: '/profile' });
    if (title) out.push({ label: title });
  } else {
    const g = groupOf(id);
    // the group, unless it has the place's own name (Apps / Apps): then the place says both
    if (g && g.items.length > 1 && g.label !== place.label) out.push({ label: g.label });
    const deeper = path !== place.href && path !== '/';
    out.push({ label: place.label, href: deeper ? place.href : undefined });
    // a settings list's own item (a user, a group): its list between Settings and its name
    const sub = /^\/settings\/(users|groups)\/[^/]+/.exec(path)?.[1];
    if (sub) out.push({ label: sub === 'users' ? t('settings.users') : t('settings.groupsAndRoles'), href: `/settings/${sub}` });
    // a settings page under another: the directory under Sign-in
    if (path.startsWith('/settings/sign-in/')) out.push({ label: t('settings.siTitle'), href: '/settings/sign-in' });
    // a notification channel: the Alerts page's Channels tab between Alerts and its name
    if (path.startsWith('/alerts/channels/')) out.push({ label: t('shell.channels'), href: '/alerts?tab=channels' });
    // a volume: its server's page and its Volumes tab between Servers and its name
    const serverId = /^\/volumes\/([^/]+)\//.exec(path)?.[1];
    const serverName = pathParam(serverId);
    if (serverName) {
      const server = servers.find((s) => s.id === serverName);
      out.push({ label: server?.name ?? serverName, href: `/servers/${serverId}` });
      out.push({ label: t('shell.volumes'), href: `/servers/${serverId}?tab=volumes` });
      // a volume's backup: its volume (on its Backups tab) between Volumes and the backup
      const volume = /^\/volumes\/[^/]+\/([^/]+)\/backups\//.exec(path)?.[1];
      const label = pathParam(volume);
      if (label) out.push({ label, href: `/volumes/${serverId}/${volume}?tab=backups` });
    }
    // an app's service: its app between Apps and the service ("Apps / shop / web")
    const appId = /^\/apps\/([^/]+)\/services\//.exec(path)?.[1];
    const app = appId ? apps.find((s) => s.id === appId) : undefined;
    if (app) out.push({ label: app.name, href: `/apps/${app.id}` });
    if (deeper && title && title !== place.label) out.push({ label: title });
  }
  const { ref, shown } = useFit(out);
  return (
    <BreadcrumbTrail ref={ref} items={shown} maxItems={6} aria-label={t('shell.whereYouAre')} linkRender={<Link />} className="min-w-0" />
  );
}

/** a crumb's key: its words and where it leads */
const keyOf = (e: BreadcrumbEntry) => `${e.href ?? ''}\u0000${e.label}`;

/** where a name may end with "…": after a space, a dash, an underscore, a dot or a slash */
const BREAKS = /(?<=[\s\-_./])/;

const canvas = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');

/** the top bar's room for the trail, what lies between two crumbs, and the page's words' width in their font */
type Room = { room: number; between: number; page: (text: string) => number };

/**
 * The crumbs that fit the top bar's middle: the page and the crumbs nearest it, as many as fit whole (the earliest give
 * way first); the page's own name, alone wider than the bar, ends at the last word that fits, with "…". Each crumb's
 * width is read as drawn whole (the first time a trail holds it) and kept.
 */
function useFit(out: BreadcrumbEntry[]) {
  const ref = useRef<HTMLElement>(null);
  const widths = useRef(new Map<string, number>());
  const [m, setM] = useState<Room | null>(null);
  const [, setRead] = useState(0);
  const unread = out.some((e) => !widths.current.has(keyOf(e)));
  const labels = out.map(keyOf).join('\u0001');
  useLayoutEffect(() => {
    const nav = ref.current;
    const middle = nav?.closest<HTMLElement>('[data-slot=top-bar-middle]');
    if (!nav || !middle) return;
    const read = () => {
      const list = nav.querySelector<HTMLElement>('[data-slot=breadcrumb-list]');
      if (!list) return;
      // each crumb drawn whole: its content's full width (the item clips it, so scrollWidth is the whole)
      let more = false;
      const items = [...list.querySelectorAll<HTMLElement>(':scope > [data-slot=breadcrumb-item]')];
      items.forEach((li, i) => {
        const e = out[out.length - items.length + i];
        const part = li.firstElementChild;
        if (!e || !part || li.querySelector('.sr-only') || widths.current.has(keyOf(e))) return;
        widths.current.set(keyOf(e), part.scrollWidth);
        more = true;
      });
      const sep = list.querySelector('[data-slot=breadcrumb-separator]')?.getBoundingClientRect().width ?? 14;
      const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
      const s = getComputedStyle(list.querySelector('[data-slot=breadcrumb-page]') ?? list);
      const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      const spacing = s.letterSpacing;
      const room = middle.clientWidth;
      setM((was) =>
        was && was.room === room
          ? was
          : {
              room,
              between: sep + 2 * gap,
              page: (text) => {
                if (!canvas) return 0;
                canvas.font = font;
                canvas.letterSpacing = spacing === 'normal' ? '0px' : spacing;
                return canvas.measureText(text).width;
              },
            },
      );
      if (more) setRead((n) => n + 1);
    };
    read();
    const seen = new ResizeObserver(read);
    seen.observe(middle);
    return () => seen.disconnect();
    // read again for another trail (`labels`: `out` is that trail)
  }, [labels]);
  if (!m || !m.room || unread || out.length === 0) return { ref, shown: out };
  const width = (e: BreadcrumbEntry) => widths.current.get(keyOf(e)) ?? 0;
  const last = out[out.length - 1]!;
  if (width(last) > m.room) {
    const short = endAtWord(last.label, m.room, m.page);
    // not even its first word: the bar holds no crumb (the page's header right under it says the name)
    if (short === null) return { ref, shown: [] };
    // drawn short, read whole: an entry's label is text, so the words go in its icon, a part of its own
    const words = (
      <>
        <span aria-hidden="true">{short}</span>
        <span className="sr-only">{last.label}</span>
      </>
    );
    return { ref, shown: [{ ...last, label: '', icon: words }] };
  }
  let used = width(last);
  let first = out.length - 1;
  for (let i = out.length - 2; i >= 0; i--) {
    const w = width(out[i]!) + m.between;
    if (used + w > m.room) break;
    used += w;
    first = i;
  }
  return { ref, shown: first === 0 ? out : out.slice(first) };
}

/** the words of `text` that fit `room`, then "…"; null when not even the first word does */
function endAtWord(text: string, room: number, width: (s: string) => number): string | null {
  let kept = '';
  for (const part of text.split(BREAKS)) {
    if (width(`${kept}${part}`.trimEnd() + '…') > room) break;
    kept += part;
  }
  return kept ? `${kept.trimEnd()}…` : null;
}

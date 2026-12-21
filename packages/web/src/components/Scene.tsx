/**
 * The scene a page wears: a small isometric picture of its place's job (components/scenes, a chunk of its own, with
 * its own stylesheet: none of it is in the first download). Every page's header has one, in the same place at its
 * end (`HeaderScene`, drawn by components/page.tsx's headers), and a place's empty state has a larger one (`Scene`).
 *
 * Its box is drawn at once at its own size, so nothing moves when the picture arrives. It plays once as it arrives
 * (the page, or the empty state coming into view), then rests on its last frame, still; pointed at (or the card that
 * holds it pointed at or focused), it plays again. It is aria-hidden: the heading beside it says what the page is.
 * Under Reduce motion it lands at once (Etro's tokens are 0 there).
 */
import { OptionalArt } from '../lib/Boundary';
import { lazy, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/etro/lib/utils';
import { placeOf } from '../lib/places';
import { useLocation } from '../lib/router';

export type SceneName =
  | 'dashboard'
  | 'apps'
  | 'builds'
  | 'sandboxes'
  | 'servers'
  | 'containers'
  | 'swarms'
  | 'terminals'
  | 'workflows'
  | 'blueprints'
  | 'secrets'
  | 'approvals'
  | 'audit'
  | 'activity'
  | 'alerts'
  | 'channels'
  | 'diagnostics'
  | 'settings'
  | 'people'
  | 'access'
  | 'integrations'
  | 'backups'
  | 'import'
  | 'account';

const Art = lazy(() => import('./scenes'));

/** Addresses whose scene is not their place's: a channel (Alerts), a volume (Servers), each group of Settings. */
const BY_PATH: [prefix: string, scene: SceneName][] = [
  ['/alerts/channels', 'channels'],
  ['/volumes', 'backups'],
  ['/profile', 'account'],
  ['/api', 'integrations'],
  ['/settings/users', 'people'],
  ['/settings/groups', 'people'],
  ['/settings/sign-in', 'access'],
  ['/settings/security', 'access'],
  ['/settings/scans', 'access'],
  ['/settings/ci-trust', 'access'],
  ['/settings/github', 'integrations'],
  ['/settings/providers', 'integrations'],
  ['/settings/ai', 'integrations'],
  ['/settings/templates', 'integrations'],
  ['/settings/backups', 'backups'],
  ['/settings/import', 'import'],
  ['/settings/diagnostics', 'diagnostics'],
  ['/settings/builds', 'builds'],
  ['/settings/onboarding', 'servers'],
];
/** every place's own scene (lib/places.ts ids) */
const BY_PLACE: Record<string, SceneName> = {
  dashboard: 'dashboard',
  apps: 'apps',
  builds: 'builds',
  sandboxes: 'sandboxes',
  servers: 'servers',
  containers: 'containers',
  swarms: 'swarms',
  terminals: 'terminals',
  workflows: 'workflows',
  blueprints: 'blueprints',
  secrets: 'secrets',
  approvals: 'approvals',
  audit: 'audit',
  activity: 'activity',
  alerts: 'alerts',
  settings: 'settings',
};

/** The scene of the page at `path`: its own where it has one, else its place's (none for a page in no place). */
function sceneOf(path: string): SceneName | undefined {
  const own = BY_PATH.find(([p]) => path === p || path.startsWith(`${p}/`));
  return own ? own[1] : BY_PLACE[placeOf(path)];
}

/** The scene of the page on the stage (a page is keyed by its path, so it keeps one scene). */
export function usePageScene(): SceneName | undefined {
  const { pathname } = useLocation();
  return useMemo(() => sceneOf(pathname), [pathname]);
}

/** How long after a play began another may start: pointing at it again meanwhile lets the first one finish. */
const REPLAY_AFTER = 1200;

/**
 * Whether a scene plays: off while its picture is in its first frame, then on once it has drawn (it plays, and stays
 * on its last frame). Pointing at `trigger` (or focusing in it, `focus`) plays it again: it is set back to its first
 * frame at once (`snap`: no motion), then played. On a touch screen it plays when it comes into view.
 */
function useScenePlay(trigger: () => HTMLElement | null, focus: boolean) {
  const [drawn, setDrawn] = useState(false);
  const [active, setActive] = useState(false);
  const [snap, setSnap] = useState(false);
  const began = useRef(0);
  // what to watch is found once the picture has drawn (the element is there by then)
  const find = useRef(trigger);
  find.current = trigger;
  useEffect(() => {
    if (!drawn) return;
    let frame = 0;
    // two frames: the first frame is painted before the play starts, so there is something to move from
    const play = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          began.current = performance.now();
          setSnap(false);
          setActive(true);
        });
      });
    };
    const again = () => {
      if (performance.now() - began.current < REPLAY_AFTER) return;
      setSnap(true);
      setActive(false);
      play();
    };
    const el = find.current();
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    let seen: IntersectionObserver | undefined;
    if (el && !fine && typeof IntersectionObserver !== 'undefined') {
      // touch: once in view
      seen = new IntersectionObserver(([entry]) => {
        if (!entry?.isIntersecting) return;
        seen?.disconnect();
        play();
      });
      seen.observe(el);
    } else play();
    if (el && fine) {
      el.addEventListener('pointerenter', again);
      if (focus) el.addEventListener('focusin', again);
    }
    return () => {
      cancelAnimationFrame(frame);
      seen?.disconnect();
      el?.removeEventListener('pointerenter', again);
      el?.removeEventListener('focusin', again);
    };
  }, [drawn, focus]);
  return { active, snap, onDrawn: () => setDrawn(true) };
}

/** the picture, once its chunk is here; it says when it has drawn */
function Drawn(p: { name: SceneName; active: boolean; onDrawn: () => void; end?: boolean }) {
  const told = useRef(p.onDrawn);
  useEffect(() => {
    told.current();
  }, []);
  return <Art name={p.name} active={p.active} end={p.end} className="size-full" />;
}

/**
 * The header's scene, at its end above the actions: the same place and size on every page (components/page.tsx keeps
 * the room for it, so a long title wraps before it). Pointed at, it plays again.
 */
export function HeaderScene({ name }: { name: SceneName }) {
  const box = useRef<HTMLDivElement>(null);
  const { active, snap, onDrawn } = useScenePlay(() => box.current, false);
  return (
    <div
      ref={box}
      aria-hidden="true"
      data-scene={name}
      data-snap={snap || undefined}
      className="absolute end-5 top-4 h-12 w-16 [--scene-ink:0.36] sm:h-16 sm:w-24 sm:[--scene-ink:0.28] xl:h-20 xl:w-30 xl:[--scene-ink:0.22]"
    >
      <OptionalArt>
        <Drawn name={name} active={active} onDrawn={onDrawn} end />
      </OptionalArt>
    </div>
  );
}

/**
 * A place's scene at the size of an empty state: it plays as it comes into view, and again while the empty state or
 * the card that holds it is pointed at or focused. While it shows, the header's scene steps aside (styles/app.css): a
 * view has one drawing.
 */
export function Scene({ name, className }: { name: SceneName; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { active, snap, onDrawn } = useScenePlay(
    () => box.current?.closest<HTMLElement>('[data-slot=empty-state], [data-slot=card]') ?? box.current,
    true,
  );
  return (
    <div
      ref={box}
      aria-hidden="true"
      data-scene={name}
      data-scene-empty=""
      data-snap={snap || undefined}
      className={cn('aspect-4/3 w-40 shrink-0 [--scene-ink:0.16]', className)}
    >
      <OptionalArt>
        <Drawn name={name} active={active} onDrawn={onDrawn} />
      </OptionalArt>
    </div>
  );
}

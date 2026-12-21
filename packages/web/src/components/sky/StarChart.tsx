/**
 * The night sky (Vigil's artistic moment in the window): a quiet
 * star chart turning in the page's upper right, under the pages. Decoration only (aria-hidden, no pointer events): a
 * plate drawn at a whisper and 900 seeded stars about a pole just off the pane's corner. No colour of its own: every
 * value is a mix of Etro's tokens (sky.css).
 *
 * How it moves (transform and opacity only, on the compositor):
 * - the stars turn about the pole, once in six minutes, their phase from the clock so a page load never jumps them;
 * - they lie in three depths (faint, mid, bright) that turn at slightly different rates and lean a few px from the
 *   pointer by depth, eased, so they drift apart;
 * - a few stars breathe, out of step;
 * - on a resource's page a little more of the page's ground lies over the chart, and on a dense page (logs, a
 *   terminal, an editor) most of it: the chart never changes size or jumps between pages.
 * Its loops sleep while the tab is hidden. Reduce motion (the system's, or Etro's reduced paradigm): the sky holds still
 * at its hour (no turn, no lean, no breath) and only dims, at once, on a dense page.
 *
 * NightSky draws it while the person keeps it on (theme.ts `sky`, `vigil:sky`): it fades in and out, and when off
 * nothing of it runs. Shell loads this module (a chunk of its own) once the sky is on; the sign-in page loads it too, and
 * lays the chart centred across its whole ground (`place="center"`).
 */
import './sky.css';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { prefersReducedMotion, useLocation } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { sky } from '../../theme';
import { DEPTH_OF_MAG, decR, ecliptic, f, field, MAGS, PX, PY, R, spokes } from './geometry';

/**
 * How much room a page leaves for the sky: 'overview' (the dashboard, a list), 'detail' (one resource's page),
 * 'dense' (logs, a terminal, a compose file, an editor: the sky all but leaves).
 */
type PageKind = 'overview' | 'detail' | 'dense';
const DENSE_TABS = /^(logs|terminal|shell|compose|files|inspect|environment|config|configs|dockerfile|toml|code|contents)$/;
function pageKind(pathname: string, search: string): PageKind {
  const parts = pathname.split('/').filter(Boolean);
  const tab = new URLSearchParams(search).get('tab') ?? '';
  // a run's page is its log
  if (parts[0] === 'terminals' || (parts[0] === 'activity' && parts[1]) || DENSE_TABS.test(tab)) return 'dense';
  return parts.length >= 2 ? 'detail' : 'overview';
}
/** how much of the page's ground lies over the chart on each kind of page */
const DIM: Record<PageKind, number> = { overview: 0, detail: 0.15, dense: 0.45 };

/** the three depths, back to front: how far each leans from the pointer (of LEAN) and how its turn differs */
const DEPTHS = [
  { lean: 0.2, rate: 1.12 },
  { lean: 0.55, rate: 1.05 },
  { lean: 1, rate: 1 },
] as const;
/** a turn: six minutes, in Etro's lap (--etro-dur-lap, a loader's lap), the beat the sky's times are counted in */
const TURN_S = 360;
/** px the nearest depth leans from the pointer */
const LEAN = 4;

/** The sky while the person keeps it on: fades in when turned on, out when turned off (at once under Reduce motion). */
export function NightSky({ place = 'corner' }: { place?: Place }) {
  const on = useValue(sky);
  const [drawn, setDrawn] = useState(on);
  useEffect(() => {
    if (on) setDrawn(true);
    else if (prefersReducedMotion()) setDrawn(false);
  }, [on]);
  if (!drawn) return null;
  return <StarChart place={place} shown={on} onGone={() => !sky() && setDrawn(false)} />;
}

/**
 * Where the chart lies: 'corner' (the window: its pole just off the pane's upper right, veiled under the page) or
 * 'center' (the sign-in page, or the window when the person chooses it in Appearance: its pole in the middle, the plate
 * scaled to reach past every corner of the layer, no veil; the stars keep their size).
 */
type Place = 'corner' | 'center';

function StarChart({ place, shown, onGone }: { place: Place; shown: boolean; onGone: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const { pathname, search } = useLocation();
  const kind = pageKind(pathname, search);
  // fades in on the frame after it is drawn (and out when turned off: then it goes, once faded)
  const [lit, setLit] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setLit(shown));
    return () => cancelAnimationFrame(frame);
  }, [shown]);

  // the clock: each depth's turn starts where the wall clock has it, in laps of Etro's beat (read once)
  const { lap, depths } = useMemo(() => {
    const css = getComputedStyle(document.documentElement).getPropertyValue('--etro-dur-lap').trim();
    const lap = parseFloat(css) / (css.endsWith('ms') ? 1000 : 1) || 1.4;
    const now = Date.now() / 1000;
    const depths = DEPTHS.map((d) => {
      const turn = TURN_S * d.rate;
      const ph = now % turn;
      return {
        '--sky-lean': `${LEAN * d.lean}px`,
        '--sky-turn': `calc(var(--sky-lap) * ${f(turn / lap)})`,
        '--sky-phase': `calc(var(--sky-lap) * ${f(-ph / lap)})`,
        '--sky-a0': `${f((ph / turn) * 360)}deg`,
      } as CSSProperties;
    });
    return { lap, depths };
  }, []);

  // the pointer: the depths lean from it (two variables on the layer, written at most ten times a second; the lean
  // itself is a long eased transition, so a finer stream would only restart it more often); the loops sleep while the
  // tab is hidden
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const sleep = () => el.toggleAttribute('data-asleep', document.hidden);
    sleep();
    document.addEventListener('visibilitychange', sleep);
    if (prefersReducedMotion()) return () => document.removeEventListener('visibilitychange', sleep);
    let timer = 0;
    let mx = 0;
    let my = 0;
    const write = () => {
      timer = 0;
      el.style.setProperty('--sky-mx', mx.toFixed(3));
      el.style.setProperty('--sky-my', my.toFixed(3));
    };
    const soon = () => {
      if (!timer) timer = window.setTimeout(write, 100);
    };
    const move = (e: PointerEvent) => {
      mx = -((e.clientX / innerWidth) * 2 - 1);
      my = -((e.clientY / innerHeight) * 2 - 1);
      soon();
    };
    const leave = () => {
      mx = 0;
      my = 0;
      soon();
    };
    addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      document.removeEventListener('visibilitychange', sleep);
      removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
      clearTimeout(timer);
    };
  }, []);

  // centred: the plate reaches a little past the window's corners, whatever its size
  useEffect(() => {
    const el = root.current;
    if (!el || place !== 'center') return;
    // from the layer's own size: the whole window on the sign-in page, the page's pane in the window
    const fit = () => el.style.setProperty('--sky-scale', f((Math.hypot(el.clientWidth, el.clientHeight) / 2 / R) * 1.04).toString());
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(el);
    return () => seen.disconnect();
  }, [place]);

  const box: CSSProperties = { left: -R, top: -R, width: 2 * R, height: 2 * R };
  const vb = `${-R} ${-R} ${2 * R} ${2 * R}`;
  const stars = (depth: number) =>
    field.paths.map((d, i) =>
      DEPTH_OF_MAG[i] === depth && d ? (
        <path key={i} className={`sky-m sky-m${i}`} d={d} style={{ '--sky-d': `${MAGS[i]}px` } as CSSProperties} />
      ) : null,
    );
  /** a depth: leaning from the pointer, turning about the pole */
  const depth = (i: number, children: ReactNode) => (
    <div className="sky-pole sky-lean" style={depths[i]}>
      <div className="sky-pole sky-turn">{children}</div>
    </div>
  );

  return (
    <div
      ref={root}
      className="sky"
      aria-hidden="true"
      data-sky=""
      data-kind={kind}
      data-place={place}
      data-lit={lit ? '' : undefined}
      onTransitionEnd={(e) => e.target === root.current && !shown && onGone()}
      style={{ '--sky-px': `${PX}px`, '--sky-py': `${PY}px` } as CSSProperties}
    >
      <div className="sky-rest">
        {/* the plate's circles, which look the same at any angle, so they stay still (painted once, not turned) */}
        <div className="sky-pole">
          <svg className="sky-svg" style={box} viewBox={vb}>
            <circle className="sky-paper" r={R} />
            {[60, 30, 0].map((d) => (
              <circle key={d} className="sky-line" r={f(decR(d))} />
            ))}
            <circle className="sky-line" r={R} />
          </svg>
        </div>
        {depth(
          0,
          <svg className="sky-svg" style={box} viewBox={vb}>
            {stars(0)}
          </svg>,
        )}
        {/* the plate's hour spokes and ecliptic turn with the middle depth */}
        {depth(
          1,
          <svg className="sky-svg" style={box} viewBox={vb}>
            <path className="sky-line" d={spokes(3, 72)} />
            <circle className="sky-ecl" cy={ecliptic.cy} r={ecliptic.r} />
            {stars(1)}
          </svg>,
        )}
        {depth(
          2,
          <>
            <svg className="sky-svg" style={box} viewBox={vb}>
              {stars(2)}
            </svg>
            {field.breathe.map((b, i) => (
              <i
                key={i}
                className="sky-tw"
                style={
                  {
                    left: f(b.x - b.d / 2),
                    top: f(b.y - b.d / 2),
                    width: b.d,
                    height: b.d,
                    // its rhythm, written in seconds, counted in laps of Etro's beat
                    '--sky-dur': `calc(var(--sky-lap) * ${f(b.dur / lap)})`,
                    '--sky-delay': `calc(var(--sky-lap) * ${f(b.delay / lap)})`,
                  } as CSSProperties
                }
              />
            ))}
          </>,
        )}
      </div>
      {/* the page's ground laid over the chart where the page's content sits, so a star beside a word never reads as its
          punctuation: one still veil instead of a mask on every turning layer */}
      {place === 'corner' ? (
        <>
          <div className="sky-fade" />
          <div className="sky-veil" />
        </>
      ) : null}
      {/* a resource's page or a dense one dims the chart, wherever it lies (the sign-in page has neither) */}
      <div className="sky-dim" style={{ opacity: DIM[kind] }} />
    </div>
  );
}

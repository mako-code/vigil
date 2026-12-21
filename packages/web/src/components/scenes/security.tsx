/**
 * Security's scenes: secrets (a key card sinking into a vault, its handle turning), approvals (two keys turned, then the
 * light between them) and the audit log (a new page on the ledger, its entry written and stamped), and the sign-in
 * scene Settings uses (a door, its keypad's lights coming on in turn, then the door's).
 */
import { cn } from '@/etro/lib/utils';
import { Dot, ISO_DRAW, Ring, ISO_INK, ISO_LIGHT, ISO_SOLID, ISO_TURN, Lines, drawn, floor, isoDelay, type IsoPart } from './kit';

/** A vault: a key card sinks into its slot; the door's handle turns and a line closes round it. */
export const SECRETS: IsoPart[] = [
  floor(10.8, 9),
  {
    id: 'vault',
    at: [1.2, 1.4, 0],
    size: [5.4, 5.4, 4.4],
    top: <rect className={ISO_SOLID} x={0.24} y={0.46} width={0.52} height={0.08} />,
    left: <Lines from={0.1} to={0.34} at={[0.16, 0.34]} count={3} />,
    right: (
      <>
        <rect className={ISO_INK} x={0.1} y={0.1} width={0.8} height={0.8} />
        <Dot x={0.5} y={0.5} r={1.4} w={5.4} h={4.4} className={ISO_INK} />
        <Ring
          x={0.5}
          y={0.5}
          r={1.4}
          w={5.4}
          h={4.4}
          className={cn(ISO_DRAW, 'stroke-signal')}
          pathLength={1}
          style={drawn(5.4, 4.4, 260)}
        />
        <g className={ISO_TURN} style={isoDelay(200)}>
          <line className={ISO_INK} x1={0.5 - 0.8 / 5.4} y1={0.5} x2={0.5 + 0.8 / 5.4} y2={0.5} />
          <line className={ISO_INK} x1={0.5} y1={0.5 - 0.8 / 4.4} x2={0.5} y2={0.5 + 0.8 / 4.4} />
        </g>
      </>
    ),
  },
  {
    id: 'key',
    at: [2.6, 3.95, 3.1],
    size: [2.6, 0.3, 2],
    from: [0, 0, 3],
    within: { at: [2.6, 3.95, 4.4], size: [2.6, 0.3, 6] },
    lift: 0.6,
    accent: 'mine',
    left: (
      <>
        <Dot x={0.24} y={0.3} r={0.24} w={2.6} h={2} className={ISO_INK} />
        <path className={ISO_INK} d="M.36 .3H.86M.72 .3V.44M.82 .3V.4" />
      </>
    ),
  },
  {
    id: 'tile-1',
    at: [7.8, 2.4, 0],
    size: [1.9, 2.6, 0.26],
    top: <Lines from={0.18} to={0.82} at={[0.34, 0.66]} count={2} ends={[1, 0.55]} />,
  },
  {
    id: 'tile-2',
    at: [7.8, 2.4, 0.34],
    size: [1.9, 2.6, 0.26],
    top: <Lines from={0.18} to={0.82} at={[0.34, 0.66]} count={2} ends={[0.7, 1]} />,
  },
];

/** A post with a key in its face that turns a quarter, `ms` after the scene starts. */
const post = (id: string, x: number, ms: number): IsoPart => ({
  id,
  at: [x, 3.2, 0.5],
  size: [1.8, 1.8, 2.8],
  left: (
    <>
      <Dot x={0.5} y={0.36} r={0.5} w={1.8} h={2.8} className={ISO_INK} />
      <g className={ISO_TURN} style={isoDelay(ms)}>
        <line className={ISO_INK} x1={0.5} y1={0.36 - 0.36 / 2.8} x2={0.5} y2={0.36 + 0.36 / 2.8} />
      </g>
    </>
  ),
});

/** Two keys turned, one after the other: then the light between them comes on. A protected change needs both. */
export const APPROVALS: IsoPart[] = [
  floor(11, 8.6),
  { id: 'plinth', at: [1, 2.4, 0], size: [9, 3.6, 0.5], tone: 'stone' },
  post('key-1', 1.6, 0),
  post('key-2', 7.6, 240),
  {
    id: 'lamp',
    at: [4.6, 3.4, 0.5],
    size: [1.8, 1.6, 1.6],
    left: <Dot x={0.5} y={0.5} r={0.3} w={1.8} h={1.6} className={ISO_LIGHT} style={isoDelay(420)} />,
  },
];

const PAGE = [4.6, 6, 0.07] as const;
/** A ledger: a new page slides on, its entry is written, and a stamp is set beside it. */
export const AUDIT: IsoPart[] = [
  floor(10.6, 9.2),
  { id: 'book', at: [1.2, 1.2, 0], size: [5.6, 7, 0.9], tone: 'stone', left: <Lines from={0.04} to={0.96} at={[0.3, 0.7]} count={3} /> },
  {
    id: 'page-under',
    at: [1.7, 1.7, 0.9],
    size: PAGE,
    top: <Lines from={0.12} to={0.88} at={[0.12, 0.72]} count={7} ends={[1, 0.8, 0.95, 0.7, 1, 0.85, 0.6]} />,
  },
  {
    id: 'page',
    at: [1.7, 1.7, 0.98],
    size: PAGE,
    from: [1.6, -0.6, 1.2],
    top: (
      <>
        <line className={ISO_INK} x1={0.3} y1={0.06} x2={0.3} y2={0.94} />
        <Lines from={0.12} to={0.88} at={[0.12, 0.6]} count={5} ends={[1, 0.85, 0.95, 0.7, 1]} />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(PAGE[0], PAGE[1], 240, 'u')} d="M.12 .72H.62" />
        <Ring
          x={0.78}
          y={0.78}
          r={0.5}
          w={PAGE[0]}
          h={PAGE[1]}
          className={cn(ISO_DRAW, 'stroke-mark')}
          pathLength={1}
          style={drawn(PAGE[0], PAGE[1], 420)}
        />
      </>
    ),
  },
  {
    id: 'stamp',
    at: [7.8, 5, 0],
    size: [1.8, 1.8, 1.1],
    tone: 'stone',
    top: <Dot x={0.5} y={0.5} r={0.34} w={1.8} h={1.8} className={ISO_INK} />,
  },
  { id: 'stamp-grip', at: [8.3, 5.5, 1.1], size: [0.8, 0.8, 1.1] },
];

/** A door with a keypad: the keypad's lights come on in turn, then the door's. */
export const ACCESS: IsoPart[] = [
  floor(10.6, 8.4),
  {
    id: 'wall',
    at: [0.8, 2.6, 0],
    size: [6, 0.9, 4.8],
    tone: 'stone',
  },
  {
    id: 'door',
    at: [2.2, 3.5, 0],
    size: [3.2, 0.2, 3.9],
    left: (
      <>
        <rect className={ISO_INK} x={0.12} y={0.08} width={0.76} height={0.36} />
        <line className={ISO_INK} x1={0.8} y1={0.56} x2={0.8} y2={0.68} />
        <Dot x={0.5} y={0.26} r={0.2} w={3.2} h={3.9} className={ISO_LIGHT} style={isoDelay(520)} />
      </>
    ),
  },
  {
    id: 'pad',
    at: [7.8, 3.2, 0],
    size: [1.4, 1.2, 3],
    left: (
      <>
        <rect className={ISO_INK} x={0.18} y={0.12} width={0.64} height={0.42} />
        {[0, 1, 2].map((i) => (
          <Dot key={i} x={0.32 + i * 0.18} y={0.33} r={0.1} w={1.4} h={3} className={ISO_LIGHT} style={isoDelay(i * 130)} />
        ))}
      </>
    ),
  },
];

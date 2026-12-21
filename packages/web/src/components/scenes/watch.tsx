/**
 * Watch's scenes: alerts (a beacon lit amber, sending its signal out), activity (runs as tiles along a timeline, the newest landing at its end), an alert's channels (one
 * signal sent along lines to three receivers, each lit as it arrives) and diagnostics (a screen whose pulse draws on,
 * beside a probe whose light comes on).
 */
import { cn } from '@/etro/lib/utils';
import { Dot, ISO_ALARM, ISO_DRAW, ISO_INK, ISO_LIGHT, Lines, drawn, floor, isoDelay, type IsoPart } from './kit';

/** A run on the timeline: a tile, `h` high (how long it took). */
const run = (id: string, x: number, h: number, extra: Partial<IsoPart> = {}): IsoPart => ({
  id,
  at: [x, 3.1, 0.2],
  size: [1.3, 1.6, h],
  top: <line className={ISO_INK} x1={0.25} y1={0.5} x2={0.75} y2={0.5} />,
  ...extra,
});

/** Runs as tiles along a rail; the newest lands at its end and its light comes on. */
export const ACTIVITY: IsoPart[] = [
  floor(13, 7.6),
  { id: 'rail', at: [0.6, 3.4, 0], size: [11.8, 1, 0.2], tone: 'stone' },
  run('r-1', 1, 0.6),
  run('r-2', 3.4, 1.2),
  run('r-3', 5.8, 0.8),
  run('r-4', 8.2, 1.6),
  run('r-5', 10.6, 1, {
    from: [0, 0, 2.4],
    arrives: true,
    left: <Dot x={0.5} y={0.5} r={0.2} w={1.3} h={1} className={ISO_LIGHT} style={isoDelay(200)} />,
  }),
];

/** A receiver of the alert: a box whose light comes on when the signal reaches it. */
const receiver = (id: string, y: number, ms: number): IsoPart => ({
  id,
  at: [8.6, y, 0],
  size: [2, 1.9, 1.3],
  top: <path className={ISO_INK} d="M.18 .22H.82V.78H.18ZM.18 .22L.5 .52L.82 .22" />,
  left: <Dot x={0.78} y={0.5} r={0.17} w={2} h={1.3} className={ISO_LIGHT} style={isoDelay(ms)} />,
});

const CW = 11.6;
const CD = 9.4;
/** One alert sent along three lines; each receiver's light comes on as the line reaches it. */
export const CHANNELS: IsoPart[] = [
  {
    ...floor(CW, CD),
    top: (
      <>
        {[1.6, 4.7, 7.8].map((y, i) => (
          <path
            key={y}
            className={cn(ISO_DRAW, 'stroke-(--dp-line)')}
            pathLength={1}
            style={drawn(CW, CD, i * 110)}
            d={`M${3.8 / CW} ${4.7 / CD}C${6 / CW} ${4.7 / CD} ${6.4 / CW} ${y / CD} ${8.6 / CW} ${y / CD}`}
          />
        ))}
      </>
    ),
  },
  {
    id: 'source',
    at: [1.2, 3.4, 0],
    size: [2.6, 2.6, 2.4],
    left: (
      <>
        <Dot x={0.5} y={0.42} r={0.42} w={2.6} h={2.4} className={ISO_ALARM} />
        <Lines from={0.25} to={0.75} at={[0.78, 0.78]} count={1} />
      </>
    ),
  },
  receiver('to-1', 0.65, 300),
  receiver('to-2', 3.75, 410),
  receiver('to-3', 6.85, 520),
];

const SW = 7;
const SH = 4.2;
/** A screen whose pulse draws on, and a probe beside it whose light comes on. */
export const DIAGNOSTICS: IsoPart[] = [
  floor(11, 8.6),
  { id: 'stand', at: [3.4, 3.4, 0], size: [2.2, 1.8, 0.3], tone: 'stone' },
  {
    id: 'screen',
    at: [1, 4.2, 0.3],
    size: [SW, 0.5, SH],
    left: (
      <>
        <rect className={ISO_INK} x={0.05} y={0.08} width={0.9} height={0.84} />
        <line className={ISO_INK} x1={0.1} y1={0.72} x2={0.9} y2={0.72} />
        <path
          className={cn(ISO_DRAW, 'stroke-signal')}
          pathLength={1}
          style={drawn(SW, SH, 0)}
          d="M.1 .5H.3L.36 .28L.44 .66L.5 .5H.6L.64 .4L.68 .5H.9"
        />
      </>
    ),
  },
  {
    id: 'probe',
    at: [8.6, 3.6, 0],
    size: [1.6, 1.6, 2],
    left: (
      <>
        <Lines from={0.2} to={0.8} at={[0.2, 0.36]} count={2} />
        <Dot x={0.5} y={0.66} r={0.22} w={1.6} h={2} className={ISO_LIGHT} style={isoDelay(360)} />
      </>
    ),
  },
];

/** A beacon whose light comes on amber, and the two lines it sends out across the ground. */
export const ALERTS: IsoPart[] = [
  {
    ...floor(10.4, 9.4),
    top: (
      <>
        <path
          className={cn(ISO_DRAW, 'stroke-(--dp-line)')}
          pathLength={1}
          style={drawn(10.4, 9.4, 380)}
          d="M.78 .3C.86 .44 .86 .62 .74 .76"
        />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(10.4, 9.4, 460)} d="M.9 .22C1 .42 1 .7 .84 .88" />
      </>
    ),
  },
  { id: 'base', at: [2.2, 2.4, 0], size: [4.4, 4.4, 0.8], tone: 'stone' },
  {
    id: 'lamp',
    at: [2.8, 3, 0.8],
    size: [3.2, 3.2, 2.6],
    left: (
      <>
        <Dot x={0.5} y={0.5} r={0.62} w={3.2} h={2.6} className={ISO_ALARM} style={isoDelay(120)} />
        <Lines upright from={0.1} to={0.9} at={[0.12, 0.88]} count={2} />
      </>
    ),
    right: <Lines upright from={0.1} to={0.9} at={[0.12, 0.88]} count={3} />,
  },
  { id: 'cap', at: [2.5, 2.7, 3.4], size: [3.8, 3.8, 0.45], tone: 'stone', from: [0, 0, 0.9] },
];

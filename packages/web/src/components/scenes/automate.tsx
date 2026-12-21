/**
 * Automate's scenes: a workflow (steps joined by a line that draws on, each step's light coming on as the line reaches
 * it) and a blueprint (a plan whose parts rise out of the sheet where it marks them).
 */
import { cn } from '@/etro/lib/utils';
import { Dot, ISO_DRAW, ISO_INK, ISO_LIGHT, drawn, floor, isoDelay, type IsoPart } from './kit';

const W = 12.4;
const D = 9;
/** A step: a tile with its light, which comes on `ms` after the scene starts. */
const step = (id: string, x: number, y: number, ms: number): IsoPart => ({
  id,
  at: [x, y, 0],
  size: [2.2, 2.2, 0.7],
  top: <rect className={ISO_INK} x={0.3} y={0.3} width={0.4} height={0.4} />,
  left: <Dot x={0.8} y={0.5} r={0.13} w={2.2} h={0.7} className={ISO_LIGHT} style={isoDelay(ms)} />,
});

/** Four steps; the line between them draws on and each step's light comes on as it is reached. */
export const WORKFLOWS: IsoPart[] = [
  {
    ...floor(W, D),
    // from the middle of each step to the next, on the ground (in the floor's 0 to 1)
    top: (
      <path
        className={cn(ISO_DRAW, 'stroke-(--dp-line)')}
        pathLength={1}
        style={drawn(W, D, 0)}
        d={`M${1.9 / W} ${2.1 / D}H${5.3 / W}V${6.6 / D}H${10.3 / W}V${2.9 / D}`}
      />
    ),
  },
  step('s-1', 0.8, 1, 0),
  step('s-2', 4.2, 1, 140),
  step('s-3', 4.2, 5.5, 280),
  step('s-4', 9.2, 5.5, 420),
  step('s-5', 9.2, 1.8, 560),
];

/** A plan: three outlines on a sheet, and the parts they mark rising out of it. */
const PLAN = { x: 0.9, y: 0.9, w: 9.6, d: 7.4 };
const PART_SPOTS: [number, number, number, number][] = [
  // x, y, size across, height
  [1.8, 1.8, 2.2, 1.6],
  [5.2, 1.8, 2.2, 1.1],
  [1.8, 4.9, 2.2, 0.8],
  [5.2, 4.9, 4.4, 1.3],
];
export const BLUEPRINTS: IsoPart[] = [
  floor(11.4, 9.2),
  {
    id: 'sheet',
    at: [PLAN.x, PLAN.y, 0],
    size: [PLAN.w, PLAN.d, 0.1],
    top: (
      <>
        {PART_SPOTS.map(([x, y, s], i) => (
          <rect
            key={i}
            className={cn(ISO_INK, '[stroke-dasharray:3_3]')}
            x={(x - PLAN.x) / PLAN.w}
            y={(y - PLAN.y) / PLAN.d}
            width={(i === 3 ? s : 2.2) / PLAN.w}
            height={2.2 / PLAN.d}
          />
        ))}
        <line className={ISO_INK} x1={0.9} y1={0.1} x2={0.9} y2={0.45} />
      </>
    ),
  },
  ...PART_SPOTS.map(([x, y, s, h], i): IsoPart => ({
    id: `part-${i}`,
    at: [x, y, 0.1],
    size: [s, 2.2, h],
    tone: i % 2 ? 'stone' : 'paper',
    from: [0, 0, -h - 0.1],
    within: { at: [x - 0.1, y - 0.1, 0.1], size: [s + 0.2, 2.4, 6] },
    delay: i * 110,
  })),
];

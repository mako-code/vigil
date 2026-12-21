/**
 * The Fleet's scenes, and the Dashboard's, which looks over them: servers (two racks, a unit sliding into one, the
 * lights coming on), containers (crates on a host, one more landing), swarms (three nodes joined by lines, a service
 * landing on the third), terminals (a console, its lines typed in and its cursor lit), and the overview.
 */
import { cn } from '@/etro/lib/utils';
import { Dot, ISO_DRAW, ISO_INK, ISO_LIGHT, Lines, crate, drawn, floor, isoDelay, unit, type IsoPart } from './kit';

/** Two racks of units: one runs; a unit slides into the other and its lights come on one after another. */
export const SERVERS: IsoPart[] = [
  floor(11.6, 8.4),
  unit('a-1', [0.8, 1.6, 0], [4.4, 4.2, 0.95], 'lit'),
  unit('a-2', [0.8, 1.6, 1.05], [4.4, 4.2, 0.95], 'lit'),
  unit('a-3', [0.8, 1.6, 2.1], [4.4, 4.2, 0.95], 'lit'),
  unit('a-4', [0.8, 1.6, 3.15], [4.4, 4.2, 0.95], 'lit'),
  unit('b-1', [6.4, 1.6, 0], [4.4, 4.2, 0.95], 'late', 120),
  unit('b-2', [6.4, 1.6, 1.05], [4.4, 4.2, 0.95], 'late', 240),
  { ...unit('b-3', [6.4, 1.6, 2.1], [4.4, 4.2, 0.95], 'late', 360), from: [0, 3.2, 0], arrives: true },
];

/** Crates on a host: one more lands on the stack. */
export const CONTAINERS: IsoPart[] = [
  floor(11, 8.8),
  unit('host', [0.8, 1, 0], [9.4, 6.8, 0.7], 'lit'),
  crate('c-1', [1.4, 1.6, 0.7]),
  crate('c-2', [4.1, 1.6, 0.7]),
  crate('c-3', [6.8, 1.6, 0.7]),
  crate('c-4', [1.4, 4.4, 0.7]),
  crate('c-5', [4.1, 4.4, 0.7]),
  { ...crate('c-6', [4.1, 1.6, 2.3]), from: [0, 0, 2.4], arrives: true },
];

/** A node of a swarm: a server's unit with a service on it. */
const node = (id: string, x: number, y: number): IsoPart => ({ ...unit(id, [x, y, 0], [3, 3, 0.8], 'lit') });

/** Three nodes: the lines between them draw on, then a service lands on the third. */
export const SWARMS: IsoPart[] = [
  {
    ...floor(12, 9.4),
    // the overlay network: lines on the ground from node to node (their middles, in the floor's 0 to 1)
    top: (
      <>
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(12, 9.4, 0)} d="M.2 .26H.76" />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(12, 9.4, 140)} d="M.2 .26L.47 .76" />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(12, 9.4, 280)} d="M.76 .26L.47 .76" />
      </>
    ),
  },
  node('n-1', 0.9, 1),
  node('n-2', 7.6, 1),
  node('n-3', 4.2, 5.7),
  crate('s-1', [1.6, 1.7, 0.8], [1.6, 1.6, 1.1]),
  crate('s-2', [8.3, 1.7, 0.8], [1.6, 1.6, 1.1]),
  { ...crate('s-3', [4.9, 6.4, 0.8], [1.6, 1.6, 1.1]), from: [0, 0, 2.2], arrives: true, delay: 360 },
];

/** A console: its lines are typed in one after another and its cursor comes on. */
export const TERMINALS: IsoPart[] = [
  floor(11, 8.6),
  { id: 'stand', at: [3.9, 3.4, 0], size: [2.2, 1.8, 0.3], tone: 'stone' },
  {
    id: 'screen',
    at: [1.3, 4.2, 0.3],
    size: [7.4, 0.5, 4.4],
    left: (
      <>
        <rect className={ISO_INK} x={0.05} y={0.08} width={0.9} height={0.84} />
        <path className={ISO_INK} d="M.1 .2L.14 .25L.1 .3" />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(7.4, 4.4, 0, 'u')} d="M.19 .25H.62" />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(7.4, 4.4, 120, 'u')} d="M.1 .42H.78" />
        <path className={cn(ISO_DRAW, 'stroke-(--dp-line)')} pathLength={1} style={drawn(7.4, 4.4, 240, 'u')} d="M.1 .56H.5" />
        <path className={ISO_INK} d="M.1 .7L.14 .75L.1 .8" />
        <rect className={ISO_LIGHT} style={isoDelay(300)} x={0.18} y={0.7} width={0.045} height={0.1} />
      </>
    ),
  },
  {
    id: 'keys',
    at: [1.9, 5.6, 0],
    size: [6.2, 2.2, 0.3],
    top: <Lines from={0.1} to={0.9} at={[0.25, 0.75]} count={3} />,
  },
];

/** The watch over the fleet: a rack, crates, a beacon. A crate lands, and the beacon's light comes on: all is seen. */
export const DASHBOARD: IsoPart[] = [
  floor(12, 9),
  unit('r-1', [0.9, 1.2, 0], [3.6, 3.6, 0.9], 'lit'),
  unit('r-2', [0.9, 1.2, 1], [3.6, 3.6, 0.9], 'lit'),
  unit('r-3', [0.9, 1.2, 2], [3.6, 3.6, 0.9], 'late', 200),
  crate('c-1', [5.6, 1.2, 0], [2, 2, 1.4]),
  crate('c-2', [8, 1.2, 0], [2, 2, 1.4]),
  { ...crate('c-3', [5.6, 1.2, 1.5], [2, 2, 1.4]), from: [0, 0, 2.2], arrives: true },
  { id: 'beacon-base', at: [6.2, 5.4, 0], size: [2.4, 2.4, 0.5], tone: 'stone' },
  {
    id: 'beacon',
    at: [6.6, 5.8, 0.5],
    size: [1.6, 1.6, 1.6],
    left: <Dot x={0.5} y={0.5} r={0.3} w={1.6} h={1.6} className={ISO_LIGHT} style={isoDelay(360)} />,
  },
  { id: 'beacon-cap', at: [6.5, 5.7, 2.1], size: [1.8, 1.8, 0.3], tone: 'stone' },
];

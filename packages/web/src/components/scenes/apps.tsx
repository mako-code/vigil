/**
 * The Apps group's scenes: an app (a compose file's services landing on a server), a build (layers stacking into an
 * image) and a sandbox (a microVM sealed on its host, its light coming on).
 */
import { Dot, ISO_INK, ISO_LIGHT, ISO_LIT, ISO_SOLID, Lines, floor, isoDelay, sheet, unit, type IsoPart } from './kit';

/** A service of the stack: a block with its name on its front. */
const service = (id: string, x: number, extra: Partial<IsoPart> = {}): IsoPart => ({
  id,
  at: [x, 3.1, 1.1],
  size: [1.6, 1.6, 1.4],
  left: <Lines from={0.2} to={0.8} at={[0.34, 0.5]} count={2} ends={[1, 0.6]} />,
  ...extra,
});

/** A compose file beside a server: its services land on the server one after another, and the server's light comes on. */
export const APPS: IsoPart[] = [
  floor(11.4, 8.6),
  unit('server', [0.8, 1.6, 0], [6.4, 5.2, 1.1], 'late', 260),
  service('svc-1', 1.3),
  service('svc-2', 3.3, { from: [0, 0, 2.6], arrives: true }),
  service('svc-3', 5.3, { from: [0, 0, 2.6], arrives: true, delay: 120 }),
  sheet('compose', [8.2, 1.2, 0], [2.4, 3.2, 0.12], [0.6, 0.9, 0.9, 0.55, 0.9, 0.7]),
];

/** A layer of an image: a slab. */
const layer = (id: string, z: number, tone: IsoPart['tone'], extra: Partial<IsoPart> = {}): IsoPart => ({
  id,
  at: [4.6, 2, z],
  size: [4.6, 4.6, 0.5],
  tone,
  left: <line className={ISO_INK} x1={0.1} y1={0.5} x2={0.3} y2={0.5} />,
  ...extra,
});

/** A Dockerfile, and the image's layers stacking up beside it: the last one takes its tag and its light comes on. */
export const BUILDS: IsoPart[] = [
  floor(11, 8.6),
  sheet('dockerfile', [0.9, 1.4, 0], [2.6, 3.4, 0.12], [0.5, 1, 0.8, 1, 0.6]),
  layer('layer-1', 0, 'stone'),
  layer('layer-2', 0.56, 'paper'),
  layer('layer-3', 1.12, 'stone', { from: [0, 0, 2.2], arrives: true }),
  layer('layer-4', 1.68, 'paper', {
    from: [0, 0, 2.6],
    arrives: true,
    delay: 120,
    top: (
      <>
        <rect className={ISO_SOLID} x={0.2} y={0.2} width={0.34} height={0.1} />
        <Dot x={0.78} y={0.25} r={0.22} w={4.6} h={4.6} className={ISO_LIGHT} style={isoDelay(240)} />
      </>
    ),
  }),
];

/** A sandbox's body: its own small window on the front, and its light. */
const vm = (id: string, x: number, h: number, light: 'lit' | 'late'): IsoPart => ({
  id,
  at: [x, 2.3, 0.8],
  size: [3, 3, h],
  left: (
    <>
      <rect className={ISO_INK} x={0.16} y={0.24} width={0.42} height={0.3} />
      <Dot
        x={0.8}
        y={0.38}
        r={0.2}
        w={3}
        h={h}
        className={light === 'late' ? ISO_LIGHT : ISO_LIT}
        style={light === 'late' ? isoDelay(420) : undefined}
      />
    </>
  ),
});

/**
 * Two microVMs on their host: one runs; the other's lid comes down and seals it, then its light comes on as it boots.
 */
export const SANDBOXES: IsoPart[] = [
  floor(11, 8.6),
  unit('host', [0.7, 1.4, 0], [9.6, 5.8, 0.8], 'lit'),
  vm('vm-1', 1.6, 2.8, 'lit'),
  { id: 'vm-1-lid', at: [1.45, 2.15, 3.6], size: [3.3, 3.3, 0.36], tone: 'stone' },
  vm('vm-2', 5.9, 2.8, 'late'),
  { id: 'vm-2-lid', at: [5.75, 2.15, 3.6], size: [3.3, 3.3, 0.36], tone: 'stone', from: [0, 0, 1.8] },
];

/**
 * Settings' scenes and your account's: settings (a panel whose sliders move), people (badges in a stand, a new one
 * dropping in), integrations (a plug pushed into a socket, its light coming on), backups (a copy of a volume sinking
 * into an archive), import (crates carried over from another tray, their outlines left behind) and your account (your
 * badge set into its stand).
 */
import { cn } from '@/etro/lib/utils';
import { Dot, ISO_DRAW, ISO_INK, ISO_LIGHT, ISO_SOLID, Lines, crate, drawn, floor, isoDelay, type IsoPart } from './kit';

/** A knob on a slider's track: it slides `by` along the track when the scene plays, `ms` after it starts. */
const knob = (id: string, x: number, y: number, by: number, ms: number): IsoPart => ({
  id,
  at: [x, y, 0.6],
  size: [0.9, 0.9, 0.5],
  to: [by, 0, 0],
  delay: ms,
});

const PW = 8.8;
const PD = 6.2;
/** A panel of three sliders: their knobs slide to new places. */
export const SETTINGS: IsoPart[] = [
  floor(11.2, 8.8),
  {
    id: 'panel',
    at: [1.2, 1.3, 0],
    size: [PW, PD, 0.6],
    top: <Lines from={0.08} to={0.92} at={[0.22, 0.78]} count={3} />,
    left: <Dot x={0.94} y={0.5} r={0.12} w={PW} h={0.6} className={ISO_LIGHT} style={isoDelay(300)} />,
  },
  knob('k-1', 2.4, 1.3 + PD * 0.22 - 0.45, 3.4, 0),
  knob('k-2', 7.2, 1.3 + PD * 0.5 - 0.45, -2.6, 90),
  knob('k-3', 3.4, 1.3 + PD * 0.78 - 0.45, 4, 180),
];

/** A person's badge: a face and a name on its front. */
const badge = (id: string, x: number, extra: Partial<IsoPart> = {}): IsoPart => ({
  id,
  at: [x, 4.4, 0.5],
  size: [2, 0.3, 2.8],
  left: (
    <>
      <Dot x={0.5} y={0.32} r={0.46} w={2} h={2.8} className={ISO_INK} />
      <Lines from={0.24} to={0.76} at={[0.64, 0.76]} count={2} ends={[1, 0.6]} />
    </>
  ),
  ...extra,
});

/** Badges in a stand: a new one drops into its place. */
export const PEOPLE: IsoPart[] = [
  floor(10.8, 8.4),
  { id: 'stand', at: [1, 3.9, 0], size: [8.8, 1.3, 0.5], tone: 'stone' },
  badge('b-1', 1.6),
  badge('b-2', 4.4),
  badge('b-3', 7.2, { from: [0, 0, 2.8], arrives: true, accent: 'mine' }),
];

/** A plug pushed into a socket; the socket's light comes on. */
export const INTEGRATIONS: IsoPart[] = [
  floor(12, 8.4),
  {
    id: 'socket',
    at: [1, 1.8, 0],
    size: [3.4, 4.2, 3.2],
    left: <Dot x={0.76} y={0.3} r={0.2} w={3.4} h={3.2} className={ISO_LIGHT} style={isoDelay(260)} />,
    right: (
      <>
        <rect className={ISO_SOLID} x={0.32} y={0.42} width={0.06} height={0.14} />
        <rect className={ISO_SOLID} x={0.62} y={0.42} width={0.06} height={0.14} />
      </>
    ),
  },
  {
    id: 'plug',
    at: [4.4, 2.6, 0.8],
    size: [1.8, 2.6, 1.5],
    from: [2.4, 0, 0],
    left: <Lines upright from={0.2} to={0.8} at={[0.3, 0.7]} count={2} />,
  },
  {
    id: 'cable',
    at: [6.2, 3.55, 1.25],
    size: [4.8, 0.7, 0.6],
    tone: 'stone',
    from: [2.4, 0, 0],
  },
];

/** A volume's copy sinking into an archive; a line from the volume draws on, then the archive's light comes on. */
export const BACKUPS: IsoPart[] = [
  {
    ...floor(11.6, 8.6),
    top: (
      <path
        className={cn(ISO_DRAW, 'stroke-(--dp-line)')}
        pathLength={1}
        style={drawn(11.6, 8.6, 0, 'u')}
        d={`M${4.4 / 11.6} ${4.2 / 8.6}H${6.6 / 11.6}`}
      />
    ),
  },
  {
    id: 'volume',
    at: [1.2, 2.8, 0],
    size: [3.2, 3.2, 3.4],
    left: <Lines from={0} to={1} at={[0.28, 0.64]} count={3} />,
    right: <Lines from={0} to={1} at={[0.28, 0.64]} count={3} />,
    top: <Dot x={0.5} y={0.5} r={0.6} w={3.2} h={3.2} className={ISO_INK} />,
  },
  {
    id: 'archive',
    at: [6.6, 2.4, 0],
    size: [4, 4, 2.2],
    top: <rect className={ISO_SOLID} x={0.2} y={0.46} width={0.6} height={0.08} />,
    left: (
      <>
        <rect className={ISO_INK} x={0.3} y={0.3} width={0.4} height={0.16} />
        <Dot x={0.86} y={0.7} r={0.17} w={4} h={2.2} className={ISO_LIGHT} style={isoDelay(400)} />
      </>
    ),
  },
  {
    id: 'copy',
    at: [7.6, 4.25, 0.9],
    size: [2, 0.3, 1.6],
    from: [0, 0, 2.6],
    within: { at: [7.6, 4.25, 2.2], size: [2, 0.3, 6] },
    lift: 0.6,
    delay: 160,
    left: <Lines from={0.2} to={0.8} at={[0.3, 0.5]} count={2} ends={[1, 0.6]} />,
  },
];

/** Crates carried from another tray onto yours; where they stood is left as an outline. */
export const IMPORT: IsoPart[] = [
  floor(12.6, 8.2),
  { id: 'theirs', at: [0.5, 1.6, 0], size: [4.2, 5, 0.25], tone: 'stone' },
  { id: 'was-1', at: [0.9, 2.4, 0.25], size: [1.6, 1.6, 1.2], tone: 'ghost' },
  { id: 'was-2', at: [2.8, 2.4, 0.25], size: [1.6, 1.6, 1.2], tone: 'ghost' },
  { id: 'yours', at: [6.6, 1.2, 0], size: [5.4, 5.8, 0.6] },
  { ...crate('c-1', [7.2, 1.8, 0.6], [1.9, 1.9, 1.4]), from: [-6.3, 0.6, -0.35] },
  { ...crate('c-2', [9.4, 3.8, 0.6], [1.9, 1.9, 1.4]), from: [-6.6, -1.4, -0.35], delay: 120 },
  crate('c-3', [7.2, 4.4, 0.6], [1.9, 1.9, 1.4]),
];

/** Your badge set into its stand: yours, edged as what is yours. */
export const ACCOUNT: IsoPart[] = [
  floor(9.6, 8),
  { id: 'stand', at: [1.8, 3.6, 0], size: [6, 1.5, 0.5], tone: 'stone' },
  {
    id: 'badge',
    at: [2.4, 4.2, 0.2],
    size: [4.8, 0.3, 3.4],
    from: [0, 0, 1.6],
    within: { at: [2.4, 4.2, 0.5], size: [4.8, 0.3, 8] },
    lift: 0.6,
    accent: 'mine',
    left: (
      <>
        <Dot x={0.24} y={0.42} r={0.7} w={4.8} h={3.4} className={ISO_INK} />
        <Lines from={0.46} to={0.88} at={[0.32, 0.54]} count={3} ends={[1, 0.7, 0.5]} />
        <rect className={ISO_SOLID} x={0.42} y={0.06} width={0.16} height={0.05} />
      </>
    ),
  },
  {
    id: 'key',
    at: [7.6, 5.4, 0],
    size: [1.2, 1.9, 0.3],
    tone: 'stone',
    top: <Dot x={0.5} y={0.28} r={0.3} w={1.2} h={1.9} className={ISO_INK} />,
  },
];

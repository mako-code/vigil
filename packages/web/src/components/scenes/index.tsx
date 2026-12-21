/**
 * Vigil's scenes, a chunk of their own (components/Scene.tsx loads it once a page with a scene is drawn): one small
 * isometric picture per place, built with Etro's iso kit (src/etro/ui/iso.tsx) and drawn only in Etro's tokens. Each
 * shows its place's job literally and plays it once: parts travel home on the morph spring, lines draw on, lights come
 * on, all within a second. Under Reduce motion every part lands at once and no line draws on (Etro's tokens are 0).
 * The picture is aria-hidden: the page or the card that holds it says what it is.
 */
import { Iso } from '@/etro/ui/iso';
import type { SceneName } from '../Scene';
import { APPS, BUILDS, SANDBOXES } from './apps';
import { CONTAINERS, DASHBOARD, SERVERS, SWARMS, TERMINALS } from './fleet';
import { BLUEPRINTS, WORKFLOWS } from './automate';
import { ACCESS, APPROVALS, AUDIT, SECRETS } from './security';
import { ACTIVITY, ALERTS, CHANNELS, DIAGNOSTICS } from './watch';
import { ACCOUNT, BACKUPS, IMPORT, INTEGRATIONS, PEOPLE, SETTINGS } from './settings';
import type { IsoPart } from './kit';
import './scenes.css';

const SCENES: Record<SceneName, IsoPart[]> = {
  dashboard: DASHBOARD,
  apps: APPS,
  builds: BUILDS,
  sandboxes: SANDBOXES,
  servers: SERVERS,
  containers: CONTAINERS,
  swarms: SWARMS,
  terminals: TERMINALS,
  workflows: WORKFLOWS,
  blueprints: BLUEPRINTS,
  secrets: SECRETS,
  approvals: APPROVALS,
  audit: AUDIT,
  activity: ACTIVITY,
  alerts: ALERTS,
  channels: CHANNELS,
  diagnostics: DIAGNOSTICS,
  settings: SETTINGS,
  people: PEOPLE,
  access: ACCESS,
  integrations: INTEGRATIONS,
  backups: BACKUPS,
  import: IMPORT,
  account: ACCOUNT,
};

/** how the picture sits in its box: against its end, or in its middle (SVG's own words) */
const END = 'xMaxYMid meet'; // i18n-ignore
const MIDDLE = 'xMidYMid meet'; // i18n-ignore

/** One scene, played while `active`; in its box, against its end (`end`: a header's) or in its middle. */
export default function SceneArt(p: { name: SceneName; active: boolean; className?: string; end?: boolean }) {
  return <Iso parts={SCENES[p.name]} active={p.active} className={p.className} preserveAspectRatio={p.end ? END : MIDDLE} />;
}

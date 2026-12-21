/**
 * Vigil's concepts drawn with Etro's icons (src/etro/ui/icons-*): one icon per resource type and per place, so the
 * sidebar, the command bar, a list's rows and a page's header draw the same thing for the same idea.
 */
import type { ResourceType } from '@vigil/shared';
import {
  ActivityIcon,
  BellIcon,
  BoxIcon,
  CalendarClockIcon,
  ContainerIcon,
  DashboardIcon,
  FileCheckIcon,
  FlaskIcon,
  HammerIcon,
  HistoryIcon,
  KeyRoundIcon,
  LayersIcon,
  MegaphoneIcon,
  PackageIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  TemplateIcon,
  TerminalIcon,
  WebhookIcon,
  WorkflowIcon,
} from '@/etro/ui/icons';
import type { GlyphComponent } from '@/etro/ui/icon';

export type Icon = GlyphComponent;

/** each resource type's icon */
export const TYPE_ICON: Record<ResourceType, Icon> = {
  App: PackageIcon,
  Build: HammerIcon,
  Sandbox: FlaskIcon,
  Server: ServerIcon,
  Swarm: LayersIcon,
  Workflow: WorkflowIcon,
  Blueprint: TemplateIcon,
  NotificationChannel: MegaphoneIcon,
};

/** each place's icon (lib/places.ts), by its id */
export const PLACE_ICON: Record<string, Icon> = {
  dashboard: DashboardIcon,
  apps: TYPE_ICON.App,
  builds: TYPE_ICON.Build,
  sandboxes: TYPE_ICON.Sandbox,
  servers: TYPE_ICON.Server,
  containers: ContainerIcon,
  swarms: TYPE_ICON.Swarm,
  terminals: TerminalIcon,
  workflows: TYPE_ICON.Workflow,
  blueprints: TYPE_ICON.Blueprint,
  schedules: CalendarClockIcon,
  secrets: KeyRoundIcon,
  approvals: ShieldCheckIcon,
  audit: FileCheckIcon,
  activity: HistoryIcon,
  alerts: BellIcon,
  events: ActivityIcon,
  settings: SettingsIcon,
  webhooks: WebhookIcon,
  services: BoxIcon,
};

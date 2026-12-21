// Specific routes come first so /apps/new wins over /apps/:id.
import type { ResourceType } from '@vigil/shared';
import { page, route, type FirstReads } from './lib/router';
import { readAhead, resourceParams } from './lib/api';

/**
 * A resource page's first read: its record, by the path's param (`id`, or the volume's `server`), as lib/resource
 * `useResource` reads it. An app's page also lists its services at once (pages/app/Services `useServices`).
 */
const record =
  (type: ResourceType, param = 'id'): FirstReads =>
  (p) => [readAhead(`Get${type}`, resourceParams(type, p[param]!))];
const appFirst: FirstReads = (p, me) => [...record('App')(p, me), readAhead('ListAppServices', { app: p.id! })];
/** Settings › Users, an admin's page (pages/settings/UsersPage): the people, the invitations, the groups */
const usersFirst: FirstReads = (_, me) =>
  me.admin || me.super_admin ? [readAhead('ListUsers', {}), readAhead('ListInvitations', {}), readAhead('ListUserGroups', {})] : [];

const ResourceList = page(() => import('./pages/ResourceList'), 'ResourceList');
const AppPage = page(() => import('./pages/AppPage'), 'AppPage');
const BuildPage = page(() => import('./pages/BuildPage'), 'BuildPage');
const BuildNew = page(() => import('./pages/BuildNew'), 'BuildNew');
const SandboxNew = page(() => import('./pages/SandboxNew'), 'SandboxNew');
const SandboxPage = page(() => import('./pages/SandboxPage'), 'SandboxPage');
const ActivityPage = page(() => import('./pages/ActivityPage'), 'ActivityPage');
const RunPage = page(() => import('./pages/RunPage'), 'RunPage');
const AlertsPage = page(() => import('./pages/AlertsPage'), 'AlertsPage');
const NotificationChannelNew = page(() => import('./pages/NotificationChannelNew'), 'NotificationChannelNew');
const NotificationChannelPage = page(() => import('./pages/NotificationChannelPage'), 'NotificationChannelPage');
const AuditPage = page(() => import('./pages/AuditPage'), 'AuditPage');
const ApprovalsPage = page(() => import('./pages/ApprovalsPage'), 'ApprovalsPage');
const ApprovalPage = page(() => import('./pages/ApprovalPage'), 'ApprovalPage');
const SecretsPage = page(() => import('./pages/secrets/SecretsPage'), 'SecretsPage');
const SecretPage = page(() => import('./pages/secrets/SecretPage'), 'SecretPage');
const EnvironmentPage = page(() => import('./pages/secrets/EnvironmentPage'), 'EnvironmentPage');
const WorkflowsPage = page(() => import('./pages/WorkflowsPage'), 'WorkflowsPage');
const WorkflowPage = page(() => import('./pages/WorkflowPage'), 'WorkflowPage');
const WorkflowNew = page(() => import('./pages/WorkflowNew'), 'WorkflowNew');
const BlueprintPage = page(() => import('./pages/BlueprintPage'), 'BlueprintPage');
const BlueprintNew = page(() => import('./pages/BlueprintNew'), 'BlueprintNew');
const ServerPage = page(() => import('./pages/ServerPage'), 'ServerPage');
const ServerNew = page(() => import('./pages/ServerNew'), 'ServerNew');
const VolumePage = page(() => import('./pages/VolumePage'), 'VolumePage');
const VolumeBackupPage = page(() => import('./pages/VolumeBackupPage'), 'VolumeBackupPage');
const ContainersPage = page(() => import('./pages/ContainersPage'), 'ContainersPage');
const ContainerPage = page(() => import('./pages/ContainerPage'), 'ContainerPage');
const TerminalsPage = page(() => import('./pages/TerminalsPage'), 'TerminalsPage');
const TerminalPage = page(() => import('./pages/TerminalPage'), 'TerminalPage');
const SwarmPage = page(() => import('./pages/SwarmPage'), 'SwarmPage');
const Dashboard = page(() => import('./pages/Dashboard'), 'Dashboard');
const ProfilePage = page(() => import('./pages/ProfilePage'), 'ProfilePage');
const ApiReferencePage = page(() => import('./pages/ApiReference'), 'ApiReferencePage');
const GithubAppPage = page(() => import('./pages/settings/GithubAppPage'), 'GithubAppPage');
const ImportPage = page(() => import('./pages/settings/ImportPage'), 'ImportPage');
const CorePage = page(() => import('./pages/settings/CorePage'), 'CorePage');
const DiagnosticsPage = page(() => import('./pages/DiagnosticsPage'), 'DiagnosticsPage');
const BackupsPage = page(() => import('./pages/settings/BackupsPage'), 'BackupsPage');
const BuildsPage = page(() => import('./pages/settings/BuildsPage'), 'BuildsPage');
const OnboardingPage = page(() => import('./pages/settings/OnboardingPage'), 'OnboardingPage');
const ProvidersPage = page(() => import('./pages/settings/ProvidersPage'), 'ProvidersPage');
const TagsPage = page(() => import('./pages/settings/TagsPage'), 'TagsPage');
const TemplateSourcesPage = page(() => import('./pages/settings/TemplateSourcesPage'), 'TemplateSourcesPage');
const AiPage = page(() => import('./pages/settings/AiPage'), 'AiPage');
const SettingsHome = page(() => import('./pages/settings/SettingsHome'), 'SettingsHome');
const UsersPage = page(() => import('./pages/settings/UsersPage'), 'UsersPage');
const UserPage = page(() => import('./pages/settings/UserPage'), 'UserPage');
const GroupsPage = page(() => import('./pages/settings/GroupsPage'), 'GroupsPage');
const GroupPage = page(() => import('./pages/settings/GroupPage'), 'GroupPage');
const SignInPage = page(() => import('./pages/settings/SignInPage'), 'SignInPage');
const DirectoryPage = page(() => import('./pages/settings/DirectoryPage'), 'DirectoryPage');
const SecurityPolicyPage = page(() => import('./pages/settings/SecurityPolicyPage'), 'SecurityPolicyPage');
const ScanPolicyPage = page(() => import('./pages/settings/ScanPolicyPage'), 'ScanPolicyPage');
const CiTrustPage = page(() => import('./pages/settings/CiTrustPage'), 'CiTrustPage');

route('/', Dashboard);
// Activity: Runs and changes, then Docker events
route('/activity', ActivityPage);
route('/activity/:id', RunPage);
const AppNew = page(() => import('./pages/AppNew'), 'AppNew');
// New app: compose (written here, git, a folder, a template), or ?from=image: one image's form (AppNewImage)
route('/apps/new', AppNew);
route('/apps/:id', AppPage, {}, appFirst);
route('/apps/:id/services/:service', AppPage, {}, appFirst);
route('/servers/new', ServerNew);
route('/servers/:id', ServerPage, {}, record('Server'));
route('/sandboxes/new', SandboxNew);
route('/sandboxes/:id', SandboxPage, {}, record('Sandbox'));
route('/builds/new', BuildNew);
route('/builds/:id', BuildPage, {}, record('Build'));
route('/workflows/new', WorkflowNew);
route('/workflows/:id', WorkflowPage, {}, record('Workflow'));
route('/blueprints/new', BlueprintNew);
route('/blueprints/:id', BlueprintPage, {}, record('Blueprint'));
// Alerts: Open, History, then Channels; a channel's pages are under Alerts
route('/alerts', AlertsPage);
route('/alerts/channels/new', NotificationChannelNew);
route('/alerts/channels/:id', NotificationChannelPage, {}, record('NotificationChannel'));
route('/swarms/:id', SwarmPage, {}, record('Swarm'));
// Secrets: the secrets, then Syncs for admins
route('/secrets', SecretsPage);
route('/secrets/s/:id', SecretPage);
route('/secrets/e/:slug', EnvironmentPage);
route('/containers', ContainersPage);
route('/containers/:server/:container', ContainerPage);
route('/volumes/:server/:volume/backups/:dest/:stamp', VolumeBackupPage, {}, record('Server', 'server'));
route('/volumes/:server/:volume', VolumePage, {}, record('Server', 'server'));
route('/terminals', TerminalsPage);
route('/terminals/:kind', TerminalPage);
route('/audit', AuditPage);
route('/approvals', ApprovalsPage);
route('/approvals/:id', ApprovalPage);
route('/settings/diagnostics', DiagnosticsPage);
// Your account (the account menu): Profile, Sign-in, Sessions, API keys, Appearance
route('/profile', ProfilePage);
route('/settings', SettingsHome);
route('/settings/users', UsersPage, {}, usersFirst);
route('/settings/users/:id', UserPage);
route('/settings/groups', GroupsPage);
route('/settings/groups/:id', GroupPage);
route('/settings/providers', ProvidersPage);
route('/settings/tags', TagsPage);
route('/settings/onboarding', OnboardingPage);
route('/settings/backups', BackupsPage);
route('/settings/github', GithubAppPage);
route('/settings/templates', TemplateSourcesPage);
route('/settings/import', ImportPage);
route('/settings/builds', BuildsPage);
route('/settings/scans', ScanPolicyPage);
route('/settings/ai', AiPage);
route('/settings/sign-in', SignInPage);
route('/settings/sign-in/directory', DirectoryPage);
route('/settings/security', SecurityPolicyPage);
route('/settings/ci-trust', CiTrustPage);
route('/settings/core', CorePage);
route('/api', ApiReferencePage);
// each kind's list (ResourceList for every kind; NotificationChannel's is the Alerts page's Channels tab)
route('/apps', ResourceList, { type: 'App' });
route('/servers', ResourceList, { type: 'Server' });
route('/swarms', ResourceList, { type: 'Swarm' });
route('/builds', ResourceList, { type: 'Build' });
// Workflows: the workflows, then Schedules
route('/workflows', WorkflowsPage);
route('/blueprints', ResourceList, { type: 'Blueprint' });
route('/sandboxes', ResourceList, { type: 'Sandbox' });

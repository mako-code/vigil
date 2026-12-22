/**
 * The name of each alert type, and the types in groups (a notification channel's choice of what it is sent). The bell,
 * the side cards, the Alerts page and the channel pages say a type with these; this module stays small and apart from
 * the pages, so the window can name a type without loading a page.
 */
import { t } from '../i18n';

export const ALERT_WORDS: Record<string, string> = {
  Test: 'Test',
  get ServerUnreachable() {
    return t('alerts.unreachable');
  },
  ServerCpu: 'CPU',
  get ServerMem() {
    return t('alerts.memory');
  },
  get ServerDisk() {
    return t('alerts.disk');
  },
  get ServerVersionMismatch() {
    return t('alerts.agentVersion');
  },
  get SwarmUnhealthy() {
    return t('alerts.swarmUnhealthy');
  },
  get ImageVulnerabilities() {
    return t('alerts.imageVulnerabilities');
  },
  get ImageUpdateBlocked() {
    return t('alerts.updateHeldUpByA');
  },
  get ContainerStateChange() {
    return t('alerts.containerState');
  },
  get AppStateChange() {
    return t('alerts.appState');
  },
  get AppImageUpdateAvailable() {
    return t('alerts.appImageUpdate');
  },
  get AppAutoUpdated() {
    return t('alerts.appAutoUpdated');
  },
  get AppDeployFailed() {
    return t('alerts.appDeployFailed');
  },
  get CheckFailing() {
    return t('alerts.checkFailing');
  },
  get CertificateExpiring() {
    return t('alerts.certificateEnding');
  },
  get BuildFailed() {
    return t('alerts.buildFailed');
  },
  get WorkflowFailed() {
    return t('workflow.alertFailed');
  },
  get ScheduleRun() {
    return t('alerts.scheduledRun');
  },
  get BlueprintChangesPending() {
    return t('alerts.syncPending');
  },
  get BuildMachineLeftRunning() {
    return t('alerts.buildMachineLeftRunning');
  },
  get SandboxStopped() {
    return t('alerts.sandboxStopped');
  },
  get VolumeBackupFailed() {
    return t('alerts.volumeBackupFailed');
  },
  get VolumeRestoreIncomplete() {
    return t('alerts.volumeRestoreIncomplete');
  },
  get SecretsPasswordFailures() {
    return t('alerts.secretsPasswordGivenWrong');
  },
  get AccountWaitingForApproval() {
    return t('alerts.accountWaitingForApproval');
  },
  get SecretInRepository() {
    return t('alerts.secretInRepository');
  },
  get SecretsChangedSinceDeploy() {
    return t('alerts.secretsChangedSinceDeploy');
  },
  get CoreDowngraded() {
    return t('alerts.coreWentBackAVersion');
  },
  get AuditForwardingFailing() {
    return t('audit.auditForwardingBehind');
  },
  get AccountLocked() {
    return t('security.alertAccountLocked');
  },
  get SuperAdminTransferred() {
    return t('security.alertSuperAdmin');
  },
  get CoreDatabaseRestored() {
    return t('security.alertDatabaseRestored');
  },
  get BreakGlass() {
    return t('approvals.breakGlassWindows');
  },
  get ApprovalRequested() {
    return t('alerts.approvalRequested');
  },
  get Custom() {
    return t('alerts.custom');
  },
};
export const ALERT_GROUPS: { label: string; types: string[] }[] = [
  {
    get label() {
      return t('alerts.serversAndSwarms');
    },
    types: ['ServerUnreachable', 'ServerCpu', 'ServerMem', 'ServerDisk', 'ServerVersionMismatch', 'SwarmUnhealthy', 'ImageVulnerabilities'],
  },
  {
    get label() {
      return t('alerts.appsDeploymentsAndSandboxes');
    },
    types: ['ContainerStateChange', 'AppStateChange', 'AppImageUpdateAvailable', 'AppAutoUpdated', 'SandboxStopped'],
  },
  {
    get label() {
      return t('alerts.deploysAndChecks');
    },
    types: ['AppDeployFailed', 'SecretsChangedSinceDeploy', 'ImageUpdateBlocked', 'CheckFailing', 'CertificateExpiring'],
  },
  {
    get label() {
      return t('alerts.runs');
    },
    types: [
      'BuildFailed',
      'WorkflowFailed',
      'ScheduleRun',
      'VolumeBackupFailed',
      'VolumeRestoreIncomplete',
      'BlueprintChangesPending',
      'BuildMachineLeftRunning',
      'Custom',
    ],
  },
  {
    get label() {
      return t('alerts.security');
    },
    types: [
      'SecretsPasswordFailures',
      'SecretInRepository',
      'AuditForwardingFailing',
      'AccountLocked',
      'SuperAdminTransferred',
      'CoreDatabaseRestored',
      'AccountWaitingForApproval',
      'ApprovalRequested',
      'BreakGlass',
    ],
  },
  { label: 'Vigil', types: ['CoreDowngraded'] },
];

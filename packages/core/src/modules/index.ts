/**
 * Registration is also used by offline tools. Only a running Core starts polling and scheduling.
 */
import { startMcpCleanup } from '../mcp/server.ts';
import { startApprovals } from '../approvals.ts';
import { startScanSchedule } from './scans.ts';
import { startDirectoryChecks } from '../ldap.ts';
import { registerResourceApi } from './resources-api.ts';
import { writeOnStart } from '../db.ts';
import { backfillOrigin, backfillSavedBy } from '../resources.ts';
import { registerServers } from './servers.ts';
import { registerApps } from './apps.ts';
import { registerActivity } from './activity.ts';
import { registerAccount } from './account.ts';
import { registerTags } from './tags.ts';
import { registerProviderAccounts } from './provider-accounts.ts';
import { registerOnboardingKeys } from './onboarding-keys.ts';
import { registerCoreBackup } from './core-backup.ts';
import { registerBackground, startResourcePolling } from './background.ts';
import { registerBuildMachines, startBuildMachineCleanup } from './build-machines.ts';
import { registerBuilds } from './builds.ts';
import { registerWorkflows, startWorkflowScheduler } from './workflows.ts';
import { registerSync, startBlueprintRefresh } from './sync.ts';
import { registerAlerts, startAlertMonitoring } from './alerts.ts';
import { registerBrowserPush } from './browser-push.ts';
import { registerDeploySafety } from './deploy-safety.ts';
import { registerScanGate } from './scan-gate.ts';
import { registerChecks, startChecks } from './checks.ts';
import { registerUsersAdmin } from './users-admin.ts';
import { registerSwarm, startSwarmMonitoring } from './swarm.ts';
import { registerTerminals } from './terminals.ts';
import { registerDockerExtra } from './docker-extra.ts';
import { registerGithub } from './github.ts';
import { registerGithubApp } from './github-app.ts';
import { registerCommitPoll, startCommitPolling } from './commit-poll.ts';
import { registerCiTrust } from './ci-trust.ts';
import { registerSecretSync, startSyncChecks } from './secret-sync.ts';
import { registerDiagnostics } from './diagnostics.ts';
import { registerSandboxes } from './sandboxes.ts';
import { registerWorkflowTemplates } from './workflow-templates.ts';
import { registerContainerCare } from './container-care.ts';
import { registerVolumes, startVolumeAlertCleanup, startVolumeWork } from './volumes.ts';
import { registerTemplateSources, startTemplateRefresh } from './template-sources.ts';
import { registerLists } from './lists.ts';
import { registerSecretsPassword } from './secrets-password.ts';
import { registerVaultRotate } from './vault-rotate.ts';
import { registerAudit } from './audit.ts';
import { registerSessions } from './sessions.ts';
import { registerBackupKeys } from './backup-keys.ts';
import { registerMcp } from './mcp.ts';
import { registerLdap } from './ldap.ts';
import { registerSignIn } from './sign-in.ts';
import { registerUpgrades } from './upgrades.ts';
import { registerLanguage } from './language.ts';
import { registerLeaks } from './leaks.ts';
import { registerPolicy } from './policy.ts';
import { registerLifecycle } from './lifecycle.ts';
import { registerScim } from '../scim.ts';
import { registerApprovals } from './approvals.ts';
import { setExecutionProver } from '../api.ts';
import { proveItIsYou } from '../auth-extra.ts';
import { registerImporter, startImportCleanup } from './importer.ts';

import { ensureDefaultSecretGrant, registerSecretsApi, startSecretRotation } from './secrets-api.ts';
import { registerSecretShares, startShareCleanup } from './secret-shares.ts';
import { registerSecretUseCheck } from '../secrets.ts';

export function registerAll() {
  // an execution that asks its person for proof (`proof` in EXECUTIONS) asks it this way
  setExecutionProver(proveItIsYou);
  writeOnStart('Who last saved what', backfillSavedBy);
  writeOnStart('Who made what', backfillOrigin);
  registerResourceApi();
  registerServers();
  registerApps();
  registerCoreBackup();
  registerActivity();
  registerAccount();
  registerTags();
  registerProviderAccounts();
  registerOnboardingKeys();
  registerUpgrades();
  registerBackground();
  registerSandboxes();
  registerBuilds();
  registerBuildMachines();
  registerWorkflows();
  registerWorkflowTemplates();
  registerSync();
  registerImporter();
  registerAlerts();
  registerBrowserPush();
  registerDeploySafety();
  registerScanGate();
  registerChecks();
  registerUsersAdmin();
  registerSwarm();
  registerTerminals();
  registerDockerExtra();
  registerContainerCare();
  registerVolumes();
  registerGithub();
  registerTemplateSources();
  registerGithubApp();
  registerCommitPoll();
  // CI trust: which CI jobs Vigil believes, and what each gets; secret syncs to GitHub Actions
  registerCiTrust();
  registerSecretSync();
  // the list pages' batched reads (runs per resource, live load)
  registerLists();
  // the secrets password and reveal grants
  registerSecretsPassword();
  registerVaultRotate();
  registerAudit();
  registerSessions();
  // Vigil's own secret manager: its calls, share links, the Use check every save passes, the default grant
  registerSecretsApi();
  registerSecretShares();
  registerSecretUseCheck();
  ensureDefaultSecretGrant();
  registerBackupKeys();
  // ListSecrets (Core's secrets, and a server's agent-local ones) is registered here
  registerDiagnostics();
  // the MCP server's switch and address (Settings › AI)
  registerMcp();
  registerLdap();
  registerSignIn();
  registerLanguage();
  // Make it a secret (the leak scan itself runs in every save: resources-api.ts)
  registerLeaks();
  // the security policy, an account's life (invitations, holdings, the super admin's handover), provisioning (SCIM)
  registerPolicy();
  registerLifecycle();
  registerScim();
  // approvals and break-glass: the gate every run and every change of an app passes, the secret manager's waiting changes
  registerApprovals();
}

export function startModuleJobs() {
  startMcpCleanup();
  startApprovals();
  startScanSchedule();
  startDirectoryChecks();
  startChecks();
  startAlertMonitoring();
  startResourcePolling();
  startTemplateRefresh();
  startSyncChecks();
  startBlueprintRefresh();
  startWorkflowScheduler();
  startSwarmMonitoring();
  startCommitPolling();
  startImportCleanup();
  startShareCleanup();
  startSecretRotation();
  startVolumeAlertCleanup();
  startBuildMachineCleanup();
  startVolumeWork();
}

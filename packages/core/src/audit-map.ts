/**
 * Which writes are security events. `recordWrite` (updates.ts) looks every operation up here: one in `AUDIT_MIRROR`
 * also writes the audit event it names. One in `AUDIT_DIRECT` is audited where it happens (its handler calls `audit()`
 * itself, because the event depends on what changed). Everything else is in `NOT_SECURITY`: a config or activity
 * write the Activity log already holds.
 *
 * A new `recordWrite` belongs in exactly one of the three (audit.test.ts reads the source and fails otherwise), so
 * nobody adds a security write without deciding how it is audited.
 */
import type { AuditAction } from '@vigil/shared';

export const AUDIT_MIRROR: Record<string, AuditAction> = {
  // leak scanning: a value found written out is sealed as a secret (modules/leaks.ts)
  MakeSecretFromFinding: 'secret.changed',
  // people
  CreateLocalUser: 'user.created',
  CreateServiceUser: 'user.created',
  CreateUserFromDirectory: 'user.created',
  DeleteUser: 'user.deleted',
  UpdateUserAdmin: 'user.admin_changed',
  UpdateUsername: 'user.renamed',
  RefuseDirectoryUser: 'user.disabled',
  // how an account signs in
  SetUserPassword: 'auth.password.reset',
  ResetPasswordFromShell: 'auth.password.reset',
  ResetUserTwoFactor: 'auth.two_step.reset',
  ResetTwoStepFromShell: 'auth.two_step.reset',
  EnableTotp: 'auth.two_step.enabled',
  DisableTotp: 'auth.two_step.disabled',
  AddPasskey: 'auth.passkey.added',
  RemovePasskey: 'auth.passkey.removed',
  LinkLogin: 'auth.login.linked',
  UnlinkLogin: 'auth.login.unlinked',
  // sign-in providers, and whether a password still signs in (modules/sign-in.ts, enable-password-sign-in.ts)
  CreateSignInProvider: 'auth.provider.created',
  UpdateSignInProvider: 'auth.provider.updated',
  DeleteSignInProvider: 'auth.provider.deleted',
  SetPasswordSignIn: 'auth.password_sign_in.changed',
  EnablePasswordSignInFromShell: 'auth.password_sign_in.changed',
  // an account a provider's first sign-in made is let in, or turned down
  ApproveUser: 'user.approved',
  DenyUser: 'user.denied',
  // API keys
  CreateApiKey: 'api_key.created',
  CreateApiKeyForServiceUser: 'api_key.created',
  DeleteApiKeyForServiceUser: 'api_key.deleted',
  // groups, permissions, roles
  CreateUserGroup: 'group.created',
  RenameUserGroup: 'group.renamed',
  DeleteUserGroup: 'group.deleted',
  AddUserToUserGroup: 'group.member_added',
  RemoveUserFromUserGroup: 'group.member_removed',
  SetUsersInUserGroup: 'group.members_set',
  SetGroupForEveryone: 'group.everyone_changed',
  UpdateUserGroupsFromDirectory: 'group.membership_synced',
  GrantOnResource: 'permission.changed',
  GrantOnType: 'permission.changed',
  CreateRole: 'role.created',
  UpdateRole: 'role.updated',
  DeleteRole: 'role.deleted',
  BindRole: 'role.bound',
  UnbindRole: 'role.unbound',
  // an admin lifts a lockout (modules/policy.ts)
  UnlockUser: 'auth.unlocked',
  // provisioning connections (scim.ts): their tokens
  CreateScimConnection: 'scim.token.created',
  DeleteScimConnection: 'scim.token.deleted',
  // which accounts a connection reaches
  UpdateScimConnection: 'policy.changed',
  // settings that decide who gets in and what is allowed
  UpdateLdapSettings: 'policy.changed',
  UpdateMcpSettings: 'policy.changed',
  UpdateScanPolicy: 'policy.changed',
  UpdateBackupEncryption: 'policy.changed',
  // the secret manager: who may do what with secrets, what its policy allows, and changes that are not a value's
  // (a value's own change, read, export, share and rotation are audited by their handlers: AUDIT_DIRECT)
  SetSecretGrant: 'permission.changed',
  DeleteSecretGrant: 'permission.changed',
  SetSecretsPolicy: 'policy.changed',
  CreateSecretEnvironment: 'policy.changed',
  UpdateSecretEnvironment: 'policy.changed',
  DeleteSecretEnvironment: 'secret.changed',
  DeleteSecret: 'secret.changed',
  MoveSecret: 'secret.changed',
  RevokeSecretShare: 'secret.changed',
  // approvals: what a protected app or secret environment needs before something happens to it
  SetApprovalPolicy: 'policy.changed',
  DeleteApprovalPolicy: 'policy.changed',
  // secrets
  RevealLdapBindPassword: 'secret.revealed',
  ShowBackupKey: 'secret.revealed',
  // backups and their keys
  RotateBackupKey: 'backup_key.rotated',
  AddBackupKey: 'backup_key.added',
  CancelRestoreCoreDatabase: 'backup.restore_cancelled',
  // what Vigil trusts
  // which CI jobs get in without a password, and the key their values are sealed to (modules/ci-trust.ts)
  CreateCiTrustRule: 'policy.changed',
  UpdateCiTrustRule: 'policy.changed',
  DeleteCiTrustRule: 'policy.changed',
  RotateCiReceiveKey: 'policy.changed',
  // secret syncs: where values are pushed to (the push itself is audited where it happens: secret_sync.pushed)
  CreateSecretSync: 'policy.changed',
  UpdateSecretSync: 'policy.changed',
  DeleteSecretSync: 'policy.changed',
  CreateGithubApp: 'github_app.created',
  RegisterGithubApp: 'github_app.registered',
  InstallGithubApp: 'github_app.installed',
  RemoveGithubApp: 'github_app.removed',
  CreateGitAccount: 'provider_account.created',
  UpdateGitAccount: 'provider_account.updated',
  CreateRegistryAccount: 'provider_account.created',
  UpdateRegistryAccount: 'provider_account.updated',
  CreateOnboardingKey: 'onboarding_key.created',
  RotateServerKeys: 'agent_key.changed',
  UpdateServerPublicKey: 'agent_key.changed',
  BindServerKey: 'agent_key.changed',
  MarkServerSetUpByAdmin: 'agent_key.changed',
};

/** Audited by their own handler (the event depends on what changed, or there is one event for several rows). */
export const AUDIT_DIRECT = new Set([
  // a push of values to GitHub Actions secrets (secret-sync.ts: secret_sync.pushed, with the names)
  'ApplySecretSync',
  // enabled, disabled, the create flags: one event each (users-admin.ts; turning an account off or on is lifecycle.ts's
  // user.disabled and user.enabled, whichever call asks)
  'UpdateUserCreateRights',
  'DeactivateUser',
  'ReactivateUser',
  // policy.changed with every field that changed; api_key.changed, api_key.enabled for each key (modules/policy.ts)
  'UpdateSecurityPolicy',
  'CapApiKeysToPolicy',
  'EnableApiKey',
  'UpdateApiKeyNetworks',
  // user.invited, user.invitation_revoked, user.transferred for each resource, user.super_admin_transferred
  // (lifecycle.ts, modules/lifecycle.ts)
  'CreateInvitation',
  'RevokeInvitation',
  'TransferUserHoldings',
  'TransferSuperAdmin',
  // the secret manager (modules/secrets-api.ts afterChange: secret.changed for a secret, variable.changed for plain
  // values only, secret.rolled_back, secret.rotated; each with the names it touched)
  'SetSecrets',
  'RollbackSecret',
  'RevertSecretChange',
  'RestoreEnvironment',
  'RotateSecretNow',
  'GenerateSecretValue',
  'ImportSecrets',
  // secret.revealed and secret.exported with the names read; secret.shared; vault.rotated for one environment's data key
  'RevealSecret',
  'ExportSecrets',
  'CreateSecretShare',
  'RotateEnvironmentKey',
  // secret.revealed and secret.changed when a secret is made plain or a plain value secret (nothing for a description)
  'UpdateSecretSettings',
  // session.revoked, once per call with the sessions it ended (users.ts)
  'RevokeMySession',
  'RevokeMyOtherSessions',
  'SignOutEverywhere',
  'RevokeUserSessions',
  // the audit log's own settings and sinks (modules/audit.ts)
  // approvals: approval.approved, approval.rejected, approval.withdrawn with the request's id (approvals.ts: a request
  // that is asked for, expires or goes stale has no write of its own); break_glass.started and .ended with the window's id
  'ApproveRequest',
  'RejectRequest',
  'WithdrawApprovalRequest',
  'StartBreakGlass',
  'EndBreakGlass',
  'UpdateAuditSettings',
  'CreateAuditSink',
  'UpdateAuditSink',
  'DeleteAuditSink',
  // policy.changed when Core is told to take, or to refuse again, release images nobody signed (modules/upgrades.ts);
  // whether pre-releases are offered is not a security event
  'UpdateUpgradeSettings',
]);

/** Config and activity writes: in Activity, not in the audit log. */
export const NOT_SECURITY = new Set([
  // how the GitHub App's pushes arrive (asked for instead of delivered): what they run, and as whom, is unchanged
  'SetGithubAppPolling',
  'TestLdapSettings',
  'SetDefaultLanguage',
  'AddPushSubscription',
  'RemovePushSubscription',
  'WriteAppFile',
  'AdoptApp',
  'CreateNetwork',
  'CreateVolume',
  'DownloadVolumeBackup',
  'DownloadVolumeBackupFile',
  'UploadVolumeFile',
  'UpdateVolumeBackupSettings',
  'DeleteVolumeBackup',
  'WriteVolumeFile',
  'CreateVolumeFolder',
  'MoveVolumeFile',
  'DeleteVolumeFile',
  'CreateTerminal',
  'DeleteTerminal',
  // a command run in a terminal or without one, by the API's call or by POST /terminal/run (terminals.ts ranCommand):
  // Activity says who ran one, where and how it ended
  'ExecuteTerminal',
  'ExecuteContainerExec',
  'ExecuteAppExec',
  'ExecuteSandboxExec',
  'DeleteAllTerminals',
  // a label for a moment of an environment: no value, no access
  'CreateSecretSnapshot',
  'DeleteSecretSnapshot',
  'WriteBuildFile',
  'UpdateResourceDetails',
  'CloseAlert',
  'AddTemplateSource',
  'RefreshTemplateSource',
  'RemoveTemplateSource',
  // build machines (Settings › Build machines): where builds run, kept by admins; Activity holds who changed what
  'CreateBuildMachine',
  'UpdateBuildMachine',
  'DeleteBuildMachine',
  // a CI job's token tried against the rules: it changes nothing (the token is used up); Activity holds who tried
  'TestCiToken',
  // tags (Settings › Tags): names and colours anyone makes, no access; Activity holds who changed what
  'CreateTag',
  'RenameTag',
  'UpdateTagColor',
  'DeleteTag',
]);

/** Executions that are security events: written when the run ends, with how it ended (api.ts). */
export const AUDIT_EXECUTIONS: Record<string, AuditAction> = {
  BackupCoreDatabase: 'backup.created',
  RestoreCoreDatabase: 'backup.restore_staged',
};

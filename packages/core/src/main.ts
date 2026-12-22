#!/usr/bin/env node
/** Vigil Core: the store, the agents, the monitor, the scheduler and the server. */
import { initCore } from './core.ts';
import { registerAll, startModuleJobs } from './modules/index.ts';
import { onCoreStarted, seedWorkflows } from './modules/workflows.ts';
import { reconcileAll, startLocalAgent, stopLocalAgent } from './agents.ts';
import { startTailscale, stopTailscale } from './tailscale.ts';
import { startMonitor } from './monitor.ts';
import { startServer } from './server.ts';
import { auditCheckpoint } from './audit.ts';
import { startAudit } from './audit-jobs.ts';
import { announceInterrupted, closeInterruptedUpdates } from './updates.ts';
import { bootstrap } from './bootstrap.ts';
import { checkVaultKey, dropOldVaultKeyCopy } from './vault.ts';
import { resumeWebhookQueue } from './webhooks.ts';
import { checkCoreDowngrade, finishCoreUpgrade, pendingCoreUpgrade, startUpgradeChecks } from './modules/upgrades.ts';
import { volumeWorkRuns } from './modules/volumes.ts';
import { alertRestored } from './modules/core-backup.ts';
import { endInstancesOnStop } from './modules/build-machines.ts';
import { replaceLostKeys, sayUnopened } from './lost-keys.ts';
import { securityPolicy } from './policy.ts';
import { log } from './log.ts';

// `main.ts reset-password <username>`: a command on Core's host against its data dir, then out (reset-password.ts)
if (process.argv[2] === 'reset-password') {
  const { resetPasswordCommand } = await import('./reset-password.ts');
  process.exit(await resetPasswordCommand(process.argv.slice(3)));
}

// `main.ts reset-two-step <username>`: the way back for someone locked out of their second step (reset-two-step.ts)
if (process.argv[2] === 'reset-two-step') {
  const { resetTwoStepCommand } = await import('./reset-two-step.ts');
  process.exit(await resetTwoStepCommand(process.argv.slice(3)));
}

// `main.ts enable-password-sign-in`: the way back when a sign-in provider locks everyone out (enable-password-sign-in.ts)
if (process.argv[2] === 'enable-password-sign-in') {
  const { enablePasswordSignInCommand } = await import('./enable-password-sign-in.ts');
  process.exit(await enablePasswordSignInCommand(process.argv.slice(3)));
}

let c: ReturnType<typeof initCore>;
try {
  c = initCore();
  // the environment's security policy (VIGIL_SIGN_UPS, VIGIL_SECURITY_POLICY) is read with the other settings
  securityPolicy();
} catch (e) {
  // a setting that cannot be read (a *_FILE that is not there, both forms set, a number that is not one)
  log.error(`Core did not start: ${(e as Error).message}`);
  process.exit(1);
}
log.info(`Data in ${c.config.data_dir}`);
// a vault key that cannot be read stops Core here, before anything sealed is needed (it is never replaced)
let replaced = 0;
try {
  checkVaultKey();
  replaced = replaceLostKeys();
} catch (e) {
  log.error(`Core did not start: ${(e as Error).message}`);
  process.exit(1);
}
// an upgrade of Core is finished by the Core it started (modules/upgrades.ts), never closed as interrupted
const upgrading = pendingCoreUpgrade();
// and what an agent goes on with is heard from the agent (modules/volumes.ts)
closeInterruptedUpdates([...upgrading, ...volumeWorkRuns()]);
registerAll();
await seedWorkflows();
startModuleJobs();
await bootstrap();
await startLocalAgent().catch((e) => log.error('The local agent did not start', e));
reconcileAll();
startMonitor();
// the audit log: a restore says so in the chain, the head is signed every hour, old events go by retention, sinks are fed
startAudit();
// what no vault key here opens is named (a backup restored without its key)
sayUnopened(replaced);
// and everyone who is told of alerts hears of a restore, through the channels the database now holds
alertRestored();
startServer().once('listening', () => {
  startTailscale(c.config);
  void onCoreStarted().catch((e) => log.error('Could not start workflows for Core startup', e));
});
process.once('exit', stopTailscale);
// a start that got this far had what it needed: the copy of the key before a rotation can go
dropOldVaultKeyCopy();
// webhook work queued before a restart runs once its resource is free
resumeWebhookQueue();
// Vigil's own release channel (once a day), and the run of an upgrade of Core that started this Core
startUpgradeChecks();
// the runs a stop cut off end as any failed run does: their alerts, their workflows, their commits' status
announceInterrupted();
// an older Core started again after an upgrade from the app (docker compose up with the old image line): one alert
checkCoreDowngrade();
if (upgrading.length) void finishCoreUpgrade().catch((e) => log.error('The Core upgrade run was not finished', e));

const stop = () => {
  log.info('Stopping');
  // the audit chain's head is signed before Core goes
  auditCheckpoint();
  // an EC2 instance a build holds is not left to cost money while Core is down
  void endInstancesOnStop()
    .catch((e) => log.error('Build machines were not terminated', e))
    .finally(() => {
      stopLocalAgent();
      process.exit(0);
    });
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

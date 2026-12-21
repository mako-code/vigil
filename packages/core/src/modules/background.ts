/** App updates and daily image pruning on opted-in servers. */
import { execute, startExecution } from '../api.ts';
import { dockerOff, isConnected } from '../agents.ts';
import { allResources } from '../resources.ts';
import { core } from '../core.ts';
import { SYSTEM_USER } from '../users.ts';
import { pollAppsForUpdates } from './apps.ts';
import { log } from '../log.ts';

export function registerBackground() {
  execute('RunAutoUpdates', async (_p, ctx) => {
    ctx.update.stage('Check for updates');
    await pollAppsForUpdates();
    ctx.update.out('Checked the apps that poll for updates.');
    ctx.update.end(true);
  });
}

export function startResourcePolling() {
  // auto prune: once a day, dangling images on servers that ask for it
  const prune = async () => {
    for (const s of allResources('Server')) {
      if (!s.config.enabled || !s.config.prune_images_daily || !isConnected(s.id) || dockerOff(s.id)) continue;
      try {
        startExecution('PruneImages', { server: s.id }, { user: SYSTEM_USER });
      } catch (e) {
        // refused before it started (a prune already running, the server busy): no run says so, the log does
        log.warn(`The daily image prune did not start on ${s.name}`, e);
      }
    }
  };
  const msToNext = () => {
    const d = new Date();
    d.setHours(4, 30, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime() - Date.now();
  };
  const daily = () => setTimeout(() => void prune().finally(daily), msToNext()).unref();
  daily();
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await pollAppsForUpdates();
    } catch (e) {
      log.error('poll failed', e);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 20_000).unref();
  setInterval(run, Math.max(60, core.config.resource_poll_interval_s) * 1000).unref();
}

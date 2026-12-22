/**
 * Starting points for a new workflow: its steps, its inputs and the triggers that suit it (a schedule, the push
 * webhook). The New workflow flow lists them; every call they make is a real API name (checked by test), so each runs
 * as written. A script step makes a workflow an admin's to save (`admin`).
 */
import type { WorkflowConfig } from '@vigil/shared';
import { read } from '../api.ts';

interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  /** its icon by name: the web app draws it (pages/WorkflowNew.tsx `ICON`) */
  icon: string;
  /** what it is made of, for the list: calls, a script, or both */
  shape: 'calls' | 'script';
  /** it calls what only admins may (or has a script step) */
  admin?: boolean;
  config: Partial<WorkflowConfig>;
  /** its name and description in German (the UI shows them in the person's language; `name` and `description` are the English) */
  de: { name: string; description: string };
}

const script = (name: string, source: string, timeout_s = 3600) => ({
  kind: 'script' as const,
  name,
  source,
  timeout_s,
  enabled: true,
  continue_on_error: false,
});
const call = (
  name: string,
  c: string,
  params: Record<string, unknown> = {},
  more: { targets?: string; continue_on_error?: boolean } = {},
) => ({
  kind: 'call' as const,
  name,
  call: c,
  params,
  targets: more.targets ?? '',
  enabled: true,
  continue_on_error: more.continue_on_error ?? false,
});
const daily = (schedule: string) => [{ format: 'English' as const, schedule, timezone: '', enabled: true }];

const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'blank',
    name: 'Blank',
    description: 'No steps yet: add calls, scripts, checkouts and groups on its page.',
    de: { name: 'Leer', description: 'Noch keine Schritte: Füge Calls, Scripts, Checkouts und Gruppen auf seiner Seite hinzu.' },
    icon: 'pencil',
    shape: 'calls',
    config: { steps: [] },
  },
  {
    id: 'deploy-in-order',
    name: 'Deploy in order',
    description: 'Deploys the apps that changed: the databases (names with db) first, then everything else.',
    de: {
      name: 'Der Reihe nach deployen',
      description: 'Deployt die geänderten Apps: zuerst die Datenbanken (Namen mit db), dann alles andere.',
    },
    icon: 'v-rocket',
    shape: 'calls',
    config: {
      inputs: [{ name: 'databases', default: '*db*', description: 'The apps that go first' }],
      steps: [
        call('Databases', 'DeployApp', { only_if_changed: true }, { targets: '${{ inputs.databases }}' }),
        call('Everything else', 'DeployApp', { only_if_changed: true }, { targets: '*' }),
      ],
    },
  },
  {
    id: 'checkout',
    name: 'Clone and run commands',
    description:
      'Clones a git repository on a server, or pulls it when it is there already, then runs commands in it: a deploy script, a migration, make.',
    de: {
      name: 'Klonen und Befehle ausführen',
      description:
        'Klont ein Git-Repository auf einen Server oder pullt es, wenn es schon da ist, und führt dann Befehle darin aus: ein Deploy-Skript, eine Migration, make.',
    },
    icon: 'branch',
    shape: 'calls',
    config: {
      inputs: [
        { name: 'server', default: 'local', description: 'The server it clones on' },
        { name: 'repo', default: 'owner/name', description: 'The repository, as owner/name' },
        { name: 'branch', default: 'main', description: 'The branch it checks out' },
      ],
      steps: [
        {
          kind: 'checkout',
          name: 'Checkout',
          server: '${{ inputs.server }}',
          git_provider: 'github.com',
          git_https: true,
          git_account: '',
          repo: '${{ inputs.repo }}',
          branch: '${{ inputs.branch }}',
          commit: '',
          path: '',
          commands: '# one command a line, run in the checkout after each clone or pull\nls',
          enabled: true,
          continue_on_error: false,
        },
      ],
    },
  },
  {
    id: 'build-deploy',
    name: 'Build, then deploy',
    description: 'Runs every build, then deploys every app once all of them went well (an app of a build runs its new version).',
    de: {
      name: 'Bauen, dann deployen',
      description:
        'Führt jeden Build aus und deployt dann jede App, sobald alle gut gelaufen sind (eine App eines Builds läuft mit seiner neuen Version).',
    },
    icon: 'v-build',
    shape: 'calls',
    config: { steps: [call('Build', 'RunBuild', {}, { targets: '*' }), call('Deploy', 'DeployApp', {}, { targets: '*' })] },
  },
  {
    id: 'prune',
    name: 'Clean up every server',
    description:
      'Removes unused images and build cache on every server, all at once, every night. A server that is down does not stop the others.',
    de: {
      name: 'Jeden Server aufräumen',
      description:
        'Entfernt jede Nacht ungenutzte Images und den Build-Cache auf jedem Server, alle zugleich. Ein Server, der nicht läuft, hält die anderen nicht auf.',
    },
    icon: 'trash',
    shape: 'calls',
    config: {
      inputs: [{ name: 'servers', default: '*', description: 'The servers to clean (a name pattern)' }],
      steps: [
        {
          kind: 'parallel',
          name: 'Clean up',
          enabled: true,
          continue_on_error: false,
          steps: [
            call('Unused images', 'PruneImages', {}, { targets: '${{ inputs.servers }}', continue_on_error: true }),
            call('Build cache', 'PruneBuildCache', {}, { targets: '${{ inputs.servers }}', continue_on_error: true }),
          ],
        },
      ],
      schedules: daily('every day at 03:00'),
    },
  },
  {
    id: 'deploy-changed',
    name: 'Deploy every app that changed',
    description: 'Every 30 minutes, redeploys each app whose files or images changed since its last deploy. The rest are left alone.',
    de: {
      name: 'Jede geänderte App deployen',
      description:
        'Deployt alle 30 Minuten jede App neu, deren Dateien oder Images sich seit dem letzten Deploy geändert haben. Die übrigen bleiben, wie sie sind.',
    },
    icon: 'v-rocket',
    shape: 'calls',
    config: {
      inputs: [{ name: 'apps', default: '*', description: 'The apps it looks at (a name pattern)' }],
      steps: [call('Deploy if changed', 'DeployApp', { only_if_changed: true }, { targets: '${{ inputs.apps }}' })],
      schedules: daily('every 30 minutes'),
    },
  },
  {
    id: 'nightly-backup',
    name: 'Nightly backup',
    description: "Copies Vigil's database every night; the last 14 copies are kept, and uploaded to S3 when that is set up.",
    de: {
      name: 'Nächtliches Backup',
      description:
        'Kopiert jede Nacht die Datenbank von Vigil; die letzten 14 Kopien werden behalten und nach S3 hochgeladen, wenn das eingerichtet ist.',
    },
    icon: 'v-schedule',
    shape: 'calls',
    admin: true,
    config: { steps: [call('Back up', 'BackupCoreDatabase')], schedules: daily('every day at 03:00') },
  },
  {
    id: 'fleet-report',
    name: 'Fleet report',
    description: 'A script that prints every server with its load and running containers, and every app with its state. Changes nothing.',
    de: {
      name: 'Fleet-Bericht',
      description:
        'Ein Script, das jeden Server mit seiner Last und seinen laufenden Containern ausgibt und jede App mit ihrem Zustand. Ändert nichts.',
    },
    icon: 'v-server',
    shape: 'script',
    admin: true,
    config: {
      steps: [
        script(
          'Report',
          `// A plain report of the fleet: nothing is changed.
const servers = await vigil.read('ListServers', {});
const apps = await vigil.read('ListApps', {});
log(\`\${servers.length} servers, \${apps.length} apps\`);
for (const s of servers) {
  const i = s.info ?? {};
  const load = s.state === 'Ok' ? \`CPU \${Math.round(i.cpu_perc ?? 0)}%, memory \${Math.round(i.mem_perc ?? 0)}%, \${i.containers_running ?? 0} running\` : 'not connected';
  log(\`server \${s.name}: \${load}\`);
}
for (const s of apps) log(\`app \${s.name}: \${s.state}\`);
const down = apps.filter((s) => !['Running', 'Deploying'].includes(s.state));
if (down.length) log.warn(\`\${down.length} apps are not running: \${down.map((s) => s.name).join(', ')}\`);
`,
          300,
        ),
      ],
    },
  },
  {
    id: 'webhook',
    name: 'Webhook handler',
    description:
      "Runs on a git push: asks Vigil which apps on the pushed repository take that push (each app's own When to deploy decides), and deploys them.",
    de: {
      name: 'Webhook-Handler',
      description:
        'Läuft bei einem Git-Push: Fragt Vigil, welche Apps im gepushten Repository diesen Push annehmen (das entscheidet „Wann deployen“ jeder App), und deployt sie.',
    },
    icon: 'v-webhook',
    shape: 'script',
    admin: true,
    config: {
      webhook_enabled: true,
      steps: [
        script(
          'Deploy what the push names',
          `// A push webhook starts this: trigger says so (kind 'webhook', with branch, provider, event and body).
if (trigger.kind !== 'webhook') {
  log('Not started by a push: nothing to deploy. Point a git host at its webhook.');
} else {
  // each app's own triggers decide (pushes to which branches, tags only, manual only), as its own webhook would
  const found = await vigil.read('ListGitEventTargets', { provider: trigger.provider, event: trigger.event, payload: trigger.body ?? {} });
  const run = found.targets.filter((t) => t.run);
  log(\`Push to \${found.repo}@\${trigger.branch}: \${run.length} of \${found.targets.length} apps deploy on it\`);
  for (const t of found.targets.filter((x) => !x.run)) log(\`\${t.name}: \${t.reason}\`);
  for (const t of run) {
    const u = t.ref
      ? await vigil.executeAndWait('DeployApp', { app: t.id, ref: t.ref })
      : await vigil.executeAndWait('DeployApp', { app: t.id, only_if_changed: true });
    log(\`\${t.name}: \${u.success ? 'deployed' : 'failed'}\`);
  }
}
`,
        ),
      ],
    },
  },
  {
    id: 'stopped-alert',
    name: 'Alert on stopped apps',
    description: 'A script that sends a Custom alert naming every app that should run but is down, stopped or unhealthy.',
    de: {
      name: 'Alert bei gestoppten Apps',
      description:
        'Ein Script, das einen Custom-Alert sendet, der jede App nennt, die laufen sollte, aber nicht läuft, gestoppt oder nicht gesund ist.',
    },
    icon: 'v-alert',
    shape: 'script',
    admin: true,
    config: {
      schedules: daily('every 10 minutes'),
      steps: [
        script(
          'Look for stopped apps',
          `// One Warning, through the notification channels that take Custom alerts, when apps are not running.
const apps = await vigil.read('ListApps', {});
const down = apps.filter((s) => ['Down', 'Stopped', 'Unhealthy', 'Dead', 'Restarting'].includes(s.state));
if (!down.length) {
  log(\`All \${apps.length} apps are running\`);
} else {
  log(\`\${down.length} apps are not running\`);
  await vigil.executeAndWait('SendAlert', {
    level: 'Warning',
    message: \`\${down.length} apps are not running\`,
    details: down.map((s) => \`\${s.name}: \${s.state}\`).join('\\n'),
  });
}
`,
          300,
        ),
      ],
    },
  },
  {
    id: 'on-failed-deploy',
    name: 'When a deploy fails',
    description: 'Starts when an app fails to deploy, and rolls it back to the deploy before.',
    de: {
      name: 'Wenn ein Deploy fehlschlägt',
      description: 'Startet, wenn eine App nicht deployt werden kann, und rollt sie auf den Deploy davor zurück.',
    },
    icon: 'v-alert',
    shape: 'script',
    admin: true,
    config: {
      events: [{ on: 'deploy_failed', type: '', names: '', alert_types: [], enabled: true }],
      steps: [
        script(
          'Roll back',
          `// An event starts this: trigger.target is what failed to deploy (its type, id and name).
if (trigger.kind !== 'event' || trigger.on !== 'deploy_failed') {
  log('Not started by a failed deploy: nothing to roll back.');
} else if (trigger.target.type === 'App') {
  // the history holds the deploys that went well, newest first
  const app = trigger.target.id;
  const [last] = await vigil.read('ListAppDeployHistory', { app, limit: 1 });
  const failed = await vigil.read('GetRun', { id: trigger.run });
  if (!last) {
    log(\`\${trigger.target.name}: no earlier deploy went well, so there is nothing to roll back to\`);
  } else if (last.ts >= failed.start_ts) {
    log(\`\${trigger.target.name}: rolled back or deployed again already\`);
  } else {
    const u = await vigil.executeAndWait('RollbackApp', { app, history_id: last.id });
    log(\`\${trigger.target.name}: \${u.success ? 'rolled back' : 'the rollback failed too'}\`);
  }
}
`,
          900,
        ),
      ],
    },
  },
];

export function registerWorkflowTemplates() {
  read('ListWorkflowTemplates', () => WORKFLOW_TEMPLATES, {
    summary: 'Starting points for a new workflow: its steps, inputs and the triggers that suit it',
  });
}

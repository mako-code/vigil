/**
 * What Core writes itself into the resources it makes on its first boot (packages/core/src: agents.ts the local
 * server, workflows.ts and servers.ts the system workflows): their descriptions and stage names, said in the
 * person's language while they are as Core wrote them. A person's own words, or Core's once edited, show as written.
 * Names stay as they are (a sync or a workflow names them).
 */
import { t, type Key } from '../i18n';

const SEEDED: Record<string, Key> = {
  'This host: Core manages its own Docker through its own agent.': 'seeded.localServer',
  'This host: Core manages its own Docker through an embedded agent.': 'seeded.localServer',
  'Pulls and auto updates the apps that check for updates or update automatically.': 'seeded.globalAutoUpdate',
  'Pull and redeploy': 'seeded.pullAndRedeploy',
  'Rotates the keys of every connected server that has key rotation on.': 'seeded.rotateServerKeys',
  'Rotate keys': 'seeded.rotateKeys',
};

/** Core's own words in the person's language; anything else as written */
export const seeded = <T extends string | undefined>(text: T): T => (text && Object.hasOwn(SEEDED, text) ? t(SEEDED[text]!) : text) as T;

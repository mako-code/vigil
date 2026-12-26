/**
 * The sandboxed dind every Docker test uses (tcp://127.0.0.1:23750), and its swarm.
 *
 * Tests that need swarm mode call `ensureSwarmManager()` themselves: on a fresh dind it runs `docker swarm init`, so
 * no test depends on another file running first. Only the separate empty-daemon fixture leaves a swarm. This helper
 * never touches the host's own Docker.
 *
 *   import { ensureSwarmManager } from './dind.ts';                 // core tests
 *   import { ensureSwarmManager } from '../../core/test/dind.ts';   // agent tests
 *   if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const DIND = process.env.VIGIL_TEST_DOCKER_HOST ?? 'tcp://127.0.0.1:23750';
if (!DIND.trim()) throw new Error('VIGIL_TEST_DOCKER_HOST must name a disposable Docker daemon.');

/**
 * The Verify window a test gives what it deploys on the swarm. The dind's one swarm is shared by every file of a run
 * (and by other runs): while other files remove their overlay networks, the manager can hand a just-freed subnet to a
 * new app's network before the node has let it go, and the node rejects the task ("Pool overlaps with other one on
 * this address space") for 15 s or more. The default 20 s cannot hold that; Verify still asks the same (every task
 * running, 5 s without a stop) and ends as soon as it has it.
 */
export const SWARM_VERIFY_S = 90;

/**
 * A tag for the Docker names a test makes on the shared dind, where two runs (two checkouts, two builders) could
 * otherwise make, verify and remove the same container, app, service or network: the `node --test` runner's pid,
 * which every file of one run shares (VIGIL_TEST_RUN sets it). Short and lowercase, so it fits compose project and
 * swarm service names.
 */
export const RUN = (process.env.VIGIL_TEST_RUN ?? process.ppid.toString(36)).toLowerCase();

/**
 * A host port a test publishes on the shared dind, moved by the run's tag: the same even offset (0–798) for every file of
 * one run (so two files' ports stay apart as their bases are, and base + 1 is the run's too), another for another run
 * (two runs from two checkouts no longer ask the dind for the same port at the same moment).
 */
export const runPort = (base: number): number => {
  let h = 0;
  for (const c of RUN) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return base + (h % 400) * 2;
};

/** `docker …` against the dind; throws on a non-zero exit. */
export const dind = (...args: string[]): string =>
  execFileSync('docker', ['-H', DIND, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });

/**
 * A distinct image even when the same tag and command are reused. Building just the metadata
 * avoids racing Docker's image prune over the temporary layer of a container commit.
 */
export const buildTestImage = (ref: string, ...instructions: string[]): string =>
  execFileSync('docker', ['-H', DIND, 'build', '--quiet', '--pull=false', '--provenance=false', '-t', ref, '-'], {
    input: ['FROM busybox:1.37', `LABEL vigil.fixture=${randomUUID()}`, ...instructions, ''].join('\n'),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  }).trim();

const state = (): { node: string; manager: boolean } | undefined => {
  try {
    const [node, control] = dind('info', '--format', '{{.Swarm.LocalNodeState}} {{.Swarm.ControlAvailable}}').trim().split(' ');
    return { node, manager: control === 'true' };
  } catch {
    return undefined; // the dind is not there
  }
};

/** Whether the dind is a swarm manager now. */
const isSwarmManager = (): boolean => !!state()?.manager;

/**
 * Makes the dind a single-node swarm manager when it is in no swarm yet, and says whether it is one now. A dind that
 * is a worker of someone else's swarm, or is not running, stays as it is (false).
 */
export function ensureSwarmManager(): boolean {
  const s = state();
  if (!s) return false;
  if (s.manager) return true;
  if (s.node === 'inactive') {
    try {
      dind('swarm', 'init');
    } catch {
      // more than one address to advertise: the dind's own interface; or another process got there first
      try {
        if (state()?.node === 'inactive') dind('swarm', 'init', '--advertise-addr', 'eth0');
      } catch {
        /* state() below says how it ended */
      }
    }
  } else if (s.node !== 'pending') return false;
  for (let i = 0; i < 20; i++) {
    if (isSwarmManager()) return true;
    execFileSync('sleep', ['0.5']);
  }
  return false;
}

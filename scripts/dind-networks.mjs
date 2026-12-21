#!/usr/bin/env node
// Before the unit suite: how many networks the sandboxed Docker (tcp://127.0.0.1:23750) holds besides its own, by
// prefix. The dind hands each new network a subnet from a few address pools; networks left behind (by a run that was
// killed, or by other jobs on the same dind) use them up, and then every test that makes a network fails 20 tests deep
// with "all predefined address pools have been fully subnetted". This fails first, saying whose networks they are.
// It never removes a network: they may be another run's.
//
//   node scripts/dind-networks.mjs                 fails above 25 networks (VIGIL_DIND_NETWORKS_MAX sets another)
//   node scripts/dind-networks.mjs --list          every network's name too
import { execFileSync } from 'node:child_process';

const DIND = process.env.VIGIL_CI_DIND ?? 'tcp://127.0.0.1:23750';
const MAX = Number(process.env.VIGIL_DIND_NETWORKS_MAX ?? 25);
/** the engine's and the swarm's own */
const BUILTIN = new Set(['bridge', 'host', 'none', 'ingress', 'docker_gwbridge']);

/** A network's prefix: its name up to the first dash or underscore (a test's or a job's tag, e.g. `sop-`, `swp_`). */
const prefixOf = (name) => name.match(/^[^-_]+[-_]?/)[0];

/** The networks that are not the engine's own, grouped by prefix, most first. */
const byPrefix = (names) => {
  const m = new Map();
  for (const n of names) if (!BUILTIN.has(n)) m.set(prefixOf(n), [...(m.get(prefixOf(n)) ?? []), n]);
  return [...m].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
};

if (import.meta.main) {
  let out;
  try {
    out = execFileSync('docker', ['-H', DIND, 'network', 'ls', '--format', '{{.Name}}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
  } catch (e) {
    console.error(
      `dind-networks: no Docker answers at ${DIND} (${String(e.stderr ?? e.message)
        .trim()
        .split('\n')
        .pop()})`,
    );
    process.exit(1);
  }
  const groups = byPrefix(
    out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const total = groups.reduce((n, [, l]) => n + l.length, 0);
  const summary = groups.map(([p, l]) => `${p}… ${l.length}`).join(', ') || 'none';
  console.log(
    `dind-networks: ${total} network${total === 1 ? '' : 's'} besides the engine's own on ${DIND} (at most ${MAX} before the suite): ${summary}`,
  );
  if (process.argv.includes('--list')) for (const [, l] of groups) for (const n of l) console.log(`  ${n}`);
  if (total > MAX) {
    console.error(
      `dind-networks: ${total} networks are more than ${MAX}: the dind's address pools are nearly used up, and tests that make a network would fail ` +
        `("all predefined address pools have been fully subnetted"). Most are ${groups[0][0]}… (${groups[0][1].length}). ` +
        `Whoever made them removes them (docker -H ${DIND} network ls --filter name=<prefix>; a run's own prefix only); this never removes another run's.`,
    );
    process.exit(1);
  }
}

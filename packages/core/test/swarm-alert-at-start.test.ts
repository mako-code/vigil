/**
 * Core starting is no fault of a swarm: while the agents of its managers have not connected again, nobody has reported
 * anything about it, so no "Swarm is unhealthy" goes out. One whose managers stay away is still told of. A real Core
 * with a server whose agent never comes (no Docker is touched).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RUN, startCore } from './helpers.ts';

const P = `sas-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test(
  'a swarm none of whose managers has connected since Core started alerts after the grace, not before',
  { timeout: 120_000 },
  async () => {
    const t0 = Date.now();
    const v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_MONITORING_INTERVAL_S: '1' } });
    try {
      const server = await v.write('CreateServer', { name: `${P}web-1`, config: { address: '', enabled: true } });
      const sw = await v.write('CreateSwarm', { name: `${P}prod`, config: { server_ids: [server.id], alert_unhealthy: true } });
      const alerts = () => v.read<any[]>('ListAlerts', { query: { type: 'SwarmUnhealthy', target: { type: 'Swarm', id: sw.id } } });
      while (Date.now() - t0 < 35_000) {
        assert.deepEqual(await alerts(), [], `alerted ${Date.now() - t0} ms after Core started`);
        await sleep(1000);
      }
      let raised: any[] = [];
      while (!raised.length && Date.now() - t0 < 75_000) {
        await sleep(1000);
        raised = await alerts();
      }
      assert.equal(raised.length, 1);
      assert.match(String(raised[0].data.err), /web-1 is not connected/);
    } finally {
      await v.stop();
    }
  },
);

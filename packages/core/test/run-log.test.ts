import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyLogEvent, type RunLogEvent, type Log } from '@vigil/shared';
import { bus } from '../src/bus.ts';
import { initCore } from '../src/core.ts';
import { UpdateLog } from '../src/updates.ts';
import { SYSTEM_USER } from '../src/users.ts';

test('live events can resume each stream at its position in a run snapshot', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = initCore({ data_dir: dir, local_agent: false });
  t.after(() => c.db.sql.close());
  const events: RunLogEvent[] = [];
  const off = bus.on((e) => {
    if (e.type === 'update_log') events.push(e);
  });
  t.after(() => {
    off();
  });
  const run = new UpdateLog('Sleep', { type: 'System', id: '' }, SYSTEM_USER);
  run.stage('Wait');
  run.out('now 🚀');
  const snapshot = structuredClone(run.update.logs);
  run.err('one');
  run.onStream({ kind: 'out', text: 'second\ntrailing' });
  run.end(true);
  run.stage('Wait');
  run.out('more');
  run.end(true);
  const actual = run.finish();
  assert.deepEqual(
    events.filter((e) => e.stream === 'out' || e.stream === 'err').map((e) => [e.log_index, e.stream, e.offset, e.text]),
    [
      [0, 'out', 0, 'now 🚀\n'],
      [0, 'err', 0, 'one\n'],
      [0, 'out', 'now 🚀\n'.length, 'second\n'],
      [0, 'out', 'now 🚀\nsecond\n'.length, 'trailing'],
      [1, 'out', 0, 'more\n'],
    ],
  );
  const saved = (logs: Log[]) => logs.map(({ stage, stdout, stderr, success }) => ({ stage, stdout, stderr, success }));
  const replay = events.reduce(applyLogEvent, snapshot);
  assert.deepEqual(saved(replay), saved(actual.logs));
  assert.equal(events.reduce(applyLogEvent, replay), replay, 'a duplicate frame must not cause another render');
  assert.equal(snapshot[0].stdout, 'now 🚀\n');
  assert.deepEqual(saved(events.reduce(applyLogEvent, [] as Log[])), saved(actual.logs));
});

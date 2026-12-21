/**
 * The values a CI job hands one run are that run's target's alone, and gone when the run ends, whatever still holds
 * the run's context.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endRunValues, runValues, withRunValues, type RunValues } from '../src/run-values.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a run's values fill its own app and no other, and nothing once the run ended, also from a timer the run started", async () => {
  const values: RunValues = new Map([['DB_URL', { value: 'postgres://ci-job', is_secret: true }]]);
  const api = { type: 'App', id: 'app-api' };
  const seen: (string | undefined)[] = [];
  let late: () => string | undefined = () => 'never ran';
  await withRunValues(values, api, async () => {
    // the run's own app
    seen.push(runValues(api)?.get('DB_URL')?.value);
    // another app, filled from inside this run's context (a run under it, a check, a callback)
    seen.push(runValues({ id: 'app-billing' })?.get('DB_URL')?.value);
    // something the run leaves behind: it keeps the run's context for as long as it lives
    const left = new Promise<string | undefined>((resolve) => setTimeout(() => resolve(runValues(api)?.get('DB_URL')?.value), 30));
    late = () => undefined;
    void left.then((x) => (late = () => x));
  });
  endRunValues(values);
  await sleep(60);
  assert.deepEqual(seen, ['postgres://ci-job', undefined], "a job's value filled another app's reference of the same name");
  assert.equal(late(), undefined, "a timer the run started still read the job's value after the run ended");
});

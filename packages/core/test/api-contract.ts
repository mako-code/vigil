/** Test clients check the parsed JSON in memory. Report schema locations, never data, object keys or request details. */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { responseContracts } from '../../../scripts/api-evidence.mts';

export function responseCheck(dir: string) {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const base = 'urn:vigil:responses';
  const contract: ReturnType<typeof responseContracts> = JSON.parse(readFileSync(join(dir, 'responses.json'), 'utf8'));
  ajv.addSchema(contract, base);
  const seen = new Set<string>();
  return (name: string, value: unknown, status = 200) => {
    if (!Object.hasOwn(contract.results, name)) return;
    const statuses = contract.statuses[name];
    const response = statuses[status] ?? (status >= 400 ? statuses.default : undefined);
    const key = status === 200 ? 'results/' + name : response && 'others/' + response;
    const validate = key && ajv.getSchema(base + '#/' + key);
    let reason = 'undocumented response';
    if (validate) {
      const ok = validate(value);
      const error = validate.errors?.[0];
      reason = ok ? 'ok' : [error?.schemaPath, error?.params.missingProperty].filter(Boolean).join('/');
    }
    const record = [name, status, reason].join('\t');
    if (seen.has(record)) return;
    seen.add(record);
    appendFileSync(join(dir, process.pid + '.checks'), record + '\n');
  };
}

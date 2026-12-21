/** Test-only. Keep completed response statuses, never the request, headers or response body. */
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync, existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, relative, sep } from 'node:path';

const dir = process.env.VIGIL_TEST_API_TRACES;
const parentTest = process.env.VIGIL_TEST_API_SOURCE;
const source =
  parentTest ??
  relative(join(import.meta.dirname, '../../..'), process.argv[1] ?? '')
    .split(sep)
    .join('/');
export const observedTest = dir && /^packages\/[\w.-]+\/test\/[\w.-]+\.test\.ts$/.test(source) ? source : undefined;
const checkResult =
  dir && observedTest && !parentTest && existsSync(join(dir, 'responses.json'))
    ? (await import('./api-contract.ts')).responseCheck(dir)
    : undefined;
const seen = new Set<string>();
const operation = (path: string) => /^\/api\/v1\/([A-Z]\w*)(?:\?|$)/.exec(path)?.[1];

/** Use the same decoded value for the test and its optional schema check. */
export function parseTestResponse(response: Response, text: string) {
  const data = text ? JSON.parse(text) : null;
  if (checkResult) {
    const name = operation(new URL(response.url).pathname);
    if (name) checkResult(name, data, response.status);
  }
  return data;
}

/** Also called by the upgrade test's HTTP client, since that Core runs in the release container. */
export function recordApiStatus(name: string, status: number) {
  if (!dir || !observedTest || !/^[A-Z]\w*$/.test(name)) return;
  const key = name + '\t' + status;
  if (seen.has(key)) return;
  seen.add(key);
  appendFileSync(join(dir, String(process.pid) + '.tsv'), key + '\t' + observedTest + '\n');
}

if (parentTest && observedTest) {
  subscribe('http.server.response.finish', (event) => {
    const { request, response } = event as { request: IncomingMessage; response: ServerResponse };
    if (request.method !== 'POST') return;
    const name = operation(request.url ?? '');
    if (name) recordApiStatus(name, response.statusCode);
  });
}

/**
 * Template sources' reader (fetchGuarded), in-process: the socket goes to the address the guard checked (DNS
 * rebinding), a gzip bomb and a slow sender are capped, and a refused document keeps its body to itself. Local
 * listeners only.
 *
 *   node --test --test-concurrency=1 packages/core/test/fetch-guard.test.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { probeDns } from '../src/probe.ts';

let srv: Server;
let port = 0;
let dir = '';
const doc = JSON.stringify({ vigil_templates: 1, name: 'sr14b', templates: [{ id: 't', name: 'T', compose: 'services: {}' }] });
const bomb = gzipSync(Buffer.from(`{"vigil_templates":1,"templates":[],"pad":"${'x'.repeat(40 * 1024 * 1024)}"}`));
let fetchGuarded: typeof import('../src/modules/template-sources.ts').fetchGuarded;
let readSource: typeof import('../src/modules/template-sources.ts').readSource;
const INTERNAL = 'tk_sr14b_internal_7f3a';

before(async () => {
  srv = createServer((req, res) => {
    if (req.url === '/doc.json') return void (res.writeHead(200, { 'content-type': 'application/json' }), res.end(doc));
    // an internal service's answer behind an allowed host: plain text, not a template source
    if (req.url === '/internal') return void (res.writeHead(200, { 'content-type': 'text/plain' }), res.end(`{"api_token":"${INTERNAL}"`));
    if (req.url === '/gz')
      return void (
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': bomb.length }),
        res.end(bomb)
      );
    if (req.url === '/slow') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const t = setInterval(() => res.write(' '), 300);
      res.on('close', () => clearInterval(t));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  port = (srv.address() as AddressInfo).port;
  dir = mkdtempSync(`${process.env.VIGIL_TEST_DATA_PREFIX ?? '/tmp/vigil-sf14-'}fg-`);
  // only a name nobody's resolver knows is allowed to be private: if the request resolved it again, it would fail
  process.env.VIGIL_TEMPLATE_SOURCE_ALLOW = `sr14b-rebind.test:${port}`;
  const { initCore } = await import('../src/core.ts');
  initCore({ data_dir: dir });
  ({ fetchGuarded, readSource } = await import('../src/modules/template-sources.ts'));
});

test('a source that answers with something else is refused without a word of its body', async () => {
  const orig = probeDns.lookup;
  probeDns.lookup = (async () => [{ address: '127.0.0.1', family: 4 }]) as never;
  try {
    await assert.rejects(
      readSource(`http://sr14b-rebind.test:${port}/internal`),
      (e: Error) => /not JSON/.test(e.message) && !e.message.includes(INTERNAL) && !e.message.includes('api_token'),
    );
  } finally {
    probeDns.lookup = orig;
  }
});
after(() => {
  srv.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the connection goes to the checked address, never a second answer (rebinding)', async () => {
  const orig = probeDns.lookup;
  let calls = 0;
  // first answer: loopback (allowed for this host:port); any later answer would be somewhere else
  probeDns.lookup = (async () =>
    ++calls === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '203.0.113.9', family: 4 }]) as never;
  try {
    const text = await fetchGuarded(`http://sr14b-rebind.test:${port}/doc.json`, { max: 2 * 1024 * 1024, accept: /json/, what: 'JSON' });
    assert.equal(text, doc);
    assert.equal(calls, 1, 'resolved once');
  } finally {
    probeDns.lookup = orig;
  }
  // the same host by its address is not allowed (only the host:port pair listed): loopback is refused
  await assert.rejects(fetchGuarded(`http://127.0.0.1:${port}/doc.json`, { max: 1e6, accept: /json/, what: 'JSON' }), /Only https/);
});

test('a gzip bomb is never inflated; a slow sender is cut at the deadline', async () => {
  const orig = probeDns.lookup;
  probeDns.lookup = (async () => [{ address: '127.0.0.1', family: 4 }]) as never;
  try {
    const t = await fetchGuarded(`http://sr14b-rebind.test:${port}/gz`, { max: 2 * 1024 * 1024, accept: /json/, what: 'JSON' });
    assert.ok(t.length < 200 * 1024, `inflated to ${t.length}`);
    const t0 = Date.now();
    await assert.rejects(
      fetchGuarded(`http://sr14b-rebind.test:${port}/slow`, { max: 2 * 1024 * 1024, accept: /json/, what: 'JSON' }),
      /No answer in 10 s/,
    );
    assert.ok(Date.now() - t0 < 11_500, `took ${Date.now() - t0} ms`);
  } finally {
    probeDns.lookup = orig;
  }
});

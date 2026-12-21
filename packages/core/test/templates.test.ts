// App templates: a data or monitoring service never starts open to the network with no password.
// (The quick-pick images, and the Redis and Prometheus templates, hold to the same rule.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES } from '../src/modules/templates.ts';

/** each service block of a template's compose text, by name */
function services(compose: string): Record<string, string> {
  const body = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n|\s*\n)*)/gm)) out[m[1]!] = m[2]!;
  return out;
}

test('templates: every published port of a data or monitoring service is on loopback or behind a required password', () => {
  const guarded = TEMPLATES.filter((t) => /^(Databases|Monitoring)$/.test(t.category));
  assert.ok(guarded.length >= 3, 'the data and monitoring templates are found');
  for (const t of guarded) {
    for (const [name, block] of Object.entries(services(t.compose))) {
      const ports = [...block.matchAll(/^ {6}- "([^"]+)"/gm)].map((m) => m[1]!);
      if (!ports.length) continue;
      const loopback = ports.every((p) => /^\$\{\w+:-127\.0\.0\.1\}:/.test(p) || p.startsWith('127.0.0.1:'));
      const password = /\$\{\w*PASSWORD\w*:\?/.test(block);
      assert.ok(loopback || password, `${t.id}/${name} publishes ${ports.join(', ')} to every address with no required password`);
    }
  }
});

test('the Redis template asks for a password and stays on the server unless opened', () => {
  const redis = TEMPLATES.find((t) => t.id === 'redis')!;
  assert.match(redis.compose, /REDIS_PASSWORD: \$\{REDIS_PASSWORD:\?/);
  assert.match(redis.compose, /--requirepass "\$\$REDIS_PASSWORD"/);
  assert.match(redis.compose, /"\$\{REDIS_BIND:-127\.0\.0\.1\}:\$\{PORT:-6379\}:6379"/);
});

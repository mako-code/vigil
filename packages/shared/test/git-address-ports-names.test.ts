/**
 * Pure rules for the creation flows: what in a repository search box is an address (never
 * searched for), which compose variables publish a host port (the app wizard checks them against the server), and a
 * new resource's name as Core and the creation flows both judge it.
 *   node --test packages/shared/test/git-address-ports-names.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostPortVariables, looksLikeGitAddress, readCompose, resourceNameProblem } from '../src/index.ts';

test('looksLikeGitAddress: URLs, scp-style remotes and hosts are addresses; search terms are not', () => {
  for (const a of [
    'http://127.0.0.1:9145/x/site.git',
    'https://gitlab.com/team/app',
    'https://github.com/vercel/next.js',
    'ssh://git@host/x/y',
    'git://host/x',
    'https:',
    'git@github.com:acme/app.git',
    'git@gitlab.example.com:team/app',
    'gitlab.example.com/team/app',
    'localhost/team/app',
    '10.0.0.5:3000/team/app',
    '10.0.0.5:3000',
    'gitea.local:3000/team/app',
    '  https://gitlab.com/x  ',
  ])
    assert.equal(looksLikeGitAddress(a), true, a);
  for (const s of [
    '',
    'nginx',
    'next.js',
    'vercel/next.js',
    'acme/app',
    'react router',
    'http',
    'git',
    'socket.io',
    'owner/name.with.dots',
    'c++',
  ])
    assert.equal(looksLikeGitAddress(s), false, s);
});

test('hostPortVariables: the variables that set a published host port', () => {
  const s = readCompose(
    [
      'services:',
      '  web:',
      '    image: traefik/whoami',
      '    ports:',
      '      - "${PORT:-8000}:80"',
      '      - "${REDIS_BIND:-127.0.0.1}:${CACHE_PORT:-6379}:6379"',
      '      - "8080:8080"',
      '      - "${DNS_PORT}:53/udp"',
      '      - "9000"',
      '      - "$PLAIN:81"',
      '      - "127.0.0.1:${HIDDEN:-9001}:9001"',
      '  other:',
      '    image: x',
      '    ports:',
      '      - "${PORT:-8000}:80"',
      '      - "${CONTAINER_ONLY:-80}"',
    ].join('\n'),
  );
  assert.deepEqual(
    hostPortVariables(s.services).map((v) => [v.name, v.default, v.protocol]),
    [
      ['PORT', '8000', 'tcp'],
      ['CACHE_PORT', '6379', 'tcp'],
      ['DNS_PORT', undefined, 'udp'],
      ['PLAIN', undefined, 'tcp'],
      ['HIDDEN', '9001', 'tcp'],
    ],
  );
  // a required one (${X:?why}) is not read as a default
  assert.deepEqual(hostPortVariables([{ name: 'a', ports: ['${NEED:?set it}:80'], volumes: [], depends_on: [], healthcheck: false }]), []);
});

test('resourceNameProblem: every type', () => {
  assert.equal(resourceNameProblem('App', 'My App'), '', 'an app may hold spaces and capitals');
  assert.equal(resourceNameProblem('App', ''), 'A name is required');
  assert.equal(resourceNameProblem('App', 'x'.repeat(121)), 'Names are at most 120 characters');
  assert.match(resourceNameProblem('Build', 'a‮b'), /control characters/);
  assert.equal(resourceNameProblem('', 'My App'), '', 'the rule every type shares');
});

/**
 * What went wrong, in plain words, for an alert's body (src/alert-words.ts, used by modules/alerts.ts describe()):
 * Docker's and compose's own failure texts as a person says them, the daemon's text kept as the technical detail, and
 * no line cut inside a word. No Core and no Docker needed: the texts are the daemon's (Docker 29, compose v2).
 *   node --test packages/core/test/alert-words.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipWords } from '@vigil/shared';
import { dockerWords, whatWentWrong, WORDS_MAX } from '../src/alert-words.ts';

const at = { server: 'local', project: 'shop' };
/** the words never end inside a word: a short one whole, a long one at a word with an ellipsis */
const whole = (s: string) => assert.ok(!/\w…$/.test(s) || /\s\S+…$/.test(s) || s.length < 20, s);

test('a port someone else holds: the port, where, and which service could not start', () => {
  const raw =
    'Compose up failed: Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint shop-front-1 (4c50d541b48ea5c5a67b242b9f94afd1f0c17750d574c99bf8ac530ce90c4fb): Bind for 0.0.0.0:23866 failed: port is already allocated';
  const w = whatWentWrong(raw, at);
  assert.equal(w.words, 'Port 23866 is already in use on local (front could not start)');
  assert.equal(w.raw, raw);
  // a userland proxy's form, and one already cut short where it was stored (the port is still there)
  assert.equal(
    dockerWords('Error starting userland proxy: listen tcp4 0.0.0.0:8080: bind: address already in use', at),
    'Port 8080 is already in use on local',
  );
  assert.equal(
    dockerWords('driver failed programming external connectivity on endpoint shop-web-1 (4c50d): Bind for 0.0.0.0:23866 fai', at),
    'Port 23866 is already in use on local (web could not start)',
  );
});

test('an image a registry would not give: pull access denied, a tag that does not exist, no such image here', () => {
  assert.equal(
    whatWentWrong(
      "Compose up failed: Error response from daemon: pull access denied for acme/nope, repository does not exist or may require 'docker login': denied: requested access to the resource is denied",
      at,
    ).words,
    'The image acme/nope could not be pulled on local: it does not exist, or its registry wants a sign-in',
  );
  assert.equal(
    whatWentWrong('Pull failed: Error response from daemon: manifest for busybox:9.99 not found: manifest unknown: manifest unknown', at)
      .words,
    'The image busybox:9.99 does not exist in its registry (no such tag)',
  );
  // Docker 29 / containerd
  assert.equal(
    whatWentWrong(
      'Compose up failed: Error response from daemon: failed to resolve reference "docker.io/library/busybox:9.99": docker.io/library/busybox:9.99: not found',
      at,
    ).words,
    'The image busybox:9.99 does not exist in its registry (no such tag)',
  );
  assert.equal(
    whatWentWrong('failed to resolve reference "ghcr.io/acme/api:v9": ghcr.io/acme/api:v9: not found', at).words,
    'The image ghcr.io/acme/api:v9 does not exist in its registry (no such tag)',
  );
  assert.equal(
    whatWentWrong('Error response from daemon: No such image: shop-api:latest', at).words,
    'There is no image shop-api:latest on local',
  );
});

test('a network it names that is not there', () => {
  assert.equal(
    whatWentWrong('Compose up failed: network shop-backend declared as external, but could not be found', at).words,
    'There is no network shop-backend on local',
  );
  assert.equal(whatWentWrong('Error response from daemon: network shop-net not found', at).words, 'There is no network shop-net on local');
  assert.equal(whatWentWrong('Error response from daemon: No such network: shop-net', at).words, 'There is no network shop-net on local');
});

test('a full disk', () => {
  const w = whatWentWrong('Pull failed: failed to register layer: write /usr/lib/libssl.so.3: no space left on device', at);
  assert.equal(w.words, 'local is out of disk space');
  assert.match(w.raw!, /no space left on device/);
  assert.equal(dockerWords('write /var/lib/docker/tmp: no space left on device'), 'The server is out of disk space');
});

test('a container name another container has', () => {
  const raw =
    'Error response from daemon: Conflict. The container name "/shop-web" is already in use by container "4c3b0d2a9f11". You have to remove (or rename) that container to be able to reuse that name.';
  assert.equal(whatWentWrong(raw, at).words, 'A container named shop-web already exists on local');
});

test('a dialer error is said where it stands', () => {
  const w = whatWentWrong('edge is not connected: connect ECONNREFUSED 127.0.0.1:23249', { server: 'edge' });
  assert.equal(w.words, 'edge is not connected: nothing answers at 127.0.0.1:23249');
  assert.match(w.raw!, /ECONNREFUSED/);
  // words Vigil has none for stay as they were, with no detail beside them
  assert.deepEqual(whatWentWrong('Verify failed: migrate exited with code 1, 0 s after the deploy', at), {
    words: 'Verify failed: migrate exited with code 1, 0 s after the deploy',
  });
});

test('a long line is cut at a word with an ellipsis, never inside one; its whole text is the detail', () => {
  const raw = `Compose up failed: ${'the daemon said something long that Vigil has no plain words for, '.repeat(8)}and then some`;
  const w = whatWentWrong(raw, at);
  assert.ok(w.words.length <= WORDS_MAX + 1, String(w.words.length));
  assert.match(w.words, /…$/);
  whole(w.words);
  assert.equal(w.raw, raw);
  assert.equal(clipWords('Bind for 0.0.0.0:23866 failed: port is already allocated', 40), 'Bind for 0.0.0.0:23866 failed: port is…');
  assert.equal(clipWords('short', 40), 'short');
});

test("the same words in German: Vigil's sentence translated, Docker's own text kept as it came", () => {
  assert.equal(
    dockerWords('Error starting userland proxy: listen tcp4 0.0.0.0:8080: bind: address already in use', at, 'de'),
    'Port 8080 ist auf local schon belegt',
  );
  assert.equal(dockerWords('network shop-net not found', at, 'de'), 'Es gibt auf local kein Netzwerk shop-net');
  // the YAML parser's reason is its own words: only Vigil's part is German
  assert.equal(
    whatWentWrong('failed to parse /x/agent/apps/web/compose.yaml: yaml: line 4: did not find expected key', at, 'de').words,
    'compose.yaml Zeile 4: did not find expected key',
  );
});

test('a failed step of Vigil’s own is said whole in German, its error as it was; Docker without compose in both', () => {
  const de = (t: string) => whatWentWrong(t, {}, 'de').words;
  assert.equal(
    de('Verify failed: web exited with code 3, 0 s after the deploy'),
    '„Verify“ fehlgeschlagen: web hat sich mit Code 3 beendet, 0 s nach dem Deploy',
  );
  assert.equal(
    de('Verify failed: web is restarting (exit code 1, restarted 2 times), 4 s after the deploy'),
    '„Verify“ fehlgeschlagen: web startet immer wieder neu (Exit-Code 1), 4 s nach dem Deploy',
  );
  assert.equal(de('Pre deploy failed: no such migration'), '„Pre deploy“ fehlgeschlagen: no such migration');
  assert.equal(de('Pre deploy failed'), '„Pre deploy“ fehlgeschlagen');
  const missing = "Pull images failed: unknown shorthand flag: 'p' in -p\n\nUsage:  docker [OPTIONS] COMMAND";
  assert.match(whatWentWrong(missing, { server: 'edge' }).words, /Compose plugin is not installed on edge/);
  assert.match(de(missing), /Docker-Compose-Plugin/);
});

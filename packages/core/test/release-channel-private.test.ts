/**
 * A release channel whose registry gives Vigil no token (a private repository) is said in Vigil's own words,
 * coded (error_code `private`, err.upgrades.channelUnread), with the registry's words beside it, and without advice to
 * pick a registry account the channel does not have. A stand-in registry on loopback answers every read with a bearer
 * challenge whose token address refuses (403). No network.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
let reg: http.Server;
before(async () => {
  reg = http.createServer((req, res) => {
    const host = req.headers.host;
    if (req.url?.startsWith('/token'))
      return void res.writeHead(403, { 'content-type': 'application/json' }).end('{"errors":[{"code":"DENIED"}]}');
    res
      .writeHead(401, { 'www-authenticate': `Bearer realm="http://${host}/token",service="${host}"`, 'content-type': 'application/json' })
      .end('{"errors":[{"code":"UNAUTHORIZED"}]}');
  });
  await new Promise<void>((r) => reg.listen(0, '127.0.0.1', () => r()));
  const here = `127.0.0.1:${(reg.address() as AddressInfo).port}`;
  v = await startCore({
    env: {
      VIGIL_UPDATE_REGISTRY: here,
      VIGIL_UPDATE_CORE_IMAGE: `${here}/lv4/vigil-core`,
      VIGIL_UPDATE_AGENT_IMAGE: `${here}/lv4/vigil-agent`,
      VIGIL_UPDATE_CHECK: '0',
    },
  });
});
after(async () => {
  await v?.stop();
  reg?.close();
});

test("a private channel: Vigil's own words, coded, the registry's beside them, no picker promised", async () => {
  const u = await v.run('CheckForUpgrades', {});
  assert.equal(u.success, false);
  const said = v.logsOf(u);
  assert.match(said, /The release channel could not be read: its registry gave Vigil no token/);
  assert.match(said, /VIGIL_UPDATE_REGISTRY/);
  const st = await v.read<any>('GetUpgradeStatus');
  assert.equal(st.channel.error_code, 'private');
  assert.match(st.channel.error, /gave no token .*\(403\)/);
  assert.doesNotMatch(st.channel.error, /pick its registry account/);
});

/**
 * `vigil mcp`: Vigil's MCP server over stdio, for clients that run a local command (Claude Desktop, editors). It is a
 * plain relay: every JSON-RPC message from stdin goes to Core's /mcp (Streamable HTTP) with the profile's API key, and
 * every message from Core comes back on stdout. Nothing but protocol is written to stdout; what goes wrong is said on
 * stderr. Core does everything else (permissions, masking, confirmations), so the relay holds no logic of its own.
 */
import { exitAfterOutput } from './output.ts';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export async function mcpProxy(p: { url: string; key: string; secret: string }): Promise<void> {
  const up = new StreamableHTTPClientTransport(new URL(`${p.url}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${p.key}:${p.secret}`, 'user-agent': 'vigil-cli-mcp' } },
  });
  const down = new StdioServerTransport();
  const say = (m: string) => process.stderr.write(`vigil mcp: ${m}\n`);
  let closing = false;
  const close = async (code = 0) => {
    if (closing) return;
    closing = true;
    await up.close().catch(() => {});
    await down.close().catch(() => {});
    return exitAfterOutput(code);
  };
  // requests in flight, by id: a failure to reach Core answers the client's request instead of leaving it waiting
  down.onmessage = (m: JSONRPCMessage) => {
    up.send(m).catch((e: Error) => {
      say(e.message);
      if ('id' in m && 'method' in m && m.id !== undefined) {
        void down.send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `Vigil at ${p.url}: ${e.message}` } });
      }
    });
  };
  up.onmessage = (m: JSONRPCMessage) => {
    // the version the session speaks rides on every later request to Core (the SDK's Client does this itself)
    const v = (m as { result?: { protocolVersion?: unknown } }).result?.protocolVersion;
    if (typeof v === 'string') up.setProtocolVersion(v);
    void down.send(m);
  };
  up.onerror = (e) => say(e.message);
  down.onerror = (e) => say(e.message);
  down.onclose = () => void close(0);
  up.onclose = () => void close(0);
  process.stdin.on('end', () => void close(0));
  await up.start();
  await down.start();
}

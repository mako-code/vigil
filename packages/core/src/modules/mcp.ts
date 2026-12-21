/**
 * Settings › AI: whether Core's MCP server (/mcp, mcp/server.ts) is on, the address clients connect to, and what
 * runs on it now. Anyone signed in reads it (they make their own key for a client); only an admin turns it off or on.
 */
import { trimTrailing } from '@vigil/shared/trim';
import { read, write } from '../api.ts';
import { core } from '../core.ts';
import { requireAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { closeAllMcpSessions, MCP_KV, mcpEnabled, mcpSessions } from '../mcp/server.ts';
import { MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS } from '../mcp/catalog.ts';

export function registerMcp() {
  read(
    'GetMcpSettings',
    (_p, ctx) => {
      const s = mcpSessions();
      return {
        enabled: mcpEnabled(),
        /** VIGIL_MCP=false: off whatever the switch says */
        env_disabled: !core.config.mcp_enabled,
        url: `${trimTrailing(core.config.public_url, '/')}/mcp`,
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          title: t.title,
          group: t.group,
          read_only: !!t.annotations.readOnlyHint,
          destructive: !!t.annotations.destructiveHint,
        })),
        resources: MCP_RESOURCES.map((r) => r.uri),
        prompts: MCP_PROMPTS.map((p) => p.name),
        // what is connected now: yours, and everyone's for an admin
        sessions: { yours: s.filter((x) => x.user_id === ctx.user.id).length, ...(ctx.user.admin ? { all: s.length } : {}) },
      };
    },
    { summary: 'The MCP server: on or off, its address, its tools, and the sessions open now' },
  );

  write(
    'UpdateMcpSettings',
    (p: { enabled?: unknown }, ctx) => {
      requireAdmin(ctx.user);
      if (typeof p.enabled !== 'boolean') throw new HttpError(400, { code: 'err.mcp.enabledTrueOrFalse' });
      const was = mcpEnabled();
      core.db.kvSet(MCP_KV, p.enabled);
      if (!p.enabled) closeAllMcpSessions();
      if (was !== mcpEnabled() || !core.config.mcp_enabled) {
        recordWrite(
          'UpdateMcpSettings',
          { type: 'System', id: '' },
          ctx.user,
          p.enabled
            ? core.config.mcp_enabled
              ? 'Turned the MCP server on'
              : 'Turned the MCP server on in Settings (VIGIL_MCP=false keeps it off)'
            : 'Turned the MCP server off',
        );
      }
      return { enabled: mcpEnabled(), env_disabled: !core.config.mcp_enabled };
    },
    { summary: 'Turn the MCP server on or off (admins): { enabled }', params: { enabled: 'true or false' } },
  );
}

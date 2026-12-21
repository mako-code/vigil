---
title: Compatibility
---

# Compatibility

Vigil follows semantic versioning: a patch fixes, a minor adds, a major may break. This page says what you can rely on between versions, and what Vigil does when two versions meet.

## What stays the same within a major

From 1.0 to the last 1.x, these keep their names and their meaning:

- [API](/reference/api/) calls, their params and what they answer (`/openapi.json` describes both);
- [CLI](/reference/cli) commands and flags, and the [MCP tools](/ai/mcp-tools);
- the settings of every resource type ([Resource configuration](/reference/resources)) and the [environment variables](/start/configuration);
- the Docker labels Vigil sets, webhook addresses and their signatures, a Custom channel's body (it carries `"version": 1`), the `/metrics` series and the alert types.

A minor may add to any of them: a call, an optional param, a field in an answer, a setting. Your scripts should ignore fields they don't know. A name is removed or renamed only in a major, and a name that goes is never used again for something else.

## Core and its agents

Core and its agents run the same version. An agent connects only when it speaks Core's protocol; any other is refused when it connects, and the refusal says which one to upgrade:

```txt
The agent speaks protocol 3; this side speaks protocol 4 only: upgrade this agent to Core's version
```

When Core connects to the agent, the server's **ServerUnreachable** alert says it, in your language; when the agent connects to Core, the agent's own log says it. [When a server will not connect](/fleet/connecting#when-a-server-will-not-connect) says what each refusal means. Upgrade Core first, then its agents:

- An agent on another version that still speaks Core's protocol stays connected, and its server raises **ServerVersionMismatch** until you upgrade it. **Upgrade agent** on its page does that ([Upgrading an agent](/operations/upgrading#upgrading-an-agent)).
- An agent on another protocol can't connect, so the app can't upgrade it: upgrade it by hand ([Upgrading an agent by hand](/operations/upgrading#upgrading-an-agent-by-hand)).

## Your database

Core changes its database only forward. At start it brings a database from an earlier version up to its own, and records which version did. It never opens a database a newer Core has changed: it stops before touching the file, and says which version made it and what to do:

```txt
Core did not start: This database (/var/lib/vigil/vigil.db) was made by Vigil 1.2.0 (schema 7); this Core is 1.1.0 and knows schema 5 at most. Core did not open it and changed nothing in it. Run Vigil 1.2.0 or newer on this data directory, or restore the backup taken before the upgrade (Settings › Backups; the files are in the backups folder of the data directory) into a fresh data directory.
```

No setting overrides it. To go back a version, restore the backup taken before the upgrade: **Upgrade Core** takes one first ([Upgrading Core](/operations/upgrading#upgrading-core)), and [Backups and restore](/operations/backups) says how to restore it.

## Settings Core doesn't know

A setting your Core doesn't have (a typo, or one from a newer version) is refused, and the refusal names it:

```txt
This is not a setting of an app: retry_on_failure
```

A workflow's calls name executions Core has, and a notification channel's alert types are types Core raises: an unknown name is refused when you save, never kept to match nothing.

```txt
DeployStak is not an execution Vigil knows: the API reference lists every execution
```

## The CLI and AI clients

The `vigil` CLI 1.x works with Core 1.x. AI clients get their tools from Core itself ([MCP](/ai/mcp)), so they always match it.

## Related

- [Upgrading Vigil](/operations/upgrading)
- [The API](/reference/api/)

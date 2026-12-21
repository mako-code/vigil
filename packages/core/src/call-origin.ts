/**
 * Where a call came from, carried with it through everything it starts (AsyncLocalStorage): a run made while an
 * MCP tool runs (a write's record, an execution, what that execution starts) says it came through MCP (`via: 'mcp'`),
 * beside its operator (the API key's user).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type CallVia = 'mcp';
const store = new AsyncLocalStorage<{ via: CallVia }>();

export const runVia = <T>(via: CallVia, fn: () => T): T => store.run({ via }, fn);
export const currentVia = (): CallVia | undefined => store.getStore()?.via;

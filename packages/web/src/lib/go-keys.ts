/**
 * The window's "go to" keys (docs/site: Keyboard shortcuts): G, then a letter, goes to a place. A letter is the place's
 * first where that is free (D Dashboard, A Apps, S Servers, C Containers, W Workflows, B Blueprints), else a letter of
 * its word (K secrets, the key; V Activity, the watch; L alerts; a comma Settings, as ⌘, is in a desktop app).
 *
 * A keymap matches one chord at a time, so the two presses are followed here: `follow` is pure (a state in, the
 * key pressed and when, a state and maybe a place out), and Shell listens on the window with it. G waits a second and
 * a half for its letter; a key with a modifier, or any other key, lets it go.
 */
export interface GoKey {
  id: string;
  /** the letter after G, as `KeyboardEvent.key` gives it (lower case) */
  key: string;
  href: string;
  /** the message that names the place */
  label: string;
}

export const GO_KEYS: readonly GoKey[] = [
  { id: 'go.dashboard', key: 'd', href: '/', label: 'shell.dashboard' },
  { id: 'go.apps', key: 'a', href: '/apps', label: 'shell.apps' },
  { id: 'go.builds', key: 'u', href: '/builds', label: 'app.builds' },
  { id: 'go.sandboxes', key: 'x', href: '/sandboxes', label: 'app.sandboxes' },
  { id: 'go.servers', key: 's', href: '/servers', label: 'shell.servers' },
  { id: 'go.containers', key: 'c', href: '/containers', label: 'shell.containers' },
  { id: 'go.swarms', key: 'm', href: '/swarms', label: 'app.swarms' },
  { id: 'go.terminals', key: 't', href: '/terminals', label: 'app.terminals' },
  { id: 'go.workflows', key: 'w', href: '/workflows', label: 'shell.workflows' },
  { id: 'go.blueprints', key: 'b', href: '/blueprints', label: 'shell.blueprints' },
  { id: 'go.secrets', key: 'k', href: '/secrets', label: 'shell.secrets' },
  { id: 'go.approvals', key: 'p', href: '/approvals', label: 'approvals.approvals' },
  { id: 'go.audit', key: 'i', href: '/audit', label: 'audit.auditLog' },
  { id: 'go.activity', key: 'v', href: '/activity', label: 'shell.activity' },
  { id: 'go.alerts', key: 'l', href: '/alerts', label: 'shell.alerts' },
  { id: 'go.settings', key: ',', href: '/settings', label: 'shell.settings' },
];

export type Bindings = Readonly<Record<string, string>>;

export const validKey = (key: string) => /^[a-z0-9,]?$/.test(key);

export function boundKeys(bindings: Bindings) {
  return GO_KEYS.map((g) => ({ ...g, key: bindings[g.id] ?? g.key }));
}

export function conflicts(keys: readonly GoKey[]) {
  const used = new Set<string>();
  const repeated = new Set<string>();
  for (const { key } of keys) {
    if (!key) continue;
    if (used.has(key)) repeated.add(key);
    used.add(key);
  }
  return repeated;
}

/** Store only changes to known bindings. An empty key explicitly disables a shortcut. */
export function bindingsFrom(raw: unknown): Bindings {
  if (!raw || typeof raw !== 'object') return {};
  const changes: Record<string, string> = {};
  for (const g of GO_KEYS) {
    const key = (raw as Record<string, unknown>)[g.id];
    if (typeof key === 'string' && key !== g.key && validKey(key)) changes[g.id] = key;
  }
  return conflicts(boundKeys(changes)).size ? {} : changes;
}

export function savedBindings(keys: readonly GoKey[]): Bindings {
  const values = Object.fromEntries(keys.map((g) => [g.id, g.key]));
  // A hidden destination should not reserve a key that is free on this account.
  const pressed = new Set(Object.values(values));
  for (const g of GO_KEYS) {
    if (!(g.id in values) && pressed.has(g.key)) values[g.id] = '';
  }
  return bindingsFrom(values);
}

/** how long G waits for its letter */
export const GO_WAIT_MS = 1500;

/** the keys as the sheet shows them ("G A") */
export const goChord = (g: GoKey) => `G ${g.key.toUpperCase()}`;

export interface Press {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  /** typed into a field (a press there is the field's) */
  typing?: boolean;
}

/** one key pressed: `armed` is when G was pressed (0: not waiting); `go` the place to go to, when this was its letter */
export function follow(
  armed: number,
  p: Press,
  now: number,
  keys: readonly GoKey[] = GO_KEYS,
): { armed: number; go?: GoKey; take: boolean } {
  if (p.typing || p.ctrl || p.meta || p.alt) return { armed: 0, take: false };
  const key = p.key.length === 1 ? p.key.toLowerCase() : p.key;
  if (armed && now - armed <= GO_WAIT_MS) {
    const go = keys.find((g) => g.key && g.key === key);
    if (go) return { armed: 0, go, take: true };
    if (key === 'Shift') return { armed, take: false };
  }
  if (key === 'g') return { armed: now, take: true };
  return { armed: 0, take: false };
}

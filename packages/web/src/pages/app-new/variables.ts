/** The rows for the variables a new app's compose file reads: its defaults filled in, and what was typed kept. */
import type { KVPair } from '../../components/KeyValueEditor';

export interface FileVariable {
  name: string;
  /** what the file (or its template) gives it */
  value: string;
  secret: boolean;
}

/**
 * The rows once the file reads `vars`. A row somebody typed in stays as it is. An untouched default (`defaults` holds
 * the rows as they were filled in) takes the value the file gives now, or goes with its variable; a variable with no
 * row gets one.
 */
export function followVariables(env: KVPair[], defaults: ReadonlySet<KVPair>, vars: FileVariable[], id: () => string) {
  const filled = new Set<KVPair>();
  const fill = (v: FileVariable, rowId: string) => {
    const row: KVPair = { id: rowId, key: v.name, value: v.value, secret: v.secret };
    filled.add(row);
    return row;
  };
  const rows = env.flatMap((p) => {
    if (!defaults.has(p)) return [p];
    const v = vars.find((x) => x.name === p.key.trim());
    return v ? [fill(v, p.id)] : [];
  });
  const present = new Set(rows.map((p) => p.key.trim()));
  for (const v of vars) if (!present.has(v.name)) rows.push(fill(v, id()));
  return { env: rows, defaults: filled };
}

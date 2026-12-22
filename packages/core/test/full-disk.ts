/**
 * A full disk, while a file is there: loaded into a Core before its own code (`fullDiskEnv(file)` in its env). As
 * SQLite does on one, every write that would change something is refused with SQLITE_FULL and changes nothing, and what
 * changes nothing (a DELETE of no rows) goes through.
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const fullDiskEnv = (file: string) => ({ NODE_OPTIONS: `--import=${import.meta.url}`, VIGIL_TEST_FULL_DISK: file });

const flag = process.env.VIGIL_TEST_FULL_DISK;
if (flag) {
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (...a) {
    const s = prepare.apply(this, a);
    const run = s.run as (...x: unknown[]) => ReturnType<typeof s.run>;
    s.run = (...x: unknown[]) => {
      if (!existsSync(flag)) return run.apply(s, x);
      this.exec('SAVEPOINT full_disk');
      let changed = true;
      try {
        const r = run.apply(s, x);
        changed = !!r.changes;
        if (!changed) return r;
      } finally {
        this.exec(changed ? 'ROLLBACK TO full_disk; RELEASE full_disk' : 'RELEASE full_disk');
      }
      throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
    };
    return s;
  };
}

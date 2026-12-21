/**
 * What the commands run on Core's host share (reset-password.ts, reset-two-step.ts, enable-password-sign-in.ts): the
 * data dir they act on. None has a network path: each opens the database file itself, so it takes the file access Core
 * has, and each runs only as the user that owns the database (the one Core runs as), so nothing it writes beside it
 * (its WAL) ends up owned by someone else.
 */
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The data dir as Core's user sees it: there, holding a database, readable and writable, and owned by this user.
 * `dir` when it is; `refusal` (the words for stderr) when not.
 */
export function ownDataDir(dataDir: string): { dir: string; refusal?: undefined } | { dir?: undefined; refusal: string } {
  const dir = resolve(dataDir);
  const dbFile = join(dir, 'vigil.db');
  if (!existsSync(dbFile)) return { refusal: `No Vigil database in ${dir} (no vigil.db). Set VIGIL_DATA_DIR or pass --data-dir.` };
  try {
    accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
    accessSync(dbFile, constants.R_OK | constants.W_OK);
  } catch {
    return { refusal: `This user (${userInfo().username}) cannot read and write ${dir}. Run the command as the user Core runs as.` };
  }
  // the database is Core's own file: whoever made it is the user Core runs as
  const owner = statSync(dbFile).uid;
  if (typeof process.getuid === 'function' && process.getuid() !== owner) {
    return {
      refusal: `${dbFile} belongs to uid ${owner}, and this is uid ${process.getuid()}. Run the command as that user (sudo -u '#${owner}' …, or docker exec -u ${owner} …), as Core runs.`,
    };
  }
  return { dir };
}

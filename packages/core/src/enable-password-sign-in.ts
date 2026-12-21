/**
 * The way back when password sign-in is off and the sign-in provider no longer lets anyone in (it is down, its client
 * was deleted, its secret ran out), run on Core's host against its data dir (Core stopped or running):
 *
 *   node packages/core/src/main.ts enable-password-sign-in [--data-dir <dir>]
 *
 * It turns password sign-in back on and records it (a run and an audit event, as the switch in Settings does).
 * Nothing else changes: providers, identities and passwords stay as they are. Someone who has no password, or forgot
 * it, gets one with `reset-password` next. There is no network path to it: it opens the database file itself, so it
 * takes the file access Core has, and it runs only as the user that owns the database (the one Core runs as).
 */
import { userInfo } from 'node:os';
import type { ResourceTarget } from '@vigil/shared';
import { initCore } from './core.ts';
import { ownDataDir } from './host-command.ts';
import { recordWrite } from './updates.ts';
import { SYSTEM_USER } from './users.ts';
import { passwordSignIn, setPasswordSignIn } from './sign-in.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const USAGE = 'Usage: node packages/core/src/main.ts enable-password-sign-in [--data-dir <dir>]';

/** Runs the command; the exit code. */
export async function enablePasswordSignInCommand(argv: string[]): Promise<number> {
  const fail = (msg: string) => {
    console.error(msg);
    return 1;
  };
  let dataDir = process.env.VIGIL_DATA_DIR ?? './data';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir') dataDir = argv[++i] ?? '';
    else if (a.startsWith('--data-dir=')) dataDir = a.slice(11);
    else return fail(`Unknown option ${a}\n${USAGE}`);
  }
  if (!dataDir) return fail(USAGE);
  const data = ownDataDir(dataDir);
  if (data.refusal) return fail(data.refusal);
  const dir = data.dir;
  try {
    initCore({ data_dir: dir });
    if (passwordSignIn()) {
      console.log('Password sign-in is already on. Nothing was changed.');
      return 0;
    }
    setPasswordSignIn(true);
    recordWrite(
      'EnablePasswordSignInFromShell',
      SYS,
      SYSTEM_USER,
      `Turned password sign-in back on on Core's host (as ${userInfo().username})`,
      {},
      { details: { reason: 'shell', was: 'off', to: 'on' } },
    );
  } catch (e) {
    return fail(`Password sign-in was not turned on: ${(e as Error).message}`);
  }
  console.log(
    'Password sign-in is on again: people can sign in with their username and password. The sign-in providers are unchanged.\nForgot the password? Run: node packages/core/src/main.ts reset-password <username>',
  );
  return 0;
}

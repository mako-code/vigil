/**
 * The folder source: compose folders on a server Vigil reaches (Dockge's /opt/stacks, Arcane's /app/data/projects,
 * Portainer's compose folders, Komodo's /etc/komodo/stacks, or anyone's), read by Vigil's own agent there
 * (`files.compose_folders`: within its path guards and size bounds). No key, nothing leaves the server but the files.
 *
 *   each folder with a compose file → an App with its files on the host, in place (source host, the same folder);
 *                                     its env files (.env.git, stack.env, .env, project.env, a later one winning) → secrets
 *   global.env / .env.global        → the values every app of the folder reads first, as secrets in /shared/<folder>
 *   the compose project it runs as  → found by the folder (compose's working_dir label), else the folder's name
 *
 * The app owns that project from the import on, and its first deploy replaces its containers with the
 * folder's compose file. So a folder is a project's only when the project runs from it: exactly, or, for the tools
 * that run in a container and say their own path for the folder (Portainer's /data/compose/12, Arcane's
 * /app/data/projects/shop), by the last two parts of the path when exactly one project ends so and no folder is it
 * exactly (said: `projectByPath`). A folder named as a project that runs from another folder is not that project's:
 * it can only be left out (`projectElsewhere`).
 *
 * Nothing acts on these folders but a person in the old tool, so the hand-over is a checklist.
 */
import { basename } from 'node:path';
import type { ComposeFolders, ComposeProjectDetail, ImportWarning } from '@vigil/shared';
import { plainName } from './komodo.ts';
import { envOfFiles, sharedFolder, type Found, type FoundApp, type FoundShared } from './found.ts';

/** the layers of a folder's environment, the first read first (a later key wins), as the tools layer them */
const LAYERS = ['.env.git', 'stack.env', '.env', 'project.env'];

/** a compose project name as compose makes one from a folder's name */
export const projectName = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'app';

/** the last `n` parts of a path ('/data/compose/12' → 'compose/12') */
const tail = (p: string, n: number) =>
  p
    .replace(/(?<!\/)\/+$/, '')
    .split('/')
    .slice(-n)
    .join('/');

/**
 * What a folder holds, as a Found. `projects`: the compose projects on the server, to tell which folder each runs from
 * (exactly, or by the folder's last two parts: Portainer's labels say its container's path). Pure.
 */
export function foundOfFolders(server: { id: string; name: string }, read: ComposeFolders, projects: ComposeProjectDetail[]): Found {
  const dir = read.dir.replace(/(?<!\/)\/+$/, '') || '/';
  const notes: ImportWarning[] = [];
  if (read.truncated) notes.push({ code: 'truncated', params: { kind: 'folders', n: read.folders.length } });
  for (const e of read.errors) notes.push({ code: 'fileUnread', params: { file: `${dir}/${e.path}`, why: e.contents.slice(0, 200) } });
  const shared: FoundShared[] = [];
  if (read.shared.length) {
    const { env: values, unread } = envOfFiles(read.shared.map((f) => f.contents));
    shared.push({
      id: dir,
      name: read.shared.map((f) => `${dir}/${f.path}`).join(', '),
      folder: sharedFolder(basename(dir) || 'root'),
      values,
      masked: [],
      unread,
    });
  }
  const apps: FoundApp[] = [];
  const used = new Set<string>();
  const clean = (p: string) => p.replace(/(?<!\/)\/+$/, '');
  /** the projects that say where they run from themselves (a label an image carries says nothing) */
  const real = projects.filter((p) => p.working_dir && !p.labels_from_image);
  const directories = new Set(read.folders.map((f) => (f.name === '.' ? dir : `${dir}/${f.name}`)));
  const exactly = new Set(real.filter((p) => directories.has(clean(p.working_dir!))));
  for (const f of read.folders) {
    const directory = f.name === '.' ? dir : `${dir}/${f.name}`;
    const warnings: ImportWarning[] = [];
    for (const e of f.errors) warnings.push({ code: 'fileUnread', params: { file: e.path, why: e.contents.slice(0, 200) } });
    const exact = real.find((p) => clean(p.working_dir!) === directory);
    // by the end of its path: one project only, and none that a folder is exactly
    const ends = exact ? [] : real.filter((p) => !exactly.has(p) && tail(p.working_dir!, 2) === tail(directory, 2));
    const near = exact ?? (ends.length === 1 ? ends[0] : undefined);
    const wanted = projectName(f.name === '.' ? basename(dir) : f.name);
    const project = near?.name ?? wanted;
    if (near && !exact)
      warnings.push({ code: 'projectByPath', params: { project: plainName(near.name, 200), directory: plainName(near.working_dir, 300) } });
    // a project of its name that runs from another folder is not this folder's to take
    const elsewhere = near ? undefined : projects.find((p) => p.name === wanted);
    if (elsewhere)
      warnings.push({
        code: 'projectElsewhere',
        params: { project: plainName(elsewhere.name, 200), directory: plainName(elsewhere.working_dir, 300) || '-' },
      });
    else if (!near || !(near.running ?? near.containers ?? 1)) warnings.push({ code: 'notRunning', params: { project } });
    const layers = LAYERS.filter((l) => f.files.some((x) => x.path === l));
    if (layers.length > 1) warnings.push({ code: 'envLayered', params: { files: layers.join(', ') } });
    const { env, unread } = envOfFiles(
      layers.map((l) => f.files.find((x) => x.path === l)!.contents),
      shared[0]?.values,
    );
    // a project found by its labels is known by its project's name (Portainer's folders are numbers)
    let name = plainName(near ? near.name : f.name === '.' ? basename(dir) || 'app' : f.name, 200).trim() || 'app';
    if (used.has(name)) name = `${name}-${apps.length + 1}`;
    used.add(name);
    apps.push({
      id: directory,
      kind: 'Folder',
      name,
      server: server.id,
      project,
      source: 'host',
      directory,
      files: f.compose_file ? [f.compose_file] : [],
      env,
      env_unread: unread,
      ...(shared.length ? { shared: dir } : {}),
      hand_over: false,
      ...(elsewhere ? { skip_only: true } : {}),
      warnings,
    });
  }
  return {
    version: '',
    admin: true,
    servers: [{ id: server.id, name: server.name, address: '', kind: 'Server', vigil: server }],
    apps,
    shared,
    accounts: [],
    people: 0,
    teams: 0,
    notes,
  };
}

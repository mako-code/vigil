/**
 * A git host on loopback for tests: bare repositories made from a few files, served over plain-http smart HTTP by
 * `git http-backend` (shallow clones work, as on any real host). No auth.
 *
 *   const host = await gitHost();
 *   host.repo('uxb1/app', { main: { Dockerfile: 'FROM alpine' }, dev: { … } });
 *   // http://127.0.0.1:<host.port>/uxb1/app.git
 *   await host.close();
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface GitHost {
  port: number;
  root: string;
  /** a bare repository at owner/name with one commit per branch (the first branch is HEAD) */
  repo(name: string, branches: Record<string, Record<string, string>>): void;
  /** a new commit on a branch of it with these files (written in a clone of the bare repository on disk); its hash */
  commit(name: string, branch: string, files: Record<string, string>): string;
  /** a tag on a branch's head, pushed to it (annotated with a message); the commit it names */
  tag(name: string, tag: string, branch?: string, message?: string): string;
  close(): Promise<void>;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Vigil test',
      GIT_AUTHOR_EMAIL: 'test@vigil.invalid',
      GIT_COMMITTER_NAME: 'Vigil test',
      GIT_COMMITTER_EMAIL: 'test@vigil.invalid',
    },
  });

export async function gitHost(port = 0): Promise<GitHost> {
  const root = mkdtempSync(join(tmpdir(), 'vigil-git-'));
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (started) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const crlf = head.indexOf('\r\n\r\n');
      const lf = head.indexOf('\n\n');
      const at = crlf >= 0 ? crlf : lf;
      if (at < 0) return;
      for (const line of head.subarray(0, at).toString().split(/\r?\n/)) {
        const k = line.indexOf(':');
        if (k < 0) continue;
        const name = line.slice(0, k).trim();
        const val = line.slice(k + 1).trim();
        if (name.toLowerCase() === 'status') res.statusCode = parseInt(val, 10);
        else res.setHeader(name, val);
      }
      started = true;
      res.write(head.subarray(at + (crlf >= 0 ? 4 : 2)));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', () => res.end());
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    root,
    repo(name, branches) {
      const work = mkdtempSync(join(tmpdir(), 'vigil-git-work-'));
      const names = Object.keys(branches);
      git(work, 'init', '-q', '-b', names[0]!);
      for (const [i, branch] of names.entries()) {
        if (i > 0) git(work, 'checkout', '-q', '-b', branch);
        for (const [path, text] of Object.entries(branches[branch]!)) {
          mkdirSync(dirname(join(work, path)), { recursive: true });
          writeFileSync(join(work, path), text);
        }
        git(work, 'add', '-A');
        git(work, 'commit', '-q', '-m', `${branch}: ${Object.keys(branches[branch]!).join(', ')}`);
      }
      git(work, 'checkout', '-q', names[0]!);
      const bare = join(root, `${name}.git`);
      mkdirSync(dirname(bare), { recursive: true });
      git(root, 'clone', '-q', '--bare', work, bare);
      rmSync(work, { recursive: true, force: true });
    },
    commit(name, branch, files) {
      const work = mkdtempSync(join(tmpdir(), 'vigil-git-work-'));
      try {
        git(work, 'clone', '-q', '-b', branch, join(root, `${name}.git`), '.');
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(work, path)), { recursive: true });
          writeFileSync(join(work, path), text);
        }
        git(work, 'add', '-A');
        git(work, 'commit', '-q', '-m', `${branch}: ${Object.keys(files).join(', ')}`);
        git(work, 'push', '-q', 'origin', branch);
        return git(work, 'rev-parse', 'HEAD').toString().trim();
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    tag(name, tag, branch = 'main', message) {
      const bare = join(root, `${name}.git`);
      if (message) git(bare, 'tag', '-a', tag, '-m', message, branch);
      else git(bare, 'tag', tag, branch);
      return git(bare, 'rev-parse', `${tag}^{commit}`).toString().trim();
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
        rmSync(root, { recursive: true, force: true });
      }),
  };
}

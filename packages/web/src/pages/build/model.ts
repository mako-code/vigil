/**
 * A build as the Build page reads it (GetBuild, ListBuildVersions): its config, what Core knows of it, its versions,
 * and the few facts every tab derives from them.
 *
 *   sourceOf(config)              where the Dockerfile is: written here ('ui'), in a git repo, or on the host
 *   verText(v)                    1.2.3
 *   argLines(text)                NAME=value lines (build args, secret args) as pairs, comments and blanks left out
 *   useVersions(id, done, limit)  ListBuildVersions, read again when another build is done
 *   deploymentsOf(apps, id)       the apps that run this build's image
 */
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import type { ListItem } from '../../lib/store';

export interface Ver {
  major: number;
  minor: number;
  patch: number;
}

export interface Registry {
  domain: string;
  account: string;
  organization: string;
}

export interface BuildConfig {
  server_id?: string;
  build_machine?: string;
  files_on_host?: boolean;
  git_provider?: string;
  git_account?: string;
  git_https?: boolean;
  repo?: string;
  branch?: string;
  commit?: string;
  build_path?: string;
  dockerfile_path?: string;
  dockerfile?: string;
  before_build?: { command?: string };
  image_name?: string;
  image_tag?: string;
  tag_latest?: boolean;
  tag_version?: boolean;
  tag_commit?: boolean;
  registries?: Registry[];
  version: Ver;
  bump_version?: boolean;
  build_args?: string;
  secret_args?: string;
  labels?: string;
  extra_args?: string[];
  use_buildx?: boolean;
  skip_secret_interp?: boolean;
  webhook_enabled?: boolean;
  webhook_secret?: string;
  deploy_on?: Record<string, unknown>;
  links?: string[];
}

/** what Core keeps about a build (GetBuild's info; the image's name and registries are the list row's) */
interface BuildInfo {
  last_built_at?: number;
  built_commit?: string;
  latest_commit?: string;
  /** the Dockerfile as its repo or host holds it */
  repo_files?: string;
  /** the Dockerfile the last build used */
  built_files?: string;
  remote_path?: string;
  repo_error?: string;
  built_tags?: string[];
  built_version?: Ver;
}

/** one version a build made (ListBuildVersions) */
export interface BuildVersion {
  version: Ver;
  ts: number;
  run_id: string;
  commit_hash?: string;
  operator?: string;
  size?: number;
  duration_ms?: number;
}

export interface Build {
  id: string;
  name: string;
  config: BuildConfig;
  info: BuildInfo;
  tags: string[];
}

export type Source = 'ui' | 'git' | 'host';

export const sourceOf = (c: Pick<BuildConfig, 'files_on_host' | 'repo'>): Source => (c.files_on_host ? 'host' : c.repo ? 'git' : 'ui');

export const verText = (v?: Ver | null) => (v ? `${v.major}.${v.minor}.${v.patch}` : '');

/** NAME=value lines as pairs, comments and blank lines left out */
export const argLines = (s: string | undefined): [string, string][] =>
  String(s ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => [l.split('=')[0]!, l.includes('=') ? l.slice(l.indexOf('=') + 1) : '']);

/** the versions, newest first; read again when the count of finished builds moves */
export function useVersions(build: string, done: number, limit?: number) {
  return useRead(() => read('ListBuildVersions', { build, limit }), [build, done, limit ?? 0], { fallback: [] });
}

/** the apps that run this build's image */
export const deploymentsOf = (apps: ListItem[], build: string) => apps.filter((x) => x.info.build_id === build);

/** the names of the apps that run this version now */
export const runningOn = (apps: ListItem[], v: Ver) => apps.filter((d) => d.info.deployed_version === verText(v)).map((d) => d.name);

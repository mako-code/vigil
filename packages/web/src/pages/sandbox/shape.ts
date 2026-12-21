/**
 * What the Sandbox page reads of Core, as the page uses it, and the words its parts share:
 *
 *   SandboxStatus   GetSandboxStatus: where it runs, what msb lists for it, its published ports, whether its server can
 *                   run sandboxes, and a deploy elsewhere that waits
 *   SandboxStats    GetSandboxStats: msb's metrics now (counters, read every 2 s while it runs)
 *   MsbServer       ListMicrosandboxServers: a server and whether it can run sandboxes, and why not
 *   networkWords, timeoutWords, mountLines   its settings in words
 *   IMAGES, SIZES, freeName, platformWords    what a new sandbox starts from (New sandbox, the list's quick boot)
 */
import type { ReadResult } from '../../lib/api';
import { slugify, type MsbMetrics, type SandboxConfig } from '@vigil/shared';
import { duration } from '../../lib/format';
import { t } from '../../i18n';

export type SandboxStatus = ReadResult<'GetSandboxStatus'>;

export type SandboxStats = MsbMetrics;

export type MsbServer = ReadResult<'ListMicrosandboxServers'>[number];

/** what a Sandbox record is, as the page reads it */
export type SandboxRecord = ReadResult<'GetSandbox'>;

/** mid-run: the buttons hold still instead of flipping */
export const MOVING = ['Deploying', 'Starting', 'Stopping', 'Restarting', 'Removing'];
/** up: Stop in Start's place */
export const UP = ['Running', 'Paused', 'Draining'];

/** its outbound internet in words: on (save what it denies) or off (save what it allows) */
export function networkWords(c: SandboxConfig): string {
  const n = c.network ?? { enabled: true, allow: [], deny: [] };
  if (n.enabled) return n.deny.length ? t('sandbox.onExceptJoin', { join: n.deny.join(', ') }) : t('sandbox.onTheInternetNotPrivate');
  return n.allow.length ? t('sandbox.offExceptJoin', { join: n.allow.join(', ') }) : t('sandbox.networkOff');
}

/** when it stops by itself, in words ('' when it never does) */
export function timeoutWords(c: SandboxConfig): string {
  return [
    c.idle_timeout_minutes ? t('sandbox.stopsAfterDurationIdle', { duration: duration(c.idle_timeout_minutes * 60_000) }) : '',
    c.max_duration_minutes ? t('sandbox.atMostDuration', { duration: duration(c.max_duration_minutes * 60_000) }) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** its mounts, one a line, comments left out */
export const mountLines = (c: SandboxConfig): string[] =>
  (c.mounts ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

/** The install line for microsandbox, as New sandbox and the list give it. */
export const MSB_INSTALL = 'curl -fsSL https://install.microsandbox.dev | sh'; // i18n-ignore

/** Images that boot in a second or two, and any other (`other`: an image you name). */
export const IMAGES = [
  { value: 'alpine', image: 'alpine', title: () => t('sandbox.alpine'), line: () => t('sandbox.aShellInASecond') },
  { value: 'python', image: 'python:3.13-slim', title: () => t('sandbox.python'), line: () => t('sandbox.python313AndPip') },
  // the runtime's own name, the same in every language
  { value: 'node', image: 'node:22-alpine', title: () => 'Node.js', line: () => t('sandbox.node22AndNpmOn') },
  { value: 'ubuntu', image: 'ubuntu:24.04', title: () => t('sandbox.ubuntu'), line: () => t('sandbox.ubuntu2404WithApt') },
  { value: 'other', image: '', title: () => t('sandbox.anyImage'), line: () => t('sandbox.anyOciImageFromDocker') },
] as const;

/** The three sizes to pick from (New sandbox, and Small for the list's quick boot). */
export const SIZES = [
  { value: 'small', title: () => t('sandbox.small'), cpus: 1, memory_mib: 512, root_disk_mib: 4096 },
  { value: 'medium', title: () => t('sandbox.medium'), cpus: 2, memory_mib: 2048, root_disk_mib: 8192 },
  { value: 'large', title: () => t('sandbox.large'), cpus: 4, memory_mib: 8192, root_disk_mib: 16384 },
] as const;

/** A new sandbox's name: its image's, numbered (alpine-1, alpine-2), the first that none of `taken` has. */
export function freeName(image: string, taken: (name: string) => boolean): string {
  const base = slugify((image.split('/').pop() ?? 'sandbox').split(':')[0] || 'sandbox') || 'sandbox';
  for (let n = 1; n < 1000; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
  return `${base}-${Date.now().toString(36)}`;
}

/** "macOS arm64": where msb runs, as people name it */
export const platformWords = (s: MsbServer) =>
  s.platform ? `${s.platform === 'darwin' ? 'macOS' : s.platform} ${s.arch ?? ''}`.trim() : '';

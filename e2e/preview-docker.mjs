import { execFileSync } from 'node:child_process';
import { DIND } from '../packages/core/test/dind.ts';

// These fixtures run against an existing Core. Honor its explicit Docker host when no test override was given.
export const previewDockerHost = process.env.VIGIL_TEST_DOCKER_HOST ?? process.env.DOCKER_HOST ?? DIND;
if (!previewDockerHost.trim()) throw new Error('Choose a disposable Docker host for the preview.');

export function docker(...args) {
  return execFileSync('docker', ['-H', previewDockerHost, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

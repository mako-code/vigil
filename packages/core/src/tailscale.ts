import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { CoreConfig } from './config.ts';
import { log } from './log.ts';

export interface TailscaleStatus {
  state: 'off' | 'starting' | 'ready' | 'missing' | 'failed' | 'sidecar';
  url?: string;
}

export let tailscaleStatus: TailscaleStatus = { state: 'off' };
let serve: ChildProcess | undefined;

export function tailscaleOrigin(line: string, port: number): string | undefined {
  const match = /^https:\/\/([a-z0-9-]+\.[a-z0-9-]+\.ts\.net)(?::(\d{1,5}))?\/?$/i.exec(line.trim());
  if (!match || Number(match[2] ?? 443) !== port) return;
  return new URL(match[0]).origin;
}

interface ServeConfig {
  TCP?: Record<string, unknown>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
}

function available(json: string, port: number): boolean {
  try {
    const config: ServeConfig = JSON.parse(json);
    if (!config || Array.isArray(config) || typeof config !== 'object') return false;
    return [config, ...Object.values(config.Foreground ?? {})].every(
      (c) => !c.TCP?.[port] && !Object.entries(c.AllowFunnel ?? {}).some(([host, on]) => on && host.endsWith(':' + port)),
    );
  } catch {
    return false;
  }
}

function failed(missing = false) {
  serve = undefined;
  tailscaleStatus = { state: missing ? 'missing' : 'failed' };
  log.warn(missing ? 'Tailscale CLI not found on PATH' : 'Tailscale Serve stopped. Check tailscale status, HTTPS and the requested port.');
}

/** One foreground Serve session. Closing the CLI releases this listener without touching other Serve routes. */
export function startTailscale(config: CoreConfig) {
  const port = config.tailscale_serve;
  if (port === 'off') return;
  if (port === 'sidecar') {
    tailscaleStatus = { state: 'sidecar', url: new URL(config.public_url).origin };
    return;
  }
  tailscaleStatus = { state: 'starting' };
  // Serve reaches Core from 127.0.0.1 and names each client in X-Forwarded-For: server.ts (trustedProxies) believes it
  log.info(
    'Tailscale Serve reaches Core over loopback: loopback is a trusted proxy, and each client address is read from the X-Forwarded-For header Serve sets',
  );
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  // A listener already in use may belong to a different service, including a public Funnel.
  serve = execFile('tailscale', ['serve', 'status', '--json'], { timeout: 10_000, env }, (err, stdout) => {
    if (err || !available(stdout, port)) return failed(err?.code === 'ENOENT');
    const child = spawn('tailscale', ['serve', '--https=' + port, 'http://127.0.0.1:' + config.port], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    });
    serve = child;
    const timeout = setTimeout(() => child.kill('SIGTERM'), 60_000);
    // Keep only the announced tailnet origin. CLI setup links can contain account information.
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      const url = tailscaleOrigin(line, port);
      if (!url || child !== serve) return;
      clearTimeout(timeout);
      tailscaleStatus = { state: 'ready', url };
      log.info('Tailscale Serve is running', { url });
    });
    child.once('close', () => {
      clearTimeout(timeout);
      if (child === serve) failed();
    });
    child.once('error', () => child.kill('SIGTERM'));
  });
}

export function stopTailscale() {
  serve?.kill('SIGTERM');
}

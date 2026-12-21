/** Small helpers the fleet pages share (terminals, containers, swarm, volumes, events). */
import { ContainerIcon, LayersIcon, PackageIcon, ServerIcon } from '@/etro/ui/icons';
import type { WriteParams } from '../lib/api';
import type { Icon } from '../lib/icons';
import { containerHref } from '../lib/paths';
import { t } from '../i18n';

/** the morph key a terminal row and its page share */
export const termKey = (it: { server_id: string; agent_name: string }) => `term:${it.server_id}:${it.agent_name}`;

/** the href of a kept session's page */
export const sessionHref = (it: { server_id: string; agent_name: string }) =>
  `/terminals/session?server=${encodeURIComponent(it.server_id)}&terminal=${encodeURIComponent(it.agent_name)}`;

/** the address of a fresh shell in a container (`scope` is its server or its app), with a shell chosen or not */
export function execHref(scope: { server: string } | { app: string }, container: string, shell?: string) {
  const q = new URLSearchParams('app' in scope ? { app: scope.app } : { server: scope.server });
  q.set('container', container);
  if (shell) q.set('shell', shell);
  return `/terminals/exec?${q}`;
}

/** shells to pick from: a container's best-available shell first, a server's own default first */
export function shellOptions(container: boolean): { value: string; label: string }[] {
  return container
    ? [
        { value: 'auto', label: t('fleet.auto') },
        { value: 'bash', label: 'bash' },
        { value: 'ash', label: 'ash' },
        { value: '/bin/sh', label: 'sh' },
      ]
    : [
        { value: '', label: t('fleet.default') },
        { value: 'bash', label: 'bash' },
        { value: 'ash', label: 'ash' },
        { value: 'sh', label: 'sh' },
      ];
}

export function targetIcon(type: string): Icon {
  switch (type) {
    case 'Container':
      return ContainerIcon;
    case 'App':
      return PackageIcon;
    default:
      return ServerIcon;
  }
}

export function targetHref(it: { target: { type: string; params: Record<string, string | undefined> }; server_id: string }): string {
  const p = it.target.params;
  switch (it.target.type) {
    case 'Container':
      return containerHref(it.server_id, p.container ?? '');
    case 'App':
      return `/apps/${p.app}`;
    case 'Sandbox':
      return `/sandboxes/${p.sandbox}`;
    default:
      return `/servers/${it.server_id}`;
  }
}

/** a short word for what a target is */
export const targetWord = (type: string) =>
  type === 'Server'
    ? t('fleet.serverShell')
    : type === 'App'
      ? t('fleet.appService')
      : type === 'Container'
        ? t('terminal.container')
        : type;

/** read and write a per-viewer convenience; storage may be off */
export function remembered(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

/** a session's target and name, read back from its name on the agent (as Core names them) */
export function decodeSession(server: string, agentName: string): { name: string; target: WriteParams<'CreateTerminal'>['target'] } {
  const parts = agentName.split('~');
  if (parts[0] === 'ctr' && parts.length === 3)
    return { name: parts[2]!, target: { type: 'Container', params: { server, container: parts[1]! } } };
  if (parts[0] === 'app' && parts.length === 4)
    return { name: parts[3]!, target: { type: 'App', params: { app: parts[1]!, service: parts[2]! } } };
  if (parts[0] === 'sbx' && parts.length === 3) return { name: parts[2]!, target: { type: 'Sandbox', params: { sandbox: parts[1]! } } };
  return { name: agentName, target: { type: 'Server', params: { server } } };
}

/** the icon of what owns a container */
export const ownerIcon = (type: string): Icon => (type === 'Swarm' ? LayersIcon : PackageIcon);

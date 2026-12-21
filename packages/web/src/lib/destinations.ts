import type { ListItem } from './store';

type Destination = Pick<ListItem, 'id' | 'name' | 'state' | 'info' | 'can_attach'>;

export const mayAttach = (destination: Pick<Destination, 'can_attach'> | undefined) => destination?.can_attach === true;
export const dockerOff = (server: Pick<Destination, 'info'>) => server.info.docker === false;

/** An absent row may mean the user can see the app but not its server. */
export const isAppHostOffline = (server: Pick<Destination, 'state' | 'info'> | undefined) =>
  !!server && (server.state !== 'Ok' || dockerOff(server));

/** An explicit pick must still be available. Never move a draft to another host on refresh. */
function selected<T extends Destination>(choices: T[], pick: string) {
  if (pick) return choices.find((s) => s.id === pick) ?? choices.find((s) => s.name === pick);
  return choices.find((s) => s.state === 'Ok' || s.state === 'Healthy') ?? choices[0];
}

export function appServer<T extends Destination>(servers: T[], pick: string) {
  return selected(
    servers.filter((s) => s.state !== 'Disabled' && mayAttach(s) && !dockerOff(s)),
    pick,
  );
}

export function appSwarm<T extends Destination>(swarms: T[], pick: string) {
  const available = swarms.filter(mayAttach);
  return { available, swarm: selected(available, pick) };
}

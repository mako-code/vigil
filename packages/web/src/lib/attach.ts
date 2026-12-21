import { useState, useSyncExternalStore } from 'react';
import { useValue } from './signal';
import { mayCreate, store, useUser } from './store';
import { mayAttach } from './destinations';

function hasDestination() {
  const { Server, Swarm } = store.lists();
  return Server.some(mayAttach) || Swarm.some(mayAttach);
}

export function attachNowhere() {
  const user = store.user();
  return !!user && !user.admin && !user.super_admin && store.loaded() && !hasDestination();
}

/** The account response covers the first frame. Once the fleet arrives, follow its grants. */
export function useMayDeployApp() {
  const user = useUser();
  const loaded = useValue(store.loaded);
  const available = useSyncExternalStore(store.lists.subscribe, hasDestination);
  return mayCreate('App') && !!(user?.admin || user?.super_admin || (loaded ? available : user?.may_deploy_app));
}

/** On review an unavailable server means save only. A reconnection must never silently turn deploy back on. */
export function useDeployNow(offline: boolean, reviewing: boolean) {
  const [deploy, setDeployNow] = useState(true);
  if (offline && reviewing && deploy) setDeployNow(false);
  return { deployNow: !offline && deploy, setDeployNow };
}

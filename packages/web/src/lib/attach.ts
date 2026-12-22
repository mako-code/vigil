import { useState, useSyncExternalStore } from 'react';
import type { ResourceType } from '@vigil/shared';
import { useValue } from './signal';
import { mayCreate, store, useUser } from './store';
import { mayAttach } from './destinations';
import { makeRefusal } from './may-make';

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

/**
 * Why the signed-in person may not make a thing of this type (lib/may-make), for the page that makes it. Once they
 * could, the page stays theirs: a grant taken away meanwhile never takes what they typed (Core refuses the create).
 */
export function useMakeRefusal(type: ResourceType) {
  const user = useUser();
  const loaded = useValue(store.loaded);
  const anywhere = useSyncExternalStore(store.lists.subscribe, hasDestination);
  // someone who may connect a server can make the place an app needs: the flow's server step offers it
  const refused = makeRefusal(type, user, mayCreate('Server') || (loaded ? anywhere : undefined));
  const [begun, setBegun] = useState(false);
  if (!begun && !refused && loaded && user?.may_create) setBegun(true);
  return begun ? undefined : refused;
}

/** On review an unavailable server means save only. A reconnection must never silently turn deploy back on. */
export function useDeployNow(offline: boolean, reviewing: boolean) {
  const [deploy, setDeployNow] = useState(true);
  if (offline && reviewing && deploy) setDeployNow(false);
  return { deployNow: !offline && deploy, setDeployNow };
}

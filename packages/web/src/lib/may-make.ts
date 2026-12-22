/**
 * Why the signed-in person may not make a thing of a type, for the page that would make it: `create`, Core lets them
 * make none of that type (`/auth/me` may_create), or `attach`, they may make an app but hold Attach on no server or
 * swarm to put it on. Undefined when they may, and while it is not known yet (a sign-in's own answer does not say).
 * Pure.
 */
export interface Maker {
  admin?: boolean;
  super_admin?: boolean;
  may_create?: readonly string[];
  /** Core's answer for the first frame, before the servers are read */
  may_deploy_app?: boolean;
}

/** Whether they see every resource there is: to anyone else an empty list is what they may see, not what exists. */
export const seesAll = (user: Maker | null | undefined) => !!(user?.admin || user?.super_admin);

/** `anywhere`: whether they hold Attach somewhere, once the servers and swarms are read */
export function makeRefusal(type: string, user: Maker | null | undefined, anywhere?: boolean): 'create' | 'attach' | undefined {
  if (!user || user.admin || user.super_admin || !user.may_create) return undefined;
  if (!user.may_create.includes(type)) return 'create';
  return type === 'App' && (anywhere ?? user.may_deploy_app) === false ? 'attach' : undefined;
}

import { RESOURCE_ROUTES as SLUG, RESOURCE_TYPES, type ResourceType } from '@vigil/shared';
export { SLUG };
/** a type's list (a channel's is a tab of Alerts) */
export const listHref = (type: ResourceType) => (type === 'NotificationChannel' ? '/alerts?tab=channels' : `/${SLUG[type]}`);
export const TYPE_OF_SLUG = Object.fromEntries(Object.entries(SLUG).map(([t, s]) => [s, t])) as Record<string, ResourceType>;
/** the morph key of the sidebar's accent `+` ("Deploy an app"): AppNew's PageHeader carries it, so the button grows
 * into the page (lib/router finds the source in the shell) */
export const NEW_APP_MORPH = 'new:app';
/** whether a target's type is a resource type (not System, a user or another target) */
export const isResourceType = (it: string): it is ResourceType => (RESOURCE_TYPES as readonly string[]).includes(it);
/** the morph key a container's rows and its page share, and its page's address */
export const containerKey = (server: string, name: string) => `ctr:${server}:${name}`;
export const containerHref = (server: string, name: string) => `/containers/${server}/${encodeURIComponent(name)}`;
export const hrefOf = (type: string, id: string) =>
  type in SLUG ? `/${SLUG[type as ResourceType]}/${id}` : type === 'System' ? '/settings' : '/';

/** A pasted address can end in the middle of a percent escape. */
export function pathParam(segment: string | undefined): string | undefined {
  if (segment === undefined) return;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** The host an address typed into a repository field names (https://h/…, git@h:…, h/owner/name); owner/name is GitHub's. */
export function hostOfAddress(text: string): string {
  const t = text.trim();
  const m =
    t.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)/i) ??
    t.match(/^[^@\s/:]+@([^:\s/]+):/) ??
    t.match(/^((?:[\w-]+\.)+[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\//i);
  return m ? m[1]!.toLowerCase() : 'github.com';
}

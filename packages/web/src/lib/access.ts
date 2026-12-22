/**
 * What the person may do on the resource a page shows: its page (useResource) tells the Stage's slot its level, and
 * the shared helpers read it, so a person with only View gets read-only Settings (ConfigForm's fields disabled, the
 * code editors read-only, the save bar a quiet line) and never sees the actions they lack (ExecButton hides itself,
 * the More menu leaves out what needs more than they hold and disappears when nothing is left: who may act hides,
 * never disables), page by page without each page saying so. Off a resource page (settings, lists, the dashboard)
 * nothing is known and nothing is locked, except what a page says itself (`ReadOnly`) and the executions only an
 * admin may start: Core still checks every call.
 */
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { EXECUTIONS, type ResourceType } from '@vigil/shared';
import { signal, useValue, type Signal } from './signal';
import { store } from './store';

export interface Claim {
  /** the resource, or System for a page about Vigil itself (a settings page that says `ReadOnly`) */
  type: ResourceType | 'System';
  /** the resource's id and name (an execution's target param names either) */
  ids: string[];
  level: string | undefined;
}
/** a resource that was deleted while its page was open */
export interface Gone {
  type: ResourceType;
  id: string;
  name: string;
}
interface PageAccess {
  claim: (owner: object, c: Claim) => void;
  current: Signal<Claim | undefined>;
  /** the page's resource, once someone else deleted it while the page was open (components/DeletedNotice says so) */
  gone: Signal<Gone | undefined>;
}

export const PageAccessContext = createContext<PageAccess | undefined>(undefined);

/** One per page slot: the first resource the page reads is the one it is about. */
export function createPageAccess(): PageAccess {
  const current = signal<Claim | undefined>(undefined);
  let owner: object | undefined;
  return {
    gone: signal<Gone | undefined>(undefined),
    claim: (o, c) => {
      if (owner && owner !== o) return;
      owner = o;
      const was = current();
      if (was && was.level === c.level && was.type === c.type && was.ids.join() === c.ids.join()) return;
      current.set(c);
    },
    current,
  };
}

const NONE = signal<Claim | undefined>(undefined);
/** The page's resource and the level the person holds on it (undefined off a resource page or while it loads). */
function usePageClaim(): Claim | undefined {
  return useValue(useContext(PageAccessContext)?.current ?? NONE);
}

/** Whether the page's settings can be changed here: false only when the person is known to lack Manage. */
export function useCanChange(): boolean {
  const l = usePageClaim()?.level;
  return l === undefined || l === 'Manage';
}

/**
 * Whether the person lacks what an execution on the page's own resource needs (Operate or Manage). An execution on
 * another resource (a container on a server's page is the server's) is left to Core.
 */
export function useLacksExecute(): (name: string, params: unknown) => boolean {
  const c = usePageClaim();
  const user = useValue(store.user);
  const admin = !!(user?.admin || user?.super_admin);
  return (name, params) => {
    const l = c?.level;
    const meta = (EXECUTIONS as Record<string, { target: string; key?: string; level?: 'Manage'; admin?: boolean }>)[name];
    // what only an admin may start (Core's upgrade, its keys, its backups), wherever its button is
    if (meta?.admin && user && !admin) return true;
    if (!c || l === undefined || !meta || meta.target !== c.type || !meta.key) return false;
    const ref = (params as Record<string, unknown>)[meta.key];
    if (typeof ref !== 'string' || !c.ids.includes(ref)) return false;
    return meta.level === 'Manage' ? l !== 'Manage' : l !== 'Operate' && l !== 'Manage';
  };
}

/**
 * A page that is not about one resource saying the person may only look here (Settings › Vulnerability policy for
 * someone who is not an admin): inside it, ConfigForm's rows read as values and the save bar is a quiet line, as on a
 * resource the person holds View on.
 *   <ReadOnly when={!admin}><ConfigForm … /></ReadOnly>
 */
export function ReadOnly({ when, children }: { when: boolean; children: ReactNode }) {
  const value = useMemo<PageAccess>(
    () => ({
      claim: () => {},
      current: signal<Claim | undefined>({ type: 'System', ids: [], level: 'View' }),
      gone: signal<Gone | undefined>(undefined),
    }),
    [],
  );
  return when ? createElement(PageAccessContext.Provider, { value }, children) : children;
}

/**
 * Whether the person may read the audit log: an admin, or someone a role gives `audit.read` (Core's own rule; Core sends
 * the person's capabilities with who they are). The sidebar's Audit log place and the Dashboard ask it.
 */
export const mayReadAudit = (u: { admin?: boolean; super_admin?: boolean; capabilities?: string[] } | null | undefined): boolean =>
  !!u && (!!u.admin || !!u.super_admin || !!u.capabilities?.includes('audit.read'));

/** What a level allows: Manage holds Operate, Operate holds View. */
export const levelHolds = (have: string | undefined, need: 'View' | 'Operate' | 'Manage') =>
  need === 'View' ? have !== 'None' : need === 'Operate' ? have === 'Operate' || have === 'Manage' : have === 'Manage';

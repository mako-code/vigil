/**
 * One resource, kept current: its full record (Get<Type>), read again when Core says it changed, and its live
 * state and facts from the store. Pages use this instead of fetching themselves. Opening a resource's page
 * counts as viewing it (NoteRecentlyViewed: Core keeps what each person opened, with when). A record that Core no longer
 * has (just deleted while its page hands over to the list) keeps its last value instead of throwing. One someone else
 * deleted keeps its page too, as one to read only, so what was typed can still be copied (components/DeletedNotice).
 *
 *   const r = useResource('App', id)
 *   r.item      the list's row (from the store, there at once: draw the header from it, the morph target)
 *   r.full      the full record once read (undefined until then); r.fault why it could not be read
 *   r.gone      Core answered that it is not there or not theirs, and the list does not have it either: the page draws
 *               <NotHere of={r} /> (pages/NotFound) in place of itself
 *   r.busy      what runs on it now ({ Deploy: true }), r.save(config) a partial config saved, r.refetch()
 */
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ResourceType } from '@vigil/shared';
import type { Reads } from '@vigil/shared/api-calls';
import { secretsEpoch } from './secrets';
import { aheadAnswer, read, resourceParams, write, ApiError, type WriteParams } from './api';
import { onLive, onReconnect } from './live';
import { useBusy, useList } from './store';
import { PageAccessContext } from './access';
import { useRead } from './reads';
import { useValue } from './signal';

/** When each resource was last opened here (Core keeps the order per type, not across types). */
const SEEN_KEY = 'vigil:seen';
function seenAt(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
  } catch {
    return {};
  }
}
function markSeen(type: ResourceType, id: string) {
  try {
    const all = seenAt();
    all[`${type}:${id}`] = Date.now();
    const keep = Object.entries(all)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 200);
    localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {}
}

/** ids deleted from this window: their page hands over to the list, and says nothing of it */
export const deletedHere = new Set<string>();

export type FullResource<T extends ResourceType> = Reads[`Get${T}`]['result'];

export function useResource<T extends ResourceType>(type: T, id: string) {
  type Full = FullResource<T>;
  const get = `Get${type}` as const;
  const update = `Update${type}` as const;
  const last = useRef<Full | undefined>(undefined);
  // what this browser may see changed (secrets unlocked, locked, or the grant ran out: lib/secrets.ts): its secrets
  // come again as they are, or masked
  const epoch = useValue(secretsEpoch);
  // a fresh load asked for it ahead (routes.tsx): its first draw has it, in the window's first frame
  const [initial] = useState(() => aheadAnswer(get, resourceParams(type, id)));
  const [deleted, setDeleted] = useState(false);
  const r = useRead<Full>(
    () =>
      read(get, resourceParams(type, id)).catch((e) => {
        // gone (deleted, or no longer readable) after it was shown: keep what the page has while it leaves
        if (last.current && e instanceof ApiError && (e.status === 404 || e.status === 403)) {
          if (e.status === 404 && !deletedHere.has(last.current.id)) setDeleted(true);
          return last.current;
        }
        throw e;
      }),
    [type, id, epoch],
    { initial },
  );
  const record = r.value;
  if (record) last.current = record;
  // nothing can be done to it any more: whoever is here may look, and copy
  const full = useMemo(
    () =>
      (record && deleted ? { ...record, permission: { ...record.permission, level: 'View', specific: [] } } : record) as Full | undefined,
    [record, deleted],
  );
  const { refetch } = r;
  // Core says it changed: read again, once for a burst
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onLive((e) => {
      if (e.type !== 'resource' || e.target.type !== type || (e.target.id !== id && e.target.id !== last.current?.id)) return;
      if (e.deleted) return void (deletedHere.has(e.target.id) || !last.current || setDeleted(true));
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refetch();
      }, 200);
    });
    // what was missed while the socket was away
    const back = onReconnect(refetch);
    return () => {
      off();
      back();
      if (timer) clearTimeout(timer);
    };
  }, [type, id, refetch]);
  // viewed: once per resource the page shows, by its id (the route may name it)
  const rid = full?.id;
  useEffect(() => {
    if (!rid) return;
    markSeen(type, rid);
    write('NoteRecentlyViewed', { target: { type, id: rid } }).catch(() => {});
  }, [type, rid]);
  const list = useList(type);
  const item = useMemo(() => list.find((x) => x.id === id || x.id === rid || x.name === id), [list, id, rid]);
  // the page is about this resource: the shared helpers hide what the person's level does not allow (lib/access.ts)
  const access = useContext(PageAccessContext);
  const owner = useMemo(() => ({}), []);
  const level = r.fault ? undefined : full?.permission?.level;
  const ids = [id, ...(r.fault ? [] : [full?.id, full?.name])].filter((x): x is string => !!x);
  useEffect(() => {
    access?.claim(owner, { type, ids, level });
  }, [access, owner, type, ids.join('|'), level]);
  useEffect(() => {
    if (deleted && full) access?.gone.set({ type, id: full.id, name: full.name });
  }, [access, deleted, type, full?.id, full?.name]);
  const busy = useBusy(type, full?.id ?? id);
  /** save a partial config; answers the new record */
  const save = async (config: WriteParams<typeof update>['config']) => {
    const next = await write(update, { ...resourceParams(type, full?.id ?? id), config } as WriteParams<typeof update>);
    r.mutate((cur) => (cur ? { ...cur, ...next } : cur));
    return next;
  };
  const refused = r.fault?.kind === 'notFound' || r.fault?.kind === 'forbidden';
  return {
    full,
    fault: r.fault,
    gone: refused && !full && !item,
    loading: r.loading,
    refetch,
    mutate: r.mutate,
    item,
    busy,
    save,
    canWrite: full?.permission?.level === 'Manage',
    canExecute: ['Manage', 'Operate'].includes(full?.permission?.level ?? ''),
  };
}

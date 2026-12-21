/**
 * The commands of the page on screen: on a resource's page, that resource's actions come
 * first in the command bar (⌘K), in a group named after the page. A page hands them over while it is mounted:
 *
 *   usePageCommands([
 *     { id: 'deploy', label: t('shell.deployName', { name }), icon: <RocketIcon aria-hidden="true" />, run: deploy },
 *     …
 *   ]);
 *
 * Hand over only what the person may do now (who may act hides; a command cannot be drawn disabled with its reason):
 * the page's own buttons say why the rest is not there. A command that asks first asks in its `run` (useAsk), as the
 * page's button does. Availability or approval changes also refresh a bar that is already open.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { signal } from '../lib/signal';

export interface PageCommand {
  /** unique on the page */
  id: string;
  /** a verb phrase: "Restart shop" */
  label: string;
  icon?: ReactNode;
  hint?: ReactNode;
  keywords?: string[];
  /** A direct action instead of opening another screen or a review dialog. */
  runs?: boolean;
  /** An app deploy is offered only with a known policy and break-glass state. */
  requiresApproval?: boolean;
  run: () => void;
}

/** Keep the latest handlers, but only redraw an open list when a visible choice or its consequence changes. */
export const pageCommands = signal<{ read: () => PageCommand[] } | null>(null);

/** The page's actions, first in the command bar while the calling component is mounted. */
export function usePageCommands(commands: PageCommand[]) {
  const latest = useRef(commands);
  const read = useCallback(() => latest.current, []);
  useLayoutEffect(() => {
    const previous = latest.current;
    latest.current = commands;
    if (pageCommands()?.read !== read) return;
    const changed =
      commands.length !== previous.length ||
      commands.some((c, i) => {
        const old = previous[i]!;
        return c.id !== old.id || c.label !== old.label || c.runs !== old.runs || c.requiresApproval !== old.requiresApproval;
      });
    if (changed) pageCommands.set({ read });
  });
  useEffect(() => {
    pageCommands.set({ read });
    return () => pageCommands.set((was) => (was?.read === read ? null : was));
  }, [read]);
}

/**
 * Small parts the app's pages share, on Etro's items:
 *
 *   <Mono copy={digest}>{short(digest)}</Mono>     a value in mono; with `copy`, a press copies it
 *   <Empty icon={BoxIcon} title="…" line="…" action={…} />   a section with nothing in it yet, and what to do
 */
import type { ReactNode } from 'react';
import { toast } from '@/etro/ui/toast';
import {
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
} from '@/etro/ui/empty-state';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../lib/icons';
import { Scene, type SceneName } from './Scene';
import { t } from '../i18n';

/** A value in mono; with `copy`, pressing it copies that. */
export function Mono({ children, copy, className }: { children: ReactNode; copy?: string; className?: string }) {
  if (!copy) return <span className={cn('font-mono text-[0.95em] break-all', className)}>{children}</span>;
  return (
    <button
      type="button"
      title={t('parts.copy')}
      className={cn('cursor-copy rounded-sm font-mono text-[0.95em] break-all hover:text-mark focus-visible:focus-ring', className)}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(copy)
          .then(() => toast.success(t('parts.copied'), { timeout: 1200 }))
          .catch(() => {})
      }
    >
      {children}
    </button>
  );
}

/**
 * A place with nothing in it yet: its scene (a place's own empty state, components/Scene.tsx) or its icon, what it is, a
 * line on how it fills, and the one action.
 */
export function Empty({
  icon: Glyph,
  scene,
  title,
  line,
  action,
  className,
}: {
  icon?: Icon;
  scene?: SceneName;
  title: string;
  line: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <EmptyState className={cn('p-6 md:p-8', className)}>
      <EmptyStateHeader>
        {scene ? (
          <EmptyStateMedia>
            <Scene name={scene} />
          </EmptyStateMedia>
        ) : Glyph ? (
          <EmptyStateMedia>
            <Glyph aria-hidden="true" className="size-7 text-muted-foreground" />
          </EmptyStateMedia>
        ) : null}
        <EmptyStateTitle className="text-title">{title}</EmptyStateTitle>
        <EmptyStateDescription>{line}</EmptyStateDescription>
      </EmptyStateHeader>
      {action ? <EmptyStateActions>{action}</EmptyStateActions> : null}
    </EmptyState>
  );
}

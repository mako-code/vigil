/**
 * Small parts the app's pages share, on Etro's items:
 *
 *   <Mono copy={digest}>{short(digest)}</Mono>     a value in mono; with `copy`, a press copies it
 *   <Token>{'${{ secrets.NAME }}'}</Token>         a code token in a sentence, kept whole on its line
 *   <Empty icon={BoxIcon} title="…" line="…" action={…} />   a section with nothing in it yet, and what to do
 */
import { Fragment, type ReactNode } from 'react';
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

/**
 * a value's text with a place to break after each run of `/` or `:`: a path, an address, an image or a fingerprint
 * that wraps breaks between its parts (`https://vigil.example.com/` | `auth/ci/token`) before it breaks inside one. Not
 * after `.` or `-`: a host name or a key id stays whole where it fits
 */
function breakable(children: ReactNode): ReactNode {
  if (typeof children !== 'string') return children;
  const parts = children.split(/(?<=[/:])(?![/:])/);
  return parts.length < 2
    ? children
    : parts.map((p, i) => (
        <Fragment key={i}>
          {i ? <wbr /> : null}
          {p}
        </Fragment>
      ));
}

/**
 * A value in mono; with `copy`, pressing it copies that. It is its line's size (a Mono inside a mono line or another
 * Mono stays that size), and when it wraps, each line starts at the text's edge. It breaks only between its parts (after
 * a separator) and at spaces; inside a part only when that part alone is wider than the line (a digest on a phone).
 */
export function Mono({ children, copy, className }: { children: ReactNode; copy?: string; className?: string }) {
  if (!copy) return <span className={cn('font-mono wrap-break-word', className)}>{breakable(children)}</span>;
  return (
    <button
      type="button"
      title={t('parts.copy')}
      className={cn('cursor-copy rounded-sm text-start font-mono wrap-break-word hover:text-mark focus-visible:focus-ring', className)}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(copy)
          .then(() => toast.success(t('parts.copied'), { timeout: 1200 }))
          .catch(() => {})
      }
    >
      {breakable(children)}
    </button>
  );
}

/**
 * A code token in a sentence (`${{ secrets.NAME }}`, `RUN --mount=type=secret,id=NPM_TOKEN`, a command): one piece that
 * moves to the next line whole rather than splitting at a dash or a brace, and wraps inside itself (at its spaces first)
 * only when it alone is wider than the line. A message gives it as a tag: `<code>…</code>`, rendered with
 * `code: (inner) => <Token>{inner}</Token>` in `<Msg values>`.
 */
export function Token({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn('inline-block max-w-full font-mono wrap-break-word', className)}>{children}</code>;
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

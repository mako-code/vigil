/**
 * A tab's sections named in a row at its top, each a press away: an app's Settings, a server's Docker tab (Images,
 * Networks, Volumes). A section is any element on the same page marked `data-section="<id>"`. `?at=<id>` in the address
 * lands on that section when the tab opens, so a link from elsewhere can point into a tab; a tab with sections and no
 * index lands the same way with `<SectionLanding />`.
 *
 *   <SectionIndex label="Settings sections" items={[{ id: 'where', label: 'Where it runs' }, …]} />
 *   <div data-section="where">…</div>
 */
import { useEffect, useRef } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { prefersReducedMotion, query, setQuery, useQuery } from '../lib/router';

const find = (from: HTMLElement, id: string) =>
  (from.closest('[data-page-kind]') ?? document).querySelector<HTMLElement>(`[data-section="${CSS.escape(id)}"]`);
const jump = (from: HTMLElement, id: string, smooth: boolean) =>
  find(from, id)?.scrollIntoView({ block: 'start', behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' });
/** the section `?at=` names, once the tab has drawn */
const land = (from: HTMLElement | null) => {
  const at = query().get('at');
  if (from && at) requestAnimationFrame(() => jump(from, at, false));
};

export function SectionIndex({ label, items, className }: { label: string; items: { id: string; label: string }[]; className?: string }) {
  const nav = useRef<HTMLElement>(null);
  const q = useQuery();
  useEffect(() => {
    land(nav.current);
  }, []);
  return (
    <nav ref={nav} aria-label={label} className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {items.map((x) => (
        <a
          key={x.id}
          href={`?${new URLSearchParams({ ...Object.fromEntries(q), at: x.id })}`}
          aria-current={q.get('at') === x.id ? 'location' : undefined}
          className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }), 'text-muted-foreground aria-[current=location]:text-foreground')}
          onClick={(e) => {
            e.preventDefault();
            setQuery({ at: x.id });
            if (nav.current) jump(nav.current, x.id, true);
          }}
        >
          {x.label}
        </a>
      ))}
    </nav>
  );
}

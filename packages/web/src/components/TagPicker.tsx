/**
 * Tags as chips in their own colours.
 *
 *   TagPicker   choose a resource's tags: every tag is a chip that takes the lavender edge and writes its check in when
 *               chosen; a new one is typed at the end (Enter makes it in Core and chooses it)
 *   TagFilter   the same chips over a list: the chosen ones narrow it (every chosen tag must be on a row), with a quiet
 *               Clear; drawn only when some tag is in use
 */
import { useEffect, useMemo, useState } from 'react';
import { toast } from '@/etro/ui/toast';
import { Button } from '@/etro/ui/button';
import { Input } from '@/etro/ui/input';
import { CheckIcon, TagIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, ApiError } from '../lib/api';
import { store } from '../lib/store';
import { useValue } from '../lib/signal';
import { tagColor } from '../lib/tags';
import { t } from '../i18n';

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export const refreshTags = () => read('ListTags').then((it) => store.tags.set(it ?? []));

function TagChip({ tag, selected, onToggle, size = 'sm' }: { tag: Tag; selected: boolean; onToggle: () => void; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-tag={tag.name}
      onClick={onToggle}
      className={cn(
        'etro-press inline-flex items-center gap-1.5 rounded-md border px-2 text-ui outline-none focus-visible:focus-ring [--etro-press-scale:0.96]',
        'transition-[border-color,background-color] duration-(--etro-dur-fade) ease-out disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-7' : 'h-8',
        selected ? 'border-mark bg-mark-wash text-foreground' : 'border-input bg-card text-foreground hover:border-mark-edge',
      )}
    >
      {selected ? (
        <CheckIcon aria-hidden="true" className="size-3.5 text-mark" />
      ) : (
        <i aria-hidden="true" className="size-2 rounded-full" style={{ background: tagColor(tag.color) }} />
      )}
      {tag.name}
    </button>
  );
}

export function TagPicker(p: { value: string[]; onChange: (ids: string[]) => void; label?: string; create?: boolean }) {
  const tags = useValue(store.tags);
  const [draft, setDraft] = useState('');
  const [making, setMaking] = useState(false);
  // tags come and go elsewhere: read them again whenever a picker opens
  useEffect(() => {
    void refreshTags().catch(() => {});
  }, []);
  const toggle = (id: string) => p.onChange(p.value.includes(id) ? p.value.filter((x) => x !== id) : [...p.value, id]);
  const make = async () => {
    const name = draft.trim();
    if (!name || making) return;
    const have = store.tags().find((it) => it.name.toLowerCase() === name.toLowerCase());
    if (have) {
      if (!p.value.includes(have.id)) p.onChange([...p.value, have.id]);
      setDraft('');
      return;
    }
    setMaking(true);
    try {
      const it = await write('CreateTag', { name });
      await refreshTags();
      p.onChange([...p.value, it.id]);
      setDraft('');
    } catch (e) {
      toast.error(t('parts.couldNotMakeName', { name }), { description: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setMaking(false);
    }
  };
  return (
    <div role="group" aria-label={p.label ?? t('parts.tags')} className="grid gap-2">
      {p.label ? <span className="text-ui font-medium text-foreground">{p.label}</span> : null}
      <div className="flex flex-wrap gap-1.5">
        {tags.map((it) => (
          <TagChip key={it.id} tag={it} selected={p.value.includes(it.id)} onToggle={() => toggle(it.id)} />
        ))}
        {!tags.length && p.create === false ? <span className="text-ui text-muted-foreground">{t('parts.noTagsYetMakeThem')}</span> : null}
      </div>
      {p.create !== false ? (
        <div className="relative max-w-64">
          <TagIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            size="sm"
            aria-label={t('parts.newTag')}
            value={draft}
            onValueChange={(v) => setDraft(String(v))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void make();
            }}
            placeholder={tags.length ? t('parts.newTagThenEnter') : t('parts.nameAFirstTagThen')}
            maxLength={40}
            disabled={making}
            className="pl-7"
          />
        </div>
      ) : null}
    </div>
  );
}

/** The tags in use on `items`, as filter chips. `value` holds tag ids. */
export function TagFilter(p: { items: { tags: string[] }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const tags = useValue(store.tags);
  const used = useMemo(() => {
    const ids = new Set(p.items.flatMap((r) => r.tags));
    for (const id of p.value) ids.add(id);
    return tags.filter((it) => ids.has(it.id));
  }, [p.items, p.value, tags]);
  const toggle = (id: string) => p.onChange(p.value.includes(id) ? p.value.filter((x) => x !== id) : [...p.value, id]);
  if (!used.length) return null;
  return (
    <div role="group" aria-label={t('parts.showOnlyWhatHasA')} className="flex flex-wrap items-center gap-1.5">
      {/* what the chips do, said beside them (a lone chip with a dot reads as a status) */}
      <span className="text-ui text-muted-foreground">{t('parts.tags')}</span>
      {used.map((it) => (
        <TagChip key={it.id} tag={it} size="md" selected={p.value.includes(it.id)} onToggle={() => toggle(it.id)} />
      ))}
      {p.value.length ? (
        <Button variant="ghost" size="xs" onClick={() => p.onChange([])}>
          {t('parts.clear')}
        </Button>
      ) : null}
    </div>
  );
}

/** Tag ids from the address: `tags=a,b`. */
export function tagsOf(q: URLSearchParams): string[] {
  return [...new Set(q.get('tags')?.split(',').filter(Boolean) ?? [])];
}

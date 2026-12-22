/**
 * Settings › Tags: names and colours to group and filter resources by, as a table in a card; a tag's dot is its colour
 * (a press opens the swatches) and its row says where it is used. A tag has no page: a press opens it under its row
 * (its name, edited in place, and colour, what it is on, the onboarding keys that give it to new servers; Show its
 * resources and Delete, asked first, at its end). Then what to do first on an install with none, how much of each kind
 * is tagged, and the latest changes to tags.
 */
import { useMemo, useState } from 'react';
import { RESOURCE_TYPES, TAG_COLORS, type ResourceType, type TagColor } from '@vigil/shared';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { InlineEdit } from '@/etro/ui/inline-edit';
import { Input } from '@/etro/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/etro/ui/popover';
import { Progress } from '@/etro/ui/progress';
import { toast } from '@/etro/ui/toast';
import { SwatchPicker, type Swatch } from '@/etro/ui/swatch-picker';
import { FilterIcon, KeyRoundIcon, PlusIcon, TagIcon, TrashIcon } from '@/etro/ui/icons';
import { read, write, ApiError } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { kindCount, kindNames } from '../../lib/kinds';
import { hrefOf, SLUG } from '../../lib/paths';
import { tagColor } from '../../lib/tags';
import { TYPE_ICON } from '../../lib/icons';
import { A } from '../../lib/router';
import { Section } from '../../components/page';
import { useAsk } from '../../components/AskFirst';
import { refreshTags, type Tag } from '../../components/TagPicker';
import { Why } from '../../components/why';
import { act, Chip, ItemTable, LatestChanges, LinkChips, NameCell, SettingsPage, Tile, useAdmin, useChoice, type Opened } from './kit';
import { t } from '../../i18n';

/** the tag colours as swatches, each named in the person's language */
const swatches = (): Swatch[] => TAG_COLORS.map((c) => ({ value: c, name: t('settings.tagColourName', { c }), color: tagColor(c) }));
const asColor = (v: string): TagColor => ((TAG_COLORS as readonly string[]).includes(v) ? (v as TagColor) : 'Slate');

type Carrier = { type: ResourceType; id: string; name: string };

export function TagsPage() {
  const admin = useAdmin();
  const tags = useValue(store.tags) as Tag[];
  const lists = useValue(store.lists);
  const choice = useChoice();
  const { ask, Asking } = useAsk();
  const [making, setMaking] = useState(false);
  // the onboarding keys that give a tag to new servers: only admins read them
  const keys = useRead(() => read('ListOnboardingKeys'), admin ? [] : null, { fallback: [] });

  /** where each tag is: the resources carrying it, every kind */
  const on = useMemo(() => {
    const m = new Map<string, Carrier[]>();
    for (const type of RESOURCE_TYPES)
      for (const r of lists[type]) for (const id of r.tags) m.set(id, [...(m.get(id) ?? []), { type, id: r.id, name: r.name }]);
    return m;
  }, [lists]);
  const uses = (id: string) => on.get(id)?.length ?? 0;
  const allUses = [...on.values()].reduce((n, x) => n + x.length, 0);
  const where = (id: string) => {
    const by = new Map<ResourceType, number>();
    for (const r of on.get(id) ?? []) by.set(r.type, (by.get(r.type) ?? 0) + 1);
    return [...by.entries()].map(([type, n]) => kindCount(type, n)).join(', ');
  };
  // how much of each kind carries any tag
  const kinds = RESOURCE_TYPES.map((type) => {
    const all = lists[type].filter((r) => !r.template);
    return { type, all: all.length, tagged: all.filter((r) => r.tags.length).length };
  }).filter((k) => k.all > 0);
  const total = kinds.reduce((n, k) => n + k.all, 0);
  const tagged = kinds.reduce((n, k) => n + k.tagged, 0);

  const setColor = async (id: string, color: TagColor) => {
    store.tags.set(tags.map((it) => (it.id === id ? { ...it, color } : it)));
    await act(() => write('UpdateTagColor', { tag: id, color }));
    void refreshTags().catch(() => {});
  };
  const rename = async (id: string, name: string) => {
    if (!name.trim()) return;
    try {
      await write('RenameTag', { tag: id, name: name.trim() });
    } finally {
      void refreshTags().catch(() => {});
    }
  };
  const drop = async (it: Tag) => {
    const n = uses(it.id);
    const ok = await ask({
      title: t('settings.deleteTheTagName', { name: it.name }),
      body: n ? t('settings.itComesOffUsesOther', { uses: n }) : t('settings.nothingUsesIt'),
      confirm: t('settings.deleteTag'),
      cancel: t('settings.keepTheTag'),
      danger: true,
    });
    if (!ok) return;
    choice.choose(null);
    await act(() => write('DeleteTag', { tag: it.id }), t('settings.deletedName', { name: it.name }));
    void refreshTags().catch(() => {});
    void store.refreshAll();
  };

  /** what a tag shows under its row */
  const opened = (it: Tag): Opened => {
    const here = on.get(it.id) ?? [];
    const giving = (keys.value ?? []).filter((k) => (k.tags ?? []).includes(it.id));
    const first = here[0];
    return {
      label: t('settings.theTagName', { name: it.name }),
      facts: [
        [
          t('settings.name'),
          <InlineEdit
            label={t('settings.nameOfName', { name: it.name })}
            value={it.name}
            size="sm"
            className="-ms-2"
            validate={(v) => (v.trim() ? null : t('settings.aTagNeedsAName'))}
            onValueCommit={(v) => rename(it.id, v)}
          />,
        ],
        [
          t('settings.colour'),
          <SwatchPicker
            label={t('settings.colourOfName', { name: it.name })}
            swatches={swatches()}
            value={asColor(it.color)}
            onValueChange={(v) => void setColor(it.id, asColor(v))}
          />,
        ],
        [
          t('settings.tagIsOn'),
          here.length ? (
            <LinkChips
              label={t('settings.whatNameIsOn', { name: it.name })}
              items={here
                .slice(0, 16)
                .map((r) => ({ key: `${r.type}:${r.id}`, href: hrefOf(r.type, r.id), icon: TYPE_ICON[r.type], name: r.name }))}
            />
          ) : (
            t('settings.nothingYetAddItFrom')
          ),
        ],
        ...(admin
          ? ([
              [
                t('settings.givenToNewServersBy'),
                giving.length ? (
                  <LinkChips
                    label={t('settings.onboardingKeysThatGiveName', { name: it.name })}
                    items={giving.map((k) => ({ key: k.id, href: `/settings/onboarding?item=${k.id}`, icon: KeyRoundIcon, name: k.name }))}
                  />
                ) : (
                  t('settings.noOnboardingKeyAServer')
                ),
              ],
            ] as Opened['facts'])
          : []),
      ],
      actions: (
        <>
          {first ? (
            <A href={`/${SLUG[first.type]}?tags=${it.id}`} morph={false} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              <FilterIcon aria-hidden="true" />
              {t('settings.showItsTolowercase', { type: first.type })}
            </A>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => void drop(it)}>
            <TrashIcon aria-hidden="true" />
            {t('settings.delete')}
          </Button>
        </>
      ),
    };
  };

  return (
    <SettingsPage
      title={t('settings.tags')}
      chips={
        <>
          <Chip tone="quiet">{t('count.tag', { n: tags.length })}</Chip>
          <Chip tone="quiet">{t('count.use', { n: allUses })}</Chip>
        </>
      }
      description={t('settings.namesAndColoursToGroup')}
      actions={
        <Button onClick={() => setMaking(true)}>
          <PlusIcon aria-hidden="true" />
          {t('settings.newTag')}
        </Button>
      }
    >
      <ItemTable<Tag>
        label={t('settings.tags')}
        columns={[{ label: t('settings.colTag') }, { label: t('settings.colour'), wide: true }, { label: t('settings.colUsedOn') }]}
        rows={tags}
        keyOf={(it) => it.id}
        choice={choice}
        opened={opened}
        empty={t('settings.noTagsYet')}
        cells={(it, open) => [
          <NameCell
            lead={<TagDot tag={it} onPick={(c) => void setColor(it.id, c)} />}
            name={it.name}
            open={open}
            onOpen={() => choice.toggle(it.id)}
          />,
          t('settings.tagColourName', { c: it.color }),
          uses(it.id) ? <span className="text-foreground">{where(it.id)}</span> : t('settings.notUsedYet'),
        ]}
      />
      {!tags.length ? (
        <Section title={t('settings.next')} flush>
          <Button
            type="button"
            onClick={() => setMaking(true)}
            variant="ghost"
            className="h-auto w-full min-w-0 justify-start gap-3 rounded-none px-4 py-3 text-left text-ui font-normal whitespace-normal"
          >
            <Tile icon={TagIcon} tone="mark" />
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium text-foreground">{t('settings.makeATag')}</span>
              <span className="text-meta text-muted-foreground">{t('settings.productionStagingEdgeAName')}</span>
            </span>
          </Button>
        </Section>
      ) : null}
      {kinds.length ? (
        <ItemTable
          label={t('settings.taggedByKind')}
          title={t('settings.taggedByKind')}
          facts={t('settings.taggedOfT', { tagged, t: t('count.resource', { n: total }) })}
          columns={[{ label: t('settings.colKind') }, { label: t('settings.colTagged'), num: true }, { label: '', wide: true }]}
          rows={kinds}
          keyOf={(k) => k.type}
          // on a phone the bar column is gone: the name takes every width the count leaves it ("Benachrichtigungskanäle"
          // whole), and is cut only when even that is too narrow
          className="max-sm:[&_tbody_td:first-child]:w-full max-sm:[&_tbody_td:nth-child(2)]:whitespace-nowrap"
          cells={(k) => [
            <A href={`/${SLUG[k.type]}`} morph={false} className="rounded-sm outline-none hover:underline focus-visible:focus-ring">
              <NameCell lead={<Tile icon={TYPE_ICON[k.type]} size="sm" tone={k.tagged ? 'mark' : undefined} />} name={kindNames(k.type)} />
            </A>,
            t('settings.nOfM', { n: k.tagged, m: k.all }),
            <Progress
              value={k.all ? Math.round((k.tagged / k.all) * 100) : 0}
              aria-label={t('settings.taggedOfAllTagged', { tagged: k.tagged, all: k.all })}
              className="min-w-32"
            />,
          ]}
        />
      ) : null}
      <LatestChanges title={t('settings.latestChangesToTags')} match={{ has: ['Tag'] }} />
      <NewTag open={making} onClose={() => setMaking(false)} />
      <Asking />
    </SettingsPage>
  );
}

/** A tag's dot: its colour, a press opens the swatches beside it. */
function TagDot({ tag, onPick }: { tag: Tag; onPick: (c: TagColor) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            aria-label={t('settings.colourOfNameColor', { name: tag.name, color: t('settings.tagColourName', { c: tag.color }) })}
            title={t('settings.changeItsColour')}
            variant="ghost"
            size="icon"
            className="size-8 bg-muted"
          />
        }
      >
        <i aria-hidden="true" className="size-3 rounded-full" style={{ background: tagColor(tag.color) }} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[min(26rem,calc(100vw-2rem))]">
        <SwatchPicker
          label={t('settings.tagColour')}
          swatches={swatches()}
          value={asColor(tag.color)}
          onValueChange={(v) => {
            setOpen(false);
            onPick(asColor(v));
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A new tag: its name and colour. */
function NewTag({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<TagColor>('Blue');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const make = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await write('CreateTag', { name: name.trim(), color });
      toast.success(t('settings.madeName', { name: name.trim() }), { timeout: 1600 });
      setName('');
      void refreshTags().catch(() => {});
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.newTag')}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void make();
          }}
        >
          <Field invalid={!!error}>
            <FieldLabel>{t('settings.name')}</FieldLabel>
            <Input value={name} onValueChange={(v) => setName(String(v))} placeholder={t('settings.production')} autoFocus />
            {error ? <FieldError match>{error}</FieldError> : null}
          </Field>
          <SwatchPicker label={t('settings.colour')} swatches={swatches()} value={color} onValueChange={(v) => setColor(asColor(v))} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('settings.cancel')}
            </Button>
            <Why why={name.trim() ? undefined : t('settings.aTagNeedsAName')}>
              <Button type="submit" working={busy}>
                {t('settings.makeTag')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

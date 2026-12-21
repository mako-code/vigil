/**
 * Settings › Template sources (admins): addresses of JSON documents in Vigil's template format, each a list of app
 * templates that Deploy an app offers under the source's host. The sources as a table in a card; a source has no page:
 * a press opens it under its row (its address, its last read, what was left out, its templates; Read it again and
 * Remove, asked first, at its end). A new one is added from a dialog; the format is in the docs (the header links it).
 * Core reads one when it is added, once a day, and on Read it again (https to a public address only, 2 MiB at most).
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { toast } from '@/etro/ui/toast';
import { PlusIcon, RefreshIcon, TemplateIcon, TrashIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write, ApiError } from '../../lib/api';
import { ago, dateTime } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import { Mono } from '../../components/app-parts';
import { Why } from '../../components/why';
import { act, AdminOnly, Chip, ItemTable, NameCell, SettingsPage, Tile, useChoice, useSettingsFact, type Opened } from './kit';
import { Msg, t } from '../../i18n';

type Source = ReadResult<'ListTemplateSources'>[number];

export function TemplateSourcesPage() {
  return (
    <AdminOnly title={t('settings.templateSources')}>
      <Sources />
    </AdminOnly>
  );
}

function Sources() {
  const sources = useRead(() => read('ListTemplateSources'), [], { fallback: [] });
  const all = sources.value ?? [];
  useSettingsFact('templates', sources.fault ? undefined : sources.value?.length);
  const choice = useChoice();
  const { ask, Asking } = useAsk();
  const [adding, setAdding] = useState(false);
  const total = all.reduce((n, s) => n + s.templates, 0);

  const remove = async (s: Source) => {
    const ok = await ask({
      title: t('settings.removeName', { name: s.name ?? s.host }),
      body: t('settings.itsTemplatesOtherTemplatesLeave', { templates: s.templates }),
      confirm: t('settings.removeSource'),
      cancel: t('settings.keepTheSource'),
      danger: true,
    });
    if (!ok) return;
    choice.choose(null);
    await act(() => write('RemoveTemplateSource', { id: s.id }), t('settings.removedHost', { host: s.host }));
    sources.refetch();
  };

  const opened = (s: Source): Opened => ({
    label: t('settings.theSourceName', { name: s.name ?? s.host }),
    facts: [
      [t('settings.address'), <Mono copy={s.url}>{s.url}</Mono>],
      [t('settings.shownUnder'), s.host],
      [t('settings.addedBy'), s.added_by || '—'],
      [
        t('settings.lastRead'),
        s.fetched_at
          ? t('settings.datetimeAgoAgainOnceA', { dateTime: dateTime(s.fetched_at), ago: ago(s.fetched_at) })
          : t('settings.notYet'),
      ],
      ...(s.error ? ([[t('settings.whyItFailed'), <span className="text-destructive-text">{s.error}</span>]] as Opened['facts']) : []),
      ...(s.skipped?.count
        ? ([[t('settings.leftOut'), <span className="text-warning-text">{s.skipped.reasons.join('; ')}</span>]] as Opened['facts'])
        : []),
      [
        t('settings.itsTemplates'),
        s.names.length
          ? `${s.names.slice(0, 24).join(', ')}${s.names.length > 24 ? ' ' + t('settings.andNMore', { n: s.names.length - 24 }) : ''}`
          : s.error
            ? t('settings.noneItCouldNotBe')
            : t('settings.noneInIt'),
      ],
    ],
    actions: (
      <>
        <ReadAgain s={s} onRead={(next) => sources.mutate((xs) => (xs ?? []).map((x) => (x.id === s.id ? next : x)))} />
        <Button variant="ghost" size="sm" onClick={() => void remove(s)}>
          <TrashIcon aria-hidden="true" />
          {t('settings.remove')}
        </Button>
      </>
    ),
  });

  return (
    <SettingsPage
      title={t('settings.templateSources')}
      description={
        <span>
          <Msg
            k="settings.listsOfAppTemplatesFrom"
            values={{
              a: (inner) => (
                <a
                  href="/docs/deploying/templates#template-sources"
                  target="_blank"
                  rel="noopener"
                  className="text-mark underline-offset-2 hover:underline"
                >
                  {inner}
                </a>
              ),
            }}
          />
        </span>
      }
      actions={
        <Button onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden="true" />
          {t('settings.newSource')}
        </Button>
      }
    >
      <ItemTable<Source>
        label={t('settings.sources')}
        title={t('settings.sources')}
        facts={
          sources.value && !sources.fault
            ? all.length
              ? `${t('count.source', { n: all.length })}, ${t('count.template', { n: total })}`
              : t('settings.noneYet2')
            : undefined
        }
        columns={[
          { label: t('settings.colSource') },
          { label: t('settings.colTemplates'), num: true },
          { label: t('settings.lastRead'), wide: true },
        ]}
        rows={all}
        keyOf={(s) => s.id}
        of={sources}
        choice={choice}
        opened={opened}
        empty={
          sources.loading && !sources.value ? (
            t('settings.readingSources')
          ) : (
            <span className="grid gap-0.5">
              <span className="font-medium text-foreground">{t('settings.addTheFirstSource')}</span>
              <span>{t('settings.anHttpsAddressOfA')}</span>
            </span>
          )
        }
        cells={(s, open) => [
          <NameCell
            lead={<Tile icon={TemplateIcon} tone={s.error ? 'fail' : s.skipped?.count ? 'warn' : 'mark'} />}
            name={s.name ?? s.host}
            sub={s.host}
            mono
            open={open}
            onOpen={() => choice.toggle(s.id)}
            beside={
              s.error ? (
                <Chip tone="fail">{t('settings.readFailed')}</Chip>
              ) : s.skipped?.count ? (
                <Chip tone="warn">{t('settings.nLeftOut', { n: s.skipped.count })}</Chip>
              ) : null
            }
          />,
          s.templates,
          s.fetched_at ? ago(s.fetched_at) : t('settings.notYet'),
        ]}
      />
      <AddSource
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(made) => {
          setAdding(false);
          sources.refetch();
          if (made?.id) choice.choose(made.id);
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

/** Read a source again now: its row takes what Core read; a source that could not be read says why there. */
function ReadAgain({ s, onRead }: { s: Source; onRead: (next: Source) => void }) {
  const work = useWork();
  const again = async () => {
    const r = await work.run(async () => {
      const next = await write('RefreshTemplateSource', { id: s.id });
      onRead(next);
      if (!next.ok) throw new Error(next.error ?? t('settings.notRead'));
    });
    if (!r.ok) toast.error(t('settings.notRead'), { description: r.error instanceof Error ? r.error.message : String(r.error) });
  };
  return (
    <Button variant="outline" size="sm" working={work.working} seal={work.seal} onClick={() => void again()}>
      <RefreshIcon aria-hidden="true" />
      {work.working
        ? t('work.reading')
        : work.status === 'done'
          ? t('parts.upToDate')
          : work.status === 'failed'
            ? t('settings.notRead')
            : t('settings.readItAgain')}
    </Button>
  );
}

/** A new source: its https address; Core reads it at once and says why when it cannot. */
function AddSource({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (made: Source | undefined) => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const work = useWork();
  const close = () => {
    setError('');
    onClose();
  };
  const add = async () => {
    if (!url.trim() || work.working) return;
    setError('');
    const r = await work.run(() => write('AddTemplateSource', { url: url.trim() }));
    if (!r.ok) {
      setError(r.error instanceof ApiError ? r.error.message : String(r.error));
      return;
    }
    setUrl('');
    toast.success(t('settings.theSourceWasAdded'), { timeout: 1600 });
    onAdded(r.value);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.newSource')}</DialogTitle>
          <DialogDescription>{t('settings.httpsToAPublicAddress')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field invalid={!!error}>
            <FieldLabel>{t('settings.address')}</FieldLabel>
            <Input
              value={url}
              onValueChange={(v) => {
                setUrl(String(v));
                setError('');
              }}
              placeholder="https://example.com/vigil-templates.json" // i18n-ignore: an address as typed
              className="font-mono"
              spellCheck={false}
              autoFocus
            />
            {error ? <FieldError match>{error}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {t('settings.cancel')}
            </Button>
            <Why why={url.trim() ? undefined : t('settings.typeItsAddressFirst')}>
              <Button type="submit" working={work.working} seal={work.seal}>
                <PlusIcon aria-hidden="true" />
                {work.working ? t('settings.readingTheSource') : t('settings.addSource')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

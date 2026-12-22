/**
 * A blueprint's files beside what they declare:
 *   written here   vigil.yaml in the editor, Save and check (WriteBlueprintFile: saved, then the plan read again)
 *   git or Core    its files as Core reads them (GetBlueprintFiles; the ones it could not read with why), the chosen one
 *                  in the editor; Edit and commit (git) or Edit then Write the file (Core's host), with the conflict bar
 *                  when the file changes under the edit (a push, another person)
 * and, beside them, what they declare: each kind with its count, and where the format is written down.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { AlertCircleIcon, FileTextIcon, PencilIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, type WriteParams } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { mayLeave } from '../../lib/drafts';
import { useCanChange } from '../../lib/access';
import { Columns, Section } from '../../components/page';
import { Empty, Token } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { failedWhy } from '../../components/run';
import { CodeEditor } from '../../components/CodeEditor';
import { SaveBar, useDraft } from '../../components/ConfigForm';
import { declares, FORMAT, lineCount, sourceOf, type BlueprintConfig, type Plan } from './model';
import { Msg, t } from '../../i18n';

/**
 * Write a file: Core answers with its run, and a commit whose push failed is a run that failed, not a refusal. Said as
 * one here, so the save bar keeps the edit and says why.
 */
async function writeFile(params: WriteParams<'WriteBlueprintFile'>) {
  const u = await write('WriteBlueprintFile', params);
  if (u && u.success === false) throw new Error(failedWhy(u));
}

/** A file card's title: its icon and name, its quiet facts beside them. */
function FileTitle({ name, facts }: { name: string; facts?: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
      <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-mono">{name}</span>
      {facts ? <span className="text-ui font-normal text-muted-foreground">{facts}</span> : null}
    </span>
  );
}

/** What the files declare: only the kinds they have, each with its count beside its key; then where the format is. */
function Declares({ text }: { text: string }) {
  const kinds = declares(text);
  const total = kinds.reduce((n, [, x]) => n + x, 0);
  const what = Object.fromEntries(FORMAT());
  return (
    <Section
      title={
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          {t('blueprint.whatItDeclares')}
          <span className="text-ui font-normal text-muted-foreground">
            {kinds.length ? t('count.entry', { n: total }) : t('blueprint.nothingYet2')}
          </span>
        </span>
      }
      flush
    >
      {kinds.length ? (
        <ul className="grid divide-y divide-border border-b border-border">
          {kinds.map(([k, n]) => (
            <li key={k} className="grid min-w-0 gap-0.5 px-5 py-2.5 text-ui">
              <span className="flex items-baseline gap-2">
                <code className="font-mono text-foreground">kind: {k}</code>
                <span className="text-muted-foreground tabular-nums">{n}</span>
              </span>
              <span className="text-meta text-muted-foreground">{what[k]}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="px-5 py-3 text-meta text-muted-foreground">
        <Msg
          k="blueprint.canDeclareSchema"
          values={{
            kinds: FORMAT()
              .map(([k]) => k)
              .join(', '),
            code: (inner) => <Token className="text-foreground">{inner}</Token>,
            link: (inner) => (
              <a href="/schema/vigil.json" target="_blank" rel="noopener" className="text-foreground underline underline-offset-4">
                {inner}
              </a>
            ),
          }}
        />
      </p>
    </Section>
  );
}

/** Written here: vigil.yaml at the column's width, Save and check under it. */
function Written({ id, c, onSaved }: { id: string; c: BlueprintConfig; onSaved: () => void }) {
  const canChange = useCanChange();
  const d = useDraft({ file_contents: c.file_contents ?? '' });
  const text = d.draft.file_contents ?? '';
  const save = async () => {
    await writeFile({ blueprint: id, contents: text });
    onSaved();
  };
  return (
    <Columns
      main={
        <Section
          title={
            <FileTitle
              name="vigil.yaml"
              facts={
                <>
                  {t('count.line', { n: lineCount(text) })} {t('blueprint.writtenHereSavingChecksThe')}
                  {d.dirty ? <span className="text-foreground"> {t('blueprint.changedNotSaved')}</span> : null}
                </>
              }
            />
          }
        >
          <CodeEditor
            readOnly={!canChange}
            label={t('blueprint.resourcesYaml')}
            lang="yaml"
            value={text}
            onChange={(v) => d.set('file_contents', v)}
            minHeight={420}
            placeholder={t('blueprint.yamlPlaceholder')}
          />
          <SaveBar dirty={d.dirty} count={1} onReset={d.reset} conflict={d.conflictBar} onSave={save} label={t('blueprint.saveAndCheck')} />
        </Section>
      }
      side={<Declares text={text} />}
    />
  );
}

/** From a git repo or Core's host: its files (one chosen), the chosen one at the column's width, editable. */
function Fetched({ id, src, plan, onSaved }: { id: string; src: 'git' | 'host'; plan: Plan; onSaved: () => void }) {
  const canChange = useCanChange();
  const r = useRead(() => read('GetBlueprintFiles', { blueprint: id }), [id, plan.pending_commit ?? '']);
  const [chosen, setChosen] = useState(0);
  // the text being edited, and the file as it was when the edit began: read again changed while editing is a conflict
  const [editing, setEditing] = useState<string | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const startEdit = (contents: string) => {
    setBase(contents);
    setEditing(contents);
  };
  const stopEdit = () => {
    setBase(null);
    setEditing(null);
  };
  const files = r.value?.files ?? [];
  const errors = r.value?.errors ?? [];
  if (r.fault && !r.value) return <FaultNotice of={r} />;
  if (!files.length && !errors.length)
    return (
      <Empty
        icon={FileTextIcon}
        title={r.loading ? t('blueprint.readingItsFiles') : t('blueprint.noFilesYet')}
        line={
          r.loading
            ? t('blueprint.fromTheRepoOrThe')
            : src === 'git'
              ? t('blueprint.nothingFetchedYetCheckNow')
              : t('blueprint.noSyncFilesAtThese')
        }
        className="rounded-xl border border-border bg-card"
      />
    );
  const f = files[chosen] ?? files[0];
  const conflict =
    f && editing !== null && base !== null && base !== f.contents && editing !== f.contents
      ? { keep: () => setBase(f.contents), take: () => startEdit(f.contents) }
      : undefined;
  return (
    <Columns
      main={
        <>
          {files.length > 1 || errors.length ? (
            <Section
              title={
                <span className="inline-flex flex-wrap items-baseline gap-x-2">
                  {t('blueprint.files')}
                  <span className="text-ui font-normal text-muted-foreground">{t('count.file', { n: files.length })}</span>
                </span>
              }
              flush
            >
              <div role="tablist" aria-label={t('blueprint.files')} className="grid divide-y divide-border">
                {files.map((x, i) => (
                  <button
                    key={x.path}
                    type="button"
                    role="tab"
                    aria-selected={f?.path === x.path}
                    onClick={async () => {
                      // another file: what was typed in this one goes, so it is asked about as leaving the page is
                      if (f?.path === x.path || !(await mayLeave())) return;
                      setChosen(i);
                      stopEdit();
                    }}
                    className={cn(
                      'etro-press flex w-full min-w-0 items-center gap-3 px-5 py-2.5 text-left text-ui outline-none [--etro-press-scale:0.995] focus-visible:focus-ring-inset',
                      'transition-colors duration-(--etro-dur-fade) ease-out hover:bg-accent',
                      f?.path === x.path && 'bg-selected',
                    )}
                  >
                    <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-foreground">{x.path}</span>
                    <span className="shrink-0 text-meta text-muted-foreground">{t('count.line', { n: lineCount(x.contents) })}</span>
                  </button>
                ))}
                {errors.map((e) => (
                  <div key={`e:${e.path}`} className="flex min-w-0 items-start gap-3 px-5 py-2.5 text-ui">
                    <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive-text" />
                    <span className="grid min-w-0 gap-0.5">
                      {e.path ? <span className="truncate font-mono text-foreground">{e.path}</span> : null}
                      <span className="text-meta break-words text-destructive-text">{e.contents}</span>
                    </span>
                  </div>
                ))}
              </div>
            </Section>
          ) : null}
          {f ? (
            <Section
              key={f.path}
              title={<FileTitle name={f.path} facts={t('count.line', { n: lineCount(editing ?? f.contents) })} />}
              actions={
                canChange && editing === null ? (
                  <Button variant="outline" size="sm" onClick={() => startEdit(f.contents)}>
                    <PencilIcon aria-hidden="true" />
                    {src === 'git' ? t('blueprint.editAndCommit') : t('blueprint.edit')}
                  </Button>
                ) : undefined
              }
            >
              {editing === null ? (
                <CodeEditor label={f.path} lang="yaml" value={f.contents} readOnly minHeight={360} />
              ) : (
                <>
                  <CodeEditor
                    label={t('blueprint.editingPath', { path: f.path })}
                    lang="yaml"
                    value={editing}
                    onChange={setEditing}
                    minHeight={360}
                  />
                  <SaveBar
                    dirty={editing !== f.contents}
                    count={1}
                    label={src === 'git' ? t('blueprint.commit') : t('blueprint.writeTheFile')}
                    onReset={stopEdit}
                    conflict={conflict}
                    onSave={async () => {
                      await writeFile({ blueprint: id, file_path: f.path, contents: editing });
                      // what was sent is the file now; words typed meanwhile stay open over it
                      setBase(editing);
                      setEditing((now) => (now === editing ? null : now));
                      r.refetch();
                      onSaved();
                    }}
                  />
                </>
              )}
            </Section>
          ) : null}
        </>
      }
      side={<Declares text={files.map((x) => x.contents).join('\n')} />}
    />
  );
}

export function FilesTab(p: { bp: { id: string; config: BlueprintConfig; info: Plan }; onSaved: () => void }) {
  const src = sourceOf(p.bp.config);
  if (src === 'ui') return <Written id={p.bp.id} c={p.bp.config} onSaved={p.onSaved} />;
  return <Fetched id={p.bp.id} src={src} plan={p.bp.info} onSaved={p.onSaved} />;
}

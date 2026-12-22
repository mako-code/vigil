/**
 * An app's Compose tab (AppPage.tsx): its compose files. Written here: one editor, saved into the app. On the host or
 * in git: every file the app reads, each editable (drafts are kept per file), saved with WriteAppFile, which writes the
 * file on the host or commits and pushes it to the repo (a commit message is asked for). Refresh reads the files again;
 * a file that could not be read says why.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { CloseIcon, DiffIcon, FileIcon, RefreshIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, ApprovalWaits } from '../../lib/api';
import { useTextDraft, useTrackDraft } from '../../lib/drafts';
import { mayAttach } from '../../lib/destinations';
import { ago, short } from '../../lib/format';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { saveRefusal, useSaveKey } from '../../lib/saved';
import { focusWhenScrollable } from '../../lib/scroll-focus';
import { ExecButton, runEndToast } from '../../components/run';
import { Empty, Mono } from '../../components/app-parts';
import { Notice } from '../../components/Notice';
import { TailnetButton } from '../../components/TailnetButton';
import { CodeEditor, CodeDiff } from '../../components/CodeEditor';
import { fileChanges, type FileChange } from '../../components/AppFields';
import { DraftBar, SaveBar, TextField } from '../../components/ConfigForm';
import { LeakFindings } from '../../components/LeakFindings';
import { useWork } from '../../components/use-work';
import { t, Msg } from '../../i18n';

const changeWords = (how: FileChange['how']) =>
  how === 'gone' ? t('apps.goneFromTheServer') : how === 'new' ? t('apps.trackedSinceTheDeploy') : t('apppage.composeFileChanged');

type RepoFile = { path: string; contents: string };

export function Compose(p: {
  app: any;
  isUi: boolean;
  canWrite: boolean;
  canExec: boolean;
  onSaved: () => unknown;
  save: (c: Record<string, unknown>) => Promise<unknown>;
}) {
  const cfg = p.app.config ?? {};
  const info = p.app.info ?? {};
  // the check runs compose on the app's server, which Core lets whoever may attach there do
  useValue(store.lists);
  const mayCheck = mayAttach(store.find('Server', cfg.server_id));
  // tracked env and config files that differ from the last deploy (Core's digests)
  const changes = fileChanges(p.app);
  const changed = new Set(changes.map((c) => c.path));
  // written here: a draft over the saved file, kept until saved or discarded (a change saved elsewhere meanwhile is
  // a conflict the save bar asks about, never written over the draft)
  const ui = useTextDraft(p.isUi ? cfg.compose : undefined);
  const [compare, setCompare] = useState(false);
  // what the check said, and of which text: an answer is about the text it read, and goes with it
  const [check, setCheck] = useState<{ of: string; error?: string; services?: { service_name: string }[] } | null>(null);
  const checked = check && check.of === ui.value ? check : null;
  const [checking, setChecking] = useState(false);
  // what Core said of the text it saved (a compose file that does not read is saved, and said at once)
  const [warnings, setWarnings] = useState<string[]>([]);
  const deployedFiles = (info.deployed_files ?? []) as RepoFile[];
  const deployedOf = (path: string) => deployedFiles.find((f) => f.path === path)?.contents ?? '';
  const remote = (info.repo_files ?? []) as RepoFile[];
  const errors = (info.repo_errors ?? []) as RepoFile[];
  const git = cfg.source === 'git';
  /** every file the app reads: the ones read and the ones that could not be */
  const files = [...new Set([...remote.map((f) => f.path), ...errors.map((e) => e.path)])];
  const [picked, setFile] = useState('');
  const file = files.includes(picked) ? picked : (files[0] ?? '');
  // what was just written, shown as the file until the files are read again (so the old text never shows in between)
  const [written, setWritten] = useState<Record<string, string>>({});
  const saved = (path: string) => written[path] ?? remote.find((f) => f.path === path)?.contents;
  const errorOf = (path: string) => errors.find((e) => e.path === path)?.contents;

  // drafts per file; one that matches the file as read again is dropped
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsNow = useRef(drafts);
  draftsNow.current = drafts;
  // the file each draft started from: a file read again that changed under a draft is a conflict, never written over
  const bases = useRef<Record<string, string | undefined>>({});
  const [stale, setStale] = useState<string[]>([]);
  const remoteKey = JSON.stringify(remote);
  useEffect(() => {
    setWritten({});
    const drop: string[] = [];
    const moved: string[] = [];
    for (const f of remote) {
      const mine = draftsNow.current[f.path];
      if (mine === undefined) continue;
      if (mine === f.contents) {
        drop.push(f.path);
        delete bases.current[f.path];
      } else if (bases.current[f.path] !== undefined && bases.current[f.path] !== f.contents) {
        bases.current[f.path] = f.contents;
        moved.push(f.path);
      }
    }
    if (drop.length) setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !drop.includes(k))));
    if (drop.length || moved.length) setStale((xs) => [...new Set([...xs.filter((x) => !drop.includes(x)), ...moved])]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteKey]);

  const current = p.isUi ? ui.value : (drafts[file] ?? saved(file) ?? '');
  const dirtyFiles = p.isUi ? (ui.dirty ? ['compose'] : []) : Object.keys(drafts).filter((k) => drafts[k] !== saved(k));
  const dirty = dirtyFiles.length > 0;
  const edit = (v: string) => {
    if (p.isUi) {
      setWarnings([]);
      return ui.set(v);
    }
    bases.current[file] ??= saved(file);
    setDrafts((d) => ({ ...d, [file]: v }));
  };
  const forget = () => {
    setDrafts({});
    setStale([]);
    bases.current = {};
  };
  const fileConflict = stale.some((x) => dirtyFiles.includes(x))
    ? {
        fields: stale,
        keep: () => setStale([]),
        take: () => {
          setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !stale.includes(k))));
          for (const x of stale) delete bases.current[x];
          setStale([]);
        },
      }
    : undefined;
  // the commit bar is not a SaveBar: it counts as an unsaved draft for the leave guard itself
  useTrackDraft(!p.isUi && p.canWrite && dirty, () => dirtyFiles.map((f) => `# ${f}\n${drafts[f]}`).join('\n\n'));
  const reset = () => (p.isUi ? ui.reset() : forget());
  // written here there is one file, whatever it was called at the deploy; any other is compared with itself, and one
  // added since the deploy with nothing
  const deployed = p.isUi ? (deployedFiles[0]?.contents ?? '') : deployedOf(file);

  // writing files on the host or in git
  const writeFiles = async (message?: string) => {
    const done: Record<string, string> = {};
    try {
      for (const path of dirtyFiles) {
        const contents = drafts[path]!;
        await write('WriteAppFile', { app: p.app.id, file_path: path, contents, ...(message ? { message } : {}) });
        done[path] = contents;
        // what was sent is what the draft stands over from now on (lib/draft-state's rule, for one draft per file)
        bases.current[path] = contents;
      }
    } finally {
      // what was written stands for the files until they are read again, also when a later file was refused; words
      // typed meanwhile stay a draft
      setWritten((w) => ({ ...w, ...done }));
      setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => done[k] !== v)));
      setStale((xs) => xs.filter((x) => !(x in done)));
    }
    await p.onSaved();
    // (reading them again put away what stood for them; the same text either way)
    setWritten(done);
  };
  // git: the bar asks for a commit message; the dialog's button carries the commit through to the push
  const [committing, setCommitting] = useState(false);
  const [message, setMessage] = useState('');
  const [commitRefused, setCommitRefused] = useState('');
  const commitWork = useWork();
  const askCommit = () => {
    setMessage(t('apps.vigilUpdateJoin', { join: dirtyFiles.join(', ') }));
    setCommitRefused('');
    setCommitting(true);
  };
  // from git: Cmd/Ctrl-S asks for the commit, as Commit does (a plain save bar has the key itself)
  useSaveKey(() => git && dirty && p.canWrite && !fileConflict && !committing, askCommit);
  const saveAll = async () => {
    if (!p.isUi) return writeFiles();
    setWarnings([]);
    const r = (await p.save({ compose: ui.value })) as { warnings?: string[] } | undefined;
    setWarnings(r?.warnings ?? []);
    return p.onSaved();
  };
  const commit = async () => {
    if (!message.trim() || commitWork.working) return;
    setCommitRefused('');
    const r = await commitWork.run(
      () => writeFiles(message.trim() || undefined),
      (e) => e instanceof ApprovalWaits,
    );
    if (r.ok) {
      // "Pushed" on the button a moment, then the dialog goes
      setTimeout(() => setCommitting(false), 500);
      return;
    }
    // a change that waits for approval is said where approvals are; a refusal keeps the dialog open with its reason
    if (r.error instanceof ApprovalWaits) return setCommitting(false);
    setCommitRefused(saveRefusal(r.error));
  };

  const refreshWork = useWork();
  const refresh = async () => {
    const r = await refreshWork.run(async () => {
      await write('RefreshApp', { app: p.app.id });
      await p.onSaved();
    });
    if (!r.ok) runEndToast('RefreshApp', r.error);
  };

  const validate = async () => {
    const of = ui.value;
    setCheck(null);
    setChecking(true);
    const r = await read('ValidateAppCompose', { server: cfg.server_id, contents: of, environment: cfg.environment }).catch((e: Error) => ({
      error: e.message,
    }));
    setChecking(false);
    setCheck({ ...(r as object), of });
  };
  const where = p.isUi
    ? t('apps.composeYamlWrittenHereName')
    : cfg.source === 'host'
      ? t('apps.onTheServerInRun', { run_directory: cfg.directory, v: p.canWrite ? t('apps.savingWritesTheFileThere') : '' })
      : t('apps.fromRepoAtShortV', {
          repo: cfg.repo,
          short: short(info.latest_commit) || 'none',
          v: p.canWrite ? t('apps.savingCommitsAndPushes') : '',
        });
  const words = 'min-w-0 px-2 text-ui font-medium [overflow-wrap:anywhere]';
  const picker = !p.isUi && files.length > 1;
  // a line of its own once the row is too narrow for it beside the buttons (a phone), never squeezed to a word a line
  const whereLine = <span className="min-w-0 flex-[1_1_16rem] text-ui text-muted-foreground">{where}</span>;

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {picker ? (
          <SegmentedControl aria-label={t('apps.file')} size="sm" value={file} onValueChange={setFile} className="max-w-full">
            {files.map((f) => (
              <SegmentedControlItem key={f} value={f}>
                <span className="font-mono">{f}</span>
                {dirtyFiles.includes(f) ? <span aria-hidden="true">•</span> : null}
                {changed.has(f) ? <span className="font-normal text-muted-foreground">{t('apps.changed')}</span> : null}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}
        {/* beside a file picker the line has a row of its own, under the bar */}
        {picker ? <span className="flex-1" /> : whereLine}
        {p.canWrite &&
        !cfg.swarm_id &&
        !info.swarm_id &&
        !compare &&
        (p.isUi || (files.length === 1 && saved(file) !== undefined && /\.ya?ml$/i.test(file))) ? (
          <TailnetButton text={current} name={p.app.name} edit={edit} />
        ) : null}
        {deployedFiles.length ? (
          <Button variant="ghost" size="sm" aria-pressed={compare} onClick={() => setCompare(!compare)}>
            {compare ? <CloseIcon aria-hidden="true" /> : <DiffIcon aria-hidden="true" />}
            {compare ? t('apps.closeTheComparison') : t('apps.compareWithDeployed')}
          </Button>
        ) : null}
        {!p.isUi ? (
          <Button
            variant="ghost"
            size="sm"
            working={refreshWork.working}
            seal={refreshWork.seal}
            title={git ? t('apps.pullTheBranchAndRead') : t('apps.readTheFilesOnThe')}
            onClick={() => void refresh()}
          >
            <RefreshIcon aria-hidden="true" />
            {refreshWork.working ? t('work.reading') : refreshWork.status === 'done' ? t('apps.read') : t('apps.refresh')}
          </Button>
        ) : !mayCheck ? null : (
          <Button variant="outline" size="sm" working={checking} onClick={() => void validate()}>
            {t('apps.check')}
          </Button>
        )}
      </div>
      {picker ? <p className="-mt-2 flex">{whereLine}</p> : null}

      {changes.length ? (
        <div
          role="status"
          aria-label={t('apps.filesChangedSinceTheLast')}
          className="grid gap-2 rounded-xl border border-border bg-card px-4 py-3"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <FileIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <span className="min-w-0 flex-1 text-ui font-medium">
              {t('apps.filesChangedSince', { n: changes.length, ago: info.last_deployed_at ? ago(info.last_deployed_at) : 'none' })}
            </span>
            {p.canExec ? (
              <ExecButton
                name="DeployApp"
                params={{ app: p.app.id, only_if_changed: true }}
                label={t('apps.deployIfChanged')}
                size="sm"
                variant="outline"
              />
            ) : null}
          </div>
          <ul className="grid gap-1">
            {changes.map((c) => (
              <li key={c.path} className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-ui">
                <Mono>{c.path}</Mono>
                <span className="text-muted-foreground">{changeWords(c.how)}</span>
                <span className="ms-auto text-muted-foreground">{c.needs}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!p.isUi && errors.length ? (
        <Notice tone="fail">
          {errors.map((e) => (
            <span key={e.path} className="block">
              <Msg
                k="apps.couldNotReadPathContents"
                values={{ path: e.path, contents: e.contents, mono: (inner) => <Mono>{inner}</Mono> }}
              />
            </span>
          ))}
        </Notice>
      ) : null}
      {warnings.length ? <Notice tone="warn">{warnings.join(' ')}</Notice> : null}
      {p.isUi ? (
        <LeakFindings
          target={{ type: 'App', id: p.app.id }}
          findings={p.app.leaks}
          fixable={p.app.leaks_fixable}
          only="compose"
          onFixed={p.onSaved}
        />
      ) : null}
      {checked ? (
        <p role="status" className={cn('text-ui', checked.error ? 'text-destructive-text' : 'text-foreground')}>
          {checked.error
            ? checked.error
            : t('apps.validTJoin', {
                t: t('count.service', { n: checked.services?.length ?? 0 }),
                join: (checked.services ?? []).map((x) => x.service_name).join(', '),
              })}
        </p>
      ) : null}

      {compare ? (
        <CodeDiff
          a={deployed}
          b={current}
          lang="yaml"
          onChange={p.canWrite ? edit : undefined}
          aLabel={t('apps.deployedAgo', { ago: ago(info.last_deployed_at) })}
          bLabel={p.isUi ? t('apps.writtenHere') : git ? t('apps.latestInTheRepo') : t('apps.onTheServer')}
        />
      ) : p.isUi || saved(file) !== undefined ? (
        // one editor per file: each keeps its own undo, so undo never carries one file's edits into another
        <CodeEditor
          key={p.isUi ? 'compose' : file}
          label={p.isUi ? t('apps.composeFile') : t('apps.composeFileF', { f: file })}
          lang={/\.env$|env$/.test(p.isUi ? 'compose' : file) ? 'env' : 'yaml'}
          value={current}
          onChange={edit}
          readOnly={!p.canWrite}
          minHeight={420}
          placeholder={p.isUi ? t('apps.servicesWebImageNginxAlpine') : undefined}
        />
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Empty
            icon={FileIcon}
            title={errorOf(file) ? t('apps.fileCouldNotBeRead', { file }) : t('apps.theFilesHaveNotBeen')}
            line={errorOf(file) ?? t('apps.refreshReadsThemFromThe')}
          />
        </div>
      )}

      {!git ? (
        <SaveBar
          dirty={dirty}
          count={dirtyFiles.length}
          onReset={reset}
          onSave={saveAll}
          conflict={p.isUi ? ui.conflictBar : fileConflict}
        />
      ) : dirty ? (
        // the save bar's look, there while something waits to be committed; Commit opens the message
        <DraftBar kind="commit">
          {fileConflict ? (
            <>
              <span role="alert" className={cn(words, 'text-warning-text')}>
                {fileConflict.fields.length === 1
                  ? t('apps.fieldsChangedInTheRepo', { fields: fileConflict.fields[0] })
                  : t('apps.fieldscountFilesChangedInThe', { fieldsCount: fileConflict.fields.length })}
              </span>
              <Button variant="ghost" size="sm" onClick={fileConflict.take}>
                {t('apps.takeTheirs')}
              </Button>
              <Button variant="outline" size="sm" onClick={fileConflict.keep}>
                {t('apps.keepMine')}
              </Button>
            </>
          ) : (
            <>
              <span className={cn(words, 'text-foreground')}>{t('apps.changesNotCommitted', { n: dirtyFiles.length })}</span>
              <Button variant="ghost" size="sm" onClick={reset}>
                {t('apps.discard')}
              </Button>
              <Button size="sm" onClick={askCommit}>
                {t('apps.commit')}
              </Button>
            </>
          )}
        </DraftBar>
      ) : null}

      <Dialog open={committing} onOpenChange={(o) => !o && setCommitting(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('apps.commitToRepo', { repo: cfg.repo })}</DialogTitle>
            <DialogDescription>
              {t('apps.joinOnBranchPushedWith', { join: dirtyFiles.join(', '), branch: cfg.branch || t('apps.itsBranch') })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <label htmlFor="compose-commit-message" className="text-ui font-medium">
              {t('apps.commitMessage')}
            </label>
            <TextField
              id="compose-commit-message"
              value={message}
              onInput={(v) => {
                setMessage(v);
                setCommitRefused('');
              }}
              onEnter={() => void commit()}
              mono
              autoFocus
            />
            {commitRefused ? (
              <p
                ref={focusWhenScrollable}
                role="alert"
                className="max-h-[min(6rem,20dvh)] overflow-y-auto rounded-sm text-ui text-destructive-text [overflow-wrap:anywhere] focus-visible:focus-ring-inset"
              >
                {t('parts.notSavedWhy', { why: commitRefused })}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setCommitting(false)}>
              {t('apps.cancel')}
            </Button>
            <Button size="sm" disabled={!message.trim()} working={commitWork.working} seal={commitWork.seal} onClick={() => void commit()}>
              {commitWork.working ? t('work.committing') : commitWork.status === 'done' ? t('apps.pushed') : t('apps.commitAndPush')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

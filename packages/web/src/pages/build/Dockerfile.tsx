/**
 * A build's Dockerfile beside what it is built with.
 *
 *   The Dockerfile   written here (saved with the build), in its repo (Commit, with a message) or on the host it builds
 *                    on (Write to host); the file as its repo or host holds it now, a read that failed said over it;
 *                    once built, Compare with the last build shows what changed since. The draft follows the file
 *                    until it is edited, then keeps the person's words (a change saved elsewhere meanwhile is a
 *                    conflict the save bar asks about).
 *   Build context    where the files come from, the folder sent to Docker, the command before the build, docker build
 *                    or buildx with its extra arguments; Change opens Settings
 *   Build arguments  each build arg with its value, each secret arg by its name (a BuildKit secret: never in the image)
 */
import { useState, type ReactNode } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Field, FieldLabel } from '@/etro/ui/field';
import {
  AlertCircleIcon,
  FileTextIcon,
  FolderOpenIcon,
  BranchIcon,
  KeyRoundIcon,
  LayersIcon,
  PencilIcon,
  SlidersIcon,
  TerminalIcon,
} from '@/etro/ui/icons';
import { write } from '../../lib/api';
import { useTextDraft } from '../../lib/drafts';
import { useCanChange } from '../../lib/access';
import { ago, short } from '../../lib/format';
import type { Icon } from '../../lib/icons';
import { Columns, Section } from '../../components/page';
import { CodeDiff, CodeEditor } from '../../components/CodeEditor';
import { SaveBar, TextField } from '../../components/ConfigForm';
import { ChangeLink, MovingRows } from '../../components/AutomateKit';
import { RowTile } from '../../components/SidePanels';
import { Mono } from '../../components/app-parts';
import { Notice } from '../../components/Notice';
import { argLines, type Build, type Source } from './model';
import { EMPTY } from './Overview';
import { t } from '../../i18n';

/** one fact of how it builds: its tile, what it is, its value, a quiet line */
function Row({ icon, over, value, line }: { icon: Icon; over: string; value: ReactNode; line?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui">
      <RowTile icon={icon} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-meta text-muted-foreground">{over}</span>
        <span className="break-words text-foreground">{value}</span>
        {line ? <span className="break-words text-meta text-muted-foreground">{line}</span> : null}
      </span>
    </div>
  );
}

export function DockerfileTab(p: {
  b: Build;
  source: Source;
  save: (c: Record<string, unknown>) => Promise<unknown>;
  refetch: () => void;
  onTab: (tab: string) => void;
}) {
  const { b, source } = p;
  const c = b.config;
  const canChange = useCanChange();
  const saved = source === 'ui' ? (c.dockerfile ?? '') : (b.info.repo_files ?? '');
  const draft = useTextDraft(saved);
  const text = draft.value;
  const [message, setMessage] = useState('');
  const [view, setView] = useState<'edit' | 'compare'>('edit');
  const built = b.info.built_files ?? '';
  const path = b.info.remote_path ?? [c.build_path, c.dockerfile_path].filter((x) => x && x !== '.').join('/');
  const lines = text.split('\n').length;
  const save = async () => {
    if (source === 'ui') return p.save({ dockerfile: text });
    await write('WriteBuildFile', { build: b.id, contents: text, message: message || undefined });
    setMessage('');
    p.refetch();
  };
  const where =
    source === 'ui'
      ? t('build.writtenHereNameUsesA')
      : source === 'host'
        ? t('build.onItsServer')
        : t('build.inRepoV', {
            repo: c.repo ?? '',
            v: b.info.latest_commit ? ' ' + t('build.atShort', { short: short(b.info.latest_commit, 7) }) : '',
          });
  const args = argLines(c.build_args);
  const secrets = argLines(c.secret_args);
  const nArgs = args.length + secrets.length;
  const comparing = view === 'compare' && !!built;

  const file = (
    <Section
      title={
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
          <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className={source === 'ui' ? undefined : 'font-mono'}>
            {source === 'ui' ? t('build.dockerfile') : path || t('build.dockerfile')}
          </span>
          <span className="text-ui font-normal text-muted-foreground">
            {t('count.line', { n: lines })} · {where}
            {draft.dirty ? <span className="text-foreground"> {t('build.changedNotSaved')}</span> : null}
          </span>
        </span>
      }
    >
      <div className="grid gap-3">
        {/* once built: the file as it is, or what changed since the last build (under the head, so it fits a phone) */}
        {built ? (
          <SegmentedControl<'edit' | 'compare'>
            aria-label={t('build.show')}
            size="sm"
            value={view}
            onValueChange={setView}
            className="max-w-full justify-self-start overflow-x-auto"
          >
            <SegmentedControlItem value="edit">{t('build.edit')}</SegmentedControlItem>
            <SegmentedControlItem value="compare">{t('build.compareWithTheLastBuild')}</SegmentedControlItem>
          </SegmentedControl>
        ) : null}
        {source !== 'ui' && b.info.repo_error ? (
          <Notice icon={AlertCircleIcon} tone="fail">
            <span className="font-mono text-meta break-words whitespace-pre-wrap">{b.info.repo_error}</span>
          </Notice>
        ) : null}
        {comparing ? (
          <CodeDiff
            a={built}
            b={text}
            lang="dockerfile"
            onChange={canChange ? draft.set : undefined}
            aLabel={t('build.builtAgo2', { ago: ago(b.info.last_built_at) })}
            bLabel={source === 'ui' ? t('build.writtenHere2') : t('build.latestWord')}
          />
        ) : (
          <CodeEditor
            label={t('build.dockerfile')}
            lang="dockerfile"
            value={text}
            onChange={draft.set}
            readOnly={!canChange}
            minHeight={240}
            placeholder={t('build.fromNode22AlpineWorkdir')}
          />
        )}
        {source === 'git' && draft.dirty ? (
          <Field className="max-w-xl">
            <FieldLabel>{t('build.commitMessage')}</FieldLabel>
            <TextField value={message} onInput={setMessage} placeholder={t('build.vigilUpdatePath', { path })} />
          </Field>
        ) : null}
      </div>
    </Section>
  );

  const context = (
    <Section title={t('build.buildContext')} actions={<ChangeLink tab="settings" onTab={p.onTab} />} flush>
      <MovingRows className="py-1">
        <Row
          icon={source === 'ui' ? PencilIcon : source === 'host' ? FolderOpenIcon : BranchIcon}
          over={t('build.source')}
          value={
            source === 'ui'
              ? t('build.writtenHere2')
              : source === 'host'
                ? t('build.filesOnTheHost')
                : `${c.repo || t('build.aLinkedRepo')}${c.branch ? ` @ ${c.branch}` : ''}`
          }
          line={source === 'ui' ? t('build.theBuildContextIsEmpty') : undefined}
        />
        {source !== 'ui' ? <Row icon={FolderOpenIcon} over={t('build.context')} value={<Mono>{c.build_path || '.'}</Mono>} /> : null}
        {c.before_build?.command ? (
          <Row icon={TerminalIcon} over={t('build.beforeTheBuild')} value={<Mono>{c.before_build.command.split('\n')[0]}</Mono>} />
        ) : null}
        <Row
          icon={LayersIcon}
          over={t('build.builtWith')}
          value={c.use_buildx ? t('build.dockerBuildxBuild') : t('build.dockerBuild')}
          line={c.extra_args?.length ? <Mono>{c.extra_args.join(' ')}</Mono> : undefined}
        />
      </MovingRows>
    </Section>
  );

  const argsCard = (
    <Section
      title={
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
          {t('build.buildArguments')}
          <span className="text-ui font-normal text-muted-foreground">{nArgs ? nArgs : t('build.noneArgLinesTakeTheir')}</span>
        </span>
      }
      flush
      // with none, the card is its head alone
      className={nArgs ? undefined : EMPTY}
    >
      {nArgs ? (
        <MovingRows className="py-1">
          {args.map(([k, v]) => (
            <Row key={`a:${k}`} icon={SlidersIcon} over={k} value={<Mono>{v}</Mono>} />
          ))}
          {secrets.map(([k]) => (
            <Row key={`s:${k}`} icon={KeyRoundIcon} over={k} value={t('build.aBuildkitSecretNeverIn')} />
          ))}
        </MovingRows>
      ) : null}
    </Section>
  );

  return (
    <div className="grid gap-4">
      <Columns
        main={file}
        side={
          <>
            {context}
            {argsCard}
          </>
        }
      />
      <SaveBar
        dirty={draft.dirty}
        count={1}
        onReset={draft.reset}
        conflict={draft.conflictBar}
        onSave={save}
        label={source === 'git' ? t('build.commit') : source === 'host' ? t('build.writeToHost') : t('build.save')}
      />
    </div>
  );
}

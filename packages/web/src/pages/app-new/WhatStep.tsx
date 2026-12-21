/**
 * The compose flow's step 2 (AppNew.tsx): the compose file from the source chosen (a repository's in RepoPick.tsx, a
 * folder on the server, a template, or written here), then what it runs.
 */
import { BoxIcon, ExternalIcon, FolderOpenIcon, InfoIcon, RocketIcon } from '@/etro/ui/icons';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { Badge } from '@/etro/ui/badge';
import { Switch } from '@/etro/ui/switch';
import { Spinner } from '@/etro/ui/spinner';
import { type ComposeSummary } from '@vigil/shared';
import { A } from '../../lib/router';
import { useUser } from '../../lib/store';
import { TailnetButton } from '../../components/TailnetButton';
import { CodeEditor } from '../../components/CodeEditor';
import { FaultNotice } from '../../components/FaultNotice';
import { Choice, Choices, type FlowStep } from '../../components/NewFlow';
import { t, Msg } from '../../i18n';
import { IconTile, Lines, TextInput, templateIcon } from './parts';
import { GitPick, AddressPick } from './RepoPick';
import { type Template, type AppDraft } from './draft';

/** the templates in groups: Vigil's and yours first, then one group per template source, marked with its host */
function templateGroups(all: Template[]) {
  const groups: { key: string; title: string; host?: string; items: Template[] }[] = [
    { key: 'own', title: t('apps.vigilSTemplatesAndYours'), items: all.filter((it) => it.source !== 'remote') },
  ];
  for (const it of all.filter((x) => x.source === 'remote')) {
    let g = groups.find((x) => x.key === it.source_id);
    if (!g)
      groups.push(
        (g = { key: it.source_id ?? '', title: it.source_name ?? it.source_host ?? t('apps.aSource'), host: it.source_host, items: [] }),
      );
    g.items.push(it);
  }
  return groups.filter((g) => g.items.length);
}

function WhatBody({ d }: { d: AppDraft }) {
  const { source, summary, composeOk, valueOf } = d;
  return (
    <div className="grid gap-5">
      {source === 'git' ? (
        <GitPick d={d} />
      ) : source === 'url' ? (
        <AddressPick d={d} />
      ) : source === 'host' ? (
        <FolderPick d={d} />
      ) : source === 'template' ? (
        <TemplatePick d={d} />
      ) : (
        <div className="grid min-w-0 gap-2">
          <CodeEditor label={t('apps.composeFile')} lang="yaml" value={d.text} onChange={d.setText} minHeight={300} />
          {d.place.target === 'server' && composeOk ? (
            <div>
              <TailnetButton text={d.text} name={d.finalName} edit={d.setText} />
            </div>
          ) : null}
        </div>
      )}
      {composeOk && summary ? (
        <ServicesPreview
          summary={summary}
          resolve={(port) => port.replace(/\$\{(\w+)(?::?-([^}]*))?\}/g, (m, k: string, dflt?: string) => valueOf(k, dflt) || m)}
        />
      ) : null}
    </div>
  );
}

/** compose files already in a folder on the server: the folder and the file names, and how Vigil runs them */
function FolderPick({ d }: { d: AppDraft }) {
  const { folder, setFolder, hostFiles, setHostFiles, folderIssue } = d.host;
  return (
    <div className="grid gap-4">
      <TextInput
        label={t('apps.folderOnTheServer')}
        value={folder}
        onInput={setFolder}
        placeholder={t('apps.srvMyApp')}
        mono
        autoFocus
        error={folder.trim() && folderIssue ? folderIssue : undefined}
        description={t('apps.anAbsolutePathOnThe')}
      />
      <TextInput
        label={t('apps.composeFile')}
        value={hostFiles}
        onInput={setHostFiles}
        placeholder="compose.yaml"
        mono
        description={t('apps.severalWithCommas')}
      />
      <Lines
        label={t('apps.howItRuns')}
        lines={[
          { key: 'where', icon: FolderOpenIcon, headline: t('apps.readWhereItIs'), line: t('apps.vigilRunsDockerComposeIn') },
          { key: 'like', icon: RocketIcon, headline: t('apps.deployedLikeAnyOtherApp'), line: t('apps.itsServicesLogsTerminalsAnd') },
          { key: 'after', icon: InfoIcon, headline: t('apps.whatItRunsShowsAfter'), line: t('apps.theFilesAreOnThe') },
        ]}
      />
    </div>
  );
}

function TemplateFile({ tpl }: { tpl: AppDraft['tpl'] }) {
  const { chosenTemplate, full, edited, templateCompose, setReview, reset } = tpl;
  if (!chosenTemplate || chosenTemplate.source === 'remote') return null;
  if (chosenTemplate.source === 'yours') {
    if (full.loading) return <Spinner />;
    if (full.fault) return <FaultNotice of={full} />;
  }
  return (
    <Collapsible className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <CollapsibleTrigger className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          {t('apps.editTemplateCompose')} <CollapsibleIcon />
        </CollapsibleTrigger>
        {edited ? (
          <>
            <span className="text-meta text-muted-foreground">{t('apps.templateEdited')}</span>
            <Button size="sm" variant="ghost" onClick={reset}>
              {t('apps.restoreTemplate')}
            </Button>
          </>
        ) : null}
      </div>
      <CollapsibleContent>
        <div className="grid min-w-0 gap-2 pt-3">
          <p className="text-meta text-muted-foreground">{t('apps.templateCopyOnly')}</p>
          <CodeEditor label={t('apps.composeFile')} lang="yaml" value={templateCompose} onChange={setReview} minHeight={260} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** the templates by group, and a source's compose file to read (and tick) before it can deploy */
function TemplatePick({ d }: { d: AppDraft }) {
  const admin = !!useUser()?.admin;
  const { templates, choices, template, setTemplate, remote, full, templateCompose, setReview, reviewed, setReviewed, sourceDefaults } =
    d.tpl;
  const host = remote?.source_host ?? '';
  return (
    <div className="grid gap-5">
      {templates.fault ? <FaultNotice of={templates} /> : null}
      {templates.loading && !templates.value ? <Spinner /> : null}
      {templateGroups(choices).map((g) => (
        <div key={g.key} className="grid gap-2">
          {g.host ? (
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-ui font-medium">{g.title}</span>
              <span className="text-meta text-muted-foreground">{t('apps.fromHost', { host: g.host })}</span>
            </div>
          ) : null}
          <Choices label={g.title} value={template} onChange={setTemplate} min={220}>
            {g.items.map((it) => (
              <Choice
                key={it.id}
                value={it.id}
                icon={templateIcon(it)}
                title={it.name}
                aside={
                  it.source === 'remote'
                    ? t('apps.categoryFromSourceHost', { category: it.category, source_host: it.source_host })
                    : it.source === 'yours'
                      ? t('apps.savedAppTemplate')
                      : it.category
                }
                line={it.description}
              />
            ))}
          </Choices>
        </div>
      ))}
      <TemplateFile key={template} tpl={d.tpl} />
      {admin ? (
        <p className="text-meta text-muted-foreground">
          <Msg
            k="apps.moreTemplatesFromASource"
            values={{
              a: (inner) => (
                <A href="/settings/templates" className="font-medium text-foreground underline underline-offset-2">
                  {inner}
                </A>
              ),
            }}
          />
        </p>
      ) : null}
      {remote ? (
        <div className="grid gap-3 rounded-lg border border-border p-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui">
            <InfoIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <span>{t('apps.composeFromHost', { host })}</span>
            {/^https?:\/\//i.test(remote.docs ?? '') ? (
              <a
                href={remote.docs}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2"
              >
                {t('apps.itsDocumentation')}
                <ExternalIcon aria-hidden="true" className="size-3.5" />
              </a>
            ) : null}
          </p>
          {full.loading ? (
            <p className="flex items-center gap-2 text-meta text-muted-foreground">
              <Spinner /> {t('apps.readingTheTemplateFromSource', { source_host: host })}
            </p>
          ) : full.fault ? (
            <FaultNotice of={full} />
          ) : (
            <>
              <CodeEditor
                key={template}
                label={t('apps.composeFileFromSourceHost', { source_host: host })}
                lang="yaml"
                value={templateCompose}
                onChange={setReview}
                minHeight={260}
              />
              {/* the values it fills in are part of what is read, shown as they are */}
              {sourceDefaults.length ? (
                <div className="grid gap-1.5">
                  <p className="text-ui font-medium">{t('apps.thisTemplateSetsTheseValues')}</p>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-meta">
                    {sourceDefaults.map(([k, val]) => (
                      <div key={k} className="contents">
                        <dt>{k}</dt>
                        <dd className="break-all text-muted-foreground">{val || t('apps.emptyValue')}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}
            </>
          )}
          <label className="flex items-start gap-3">
            <Switch
              disabled={full.loading || !!full.fault || !templateCompose}
              checked={reviewed}
              onCheckedChange={setReviewed}
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              <span className="text-ui font-medium">
                {sourceDefaults.length ? t('apps.iHaveReadThisCompose') : t('apps.iHaveReadThisCompose2')}
              </span>
              <span className="text-meta text-muted-foreground">
                {sourceDefaults.length ? t('apps.itsImagesPortsVolumesPrivileges') : t('apps.itsImagesPortsVolumesAnd')}
              </span>
            </span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** what the compose file runs: each service with its image and the ports it publishes */
function ServicesPreview({ summary, resolve }: { summary: ComposeSummary; resolve: (port: string) => string }) {
  return (
    <section aria-label={t('apps.whatItRuns')} className="grid gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-ui font-medium">{t('apps.whatItRuns')}</span>
        <span className="text-meta text-muted-foreground">
          {t('count.service', { n: summary.services.length })}
          {summary.named_volumes.length ? ` · ${t('count.volume', { n: summary.named_volumes.length })}` : ''}
        </span>
      </div>
      <ul className="grid gap-2">
        {summary.services.map((s) => (
          <li key={s.name} className="flex min-w-0 items-start gap-3">
            <IconTile icon={BoxIcon} />
            <div className="grid min-w-0 gap-0.5">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-ui font-medium">{s.name}</span>
                {/* the ports it publishes, as chips beside its name (never at the far end of a wide row) */}
                {s.ports.slice(0, 3).map((port) => (
                  <Badge key={port} variant="outline" className="font-mono" title={port}>
                    {resolve(port)}
                  </Badge>
                ))}
                {s.ports.length > 3 ? <Badge variant="outline">+{s.ports.length - 3}</Badge> : null}
              </span>
              <span className="truncate font-mono text-meta text-muted-foreground">
                {s.image ?? (s.build ? t('apps.builtFromTheRepository') : t('apps.noImage'))}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function whatStep(d: AppDraft): FlowStep {
  const s = d.source;
  const git = s === 'git' || s === 'url';
  return {
    id: 'what',
    title: git ? t('apps.repository') : s === 'template' ? t('apps.template') : s === 'host' ? t('apps.folder') : t('apps.composeFile'),
    ask:
      s === 'git'
        ? t('apps.searchYourRepositoriesOrPaste')
        : s === 'url'
          ? t('apps.itsAddressAsYouWould')
          : s === 'template'
            ? t('apps.eachRunsAsWrittenYou')
            : s === 'host'
              ? t('apps.theFolderOnTheServer')
              : t('apps.writeTheAppNameUses'),
    done: git
      ? `${d.git.gitWhere} · ${d.git.file}`
      : s === 'template'
        ? d.tpl.chosenTemplate?.name
        : s === 'host'
          ? `${d.host.folder} · ${d.host.hostFileList.join(', ')}`
          : t('count.service', { n: d.services.length }),
    body: <WhatBody d={d} />,
    why: d.whys.what,
    waiting: d.waits.what,
  };
}

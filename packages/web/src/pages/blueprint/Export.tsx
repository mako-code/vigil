/**
 * Export everything: every resource the person can see as one YAML file (ExportAllResources), with or without secrets
 * and user groups, narrowed by tags; Copy and Download. A sheet over the page (More › Export everything). Each export is an audit line, so the file is read only while the sheet is open, and again when
 * a choice changes or this browser starts or stops showing secrets. With a secrets password set and no grant here,
 * secrets come as ******** and the sheet says so, with Show secrets (the password, once per grant).
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/etro/ui/sheet';
import { Switch } from '@/etro/ui/switch';
import { TagInput } from '@/etro/ui/tag-input';
import { toast } from '@/etro/ui/toast';
import { CheckIcon, CopyIcon, DownloadIcon, LockIcon, UnlockIcon } from '@/etro/ui/icons';
import type { ResourceType } from '@vigil/shared';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { kindNames } from '../../lib/kinds';
import { TYPE_ICON } from '../../lib/icons';
import { refreshSecretsStatus, secretsEpoch, secretsStatus, unlockSecrets } from '../../lib/secrets';
import { Notice } from '../../components/Notice';
import { FaultNotice } from '../../components/FaultNotice';
import { CodeEditor } from '../../components/CodeEditor';
import { SecretsUnlock } from '../../components/SecretsLock';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import { lineCount } from './model';
import { t } from '../../i18n';

/** A switch with its words, the words naming it. */
function Choice({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-ui text-foreground">
      <Switch checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

export function ExportSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [vars, setVars] = useState(false);
  const [groups, setGroups] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const epoch = useValue(secretsEpoch);
  const status = useValue(secretsStatus);
  const user = useValue(store.user);
  const lists = useValue(store.lists);
  const known = useValue(store.tags);
  // whether this browser sees secrets as they are, asked each time the sheet opens
  useEffect(() => {
    if (open) void refreshSecretsStatus();
  }, [open]);
  const out = useRead(
    () => read('ExportAllResources', { include_secrets: vars, manage_user_groups: groups, tags }),
    open ? [vars, groups, tags, epoch] : null,
  );
  const yaml = out.value?.yaml;
  const masked = !!user?.admin && !!status?.password_set && !status?.sees_secrets;
  const unlockBtn = useRef<HTMLButtonElement>(null);
  const copy = useWork();
  const doCopy = () =>
    void copy
      .run(() => navigator.clipboard.writeText(yaml ?? ''))
      .then((r) => {
        if (!r.ok) toast.error(t('parts.theClipboardRefusedIt'), { description: t('parts.selectTheTextAndCopy') });
      });
  const download = () => {
    const url = URL.createObjectURL(new Blob([yaml ?? ''], { type: 'application/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vigil.yaml';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const kinds = (Object.entries(lists) as [ResourceType, { template?: boolean }[]][])
    .filter(([, xs]) => xs.length)
    .map(([it, xs]) => [it, xs.filter((x) => !x.template).length] as const);
  const offer = known.map((x) => x.name).filter((x) => !tags.includes(x));
  const waiting = yaml === undefined ? t('blueprint.writing') : undefined;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-[min(48rem,calc(100vw-1.5rem))]">
        <SheetHeader>
          <SheetTitle className="font-sans text-heading">{t('blueprint.exportEverything')}</SheetTitle>
          <SheetDescription>{t('blueprint.pasteItIntoASync')}</SheetDescription>
        </SheetHeader>
        <SheetBody className="grid min-h-0 content-start gap-5">
          {/* what the file holds: the choices, then how many of each kind there are */}
          <section aria-label={t('blueprint.whatItHolds')} className="grid gap-3 rounded-xl border border-border bg-card p-4">
            <h3 className="text-title">{t('blueprint.whatItHolds')}</h3>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <Choice label={t('blueprint.variables')} checked={vars} onChange={setVars} />
              <Choice label={t('blueprint.userGroups')} checked={groups} onChange={setGroups} />
            </div>
            <div className="grid gap-1.5">
              <TagInput
                value={tags}
                onValueChange={setTags}
                placeholder={t('blueprint.onlyWithTags2')}
                aria-label={t('blueprint.onlyResourcesWithTheseTags')}
              />
              {offer.length ? (
                <div className="flex flex-wrap gap-1">
                  {offer.map((x) => (
                    <Button key={x} variant="ghost" size="xs" className="font-mono" onClick={() => setTags([...tags, x])}>
                      + {x}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
            {kinds.length ? (
              <ul className="grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-border pt-3 sm:grid-cols-2">
                {kinds.map(([it, n]) => {
                  const I = TYPE_ICON[it];
                  return (
                    <li key={it} className="flex min-w-0 items-center gap-2 text-ui">
                      <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate text-foreground">{kindNames(it)}</span>
                      <span className="text-muted-foreground tabular-nums">{n}</span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
          {masked ? (
            <Notice
              icon={LockIcon}
              action={
                <Button ref={unlockBtn} variant="ghost" size="xs" onClick={() => void unlockSecrets(() => unlockBtn.current ?? undefined)}>
                  <UnlockIcon aria-hidden="true" />
                  {t('blueprint.showSecrets')}
                </Button>
              }
            >
              {t('blueprint.secretsAreWrittenAsApplying')}
            </Notice>
          ) : null}
          {out.fault ? <FaultNotice of={out} /> : null}
          {yaml !== undefined ? (
            <CodeEditor label={t('blueprint.everyResourceAsYaml')} lang="yaml" value={yaml} readOnly minHeight={360} />
          ) : !out.fault ? (
            <div aria-busy="true" className="h-90 animate-pulse rounded-md bg-muted reduced:animate-none" />
          ) : null}
          <SecretsUnlock />
        </SheetBody>
        <SheetFooter className="items-center">
          <span className="me-auto text-ui text-muted-foreground tabular-nums">
            {yaml !== undefined ? t('blueprint.linesOtherLinesEverythingYou', { lines: lineCount(yaml) }) : t('blueprint.writing')}
          </span>
          <Why why={waiting}>
            <Button variant="outline" onClick={download}>
              <DownloadIcon aria-hidden="true" />
              {t('blueprint.download')}
            </Button>
          </Why>
          <Why why={waiting}>
            <Button working={copy.working} seal={copy.seal} onClick={doCopy} aria-live="polite">
              {copy.status === 'done' ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
              {copy.working ? t('work.copying') : copy.status === 'done' ? t('blueprint.copied') : t('blueprint.copy')}
            </Button>
          </Why>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

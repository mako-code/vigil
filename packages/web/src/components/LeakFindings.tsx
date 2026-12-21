/**
 * What a save found written out in an app's or deployment's text (Core's leak scan): one amber block naming each
 * credential by where it is and what it looks like, with at most its first four characters. The text was saved; this
 * only says. Whoever may create variables gets "Make it a secret" on each one that can be replaced in place: a name
 * (suggested, theirs to change), and Core seals the value as a secret and writes ${{ secrets.NAME }} where it stood, in
 * one write. The value is never sent from here: Core reads it from the text it saved.
 */
import { useState } from 'react';
import { secretRef, type LeakFinding } from '@vigil/shared';
import { Alert, AlertDescription, AlertTitle } from '@/etro/ui/alert';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { toast } from '@/etro/ui/toast';
import { ArrowRightIcon, KeyRoundIcon, LockIcon } from '@/etro/ui/icons';
import { ApiError, write } from '../lib/api';
import { mayMakeSecrets } from '../lib/leaks';
import { Mono } from './app-parts';
import { Notice } from './Notice';
import { TextField } from './ConfigForm';
import { useWork } from './use-work';
import { t } from '../i18n';

/**
 * The field a finding is in, as the messages name it: an app's compose text is `compose`, a deployment's
 * `file_contents`; both are "the compose file".
 */
const fieldKey = (field: string) => (field === 'compose' || field === 'file_contents' ? 'file_contents' : field);
/** "the compose file" / "the environment", as the tabs name them */
const fieldWord = (field: string) => (fieldKey(field) === 'file_contents' ? t('parts.leakInCompose') : t('parts.leakInEnvironment'));
/** what it looks like: a provider's credential by its name, the rest by their kind */
const kindWord = (f: LeakFinding) =>
  f.kind === 'credential'
    ? t('parts.leakKindCredential', { provider: f.provider ?? '' })
    : f.kind === 'private_key'
      ? t('parts.leakKindPrivateKey')
      : f.kind === 'jwt'
        ? t('parts.leakKindJwt')
        : f.kind === 'dsn_password'
          ? t('parts.leakKindDsnPassword')
          : t('parts.leakKindEntropy');
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

/** `findings`: the record's `leaks` (GetApp, GetDeployment and every save carry them). `only`: one field's. */
export function LeakFindings(p: {
  target: { type: 'App'; id: string };
  findings: LeakFinding[] | undefined;
  fixable?: boolean;
  only?: string;
  onFixed?: () => unknown;
}) {
  const list = (p.findings ?? []).filter((f) => !p.only || f.field === p.only);
  const [chosen, setChosen] = useState<LeakFinding | null>(null);
  // what the dialog says while it leaves (chosen is gone by then)
  const [shown, setShown] = useState<LeakFinding | null>(null);
  const [name, setName] = useState('');
  const [refused, setRefused] = useState('');
  const work = useWork();
  const may = mayMakeSecrets({ leaks_fixable: p.fixable });
  const ask = (f: LeakFinding) => {
    setName(f.suggested_name);
    setRefused('');
    setShown(f);
    setChosen(f);
  };
  const valid = VALID_NAME.test(name);
  const make = async () => {
    const f = chosen;
    if (!f || !valid || work.working) return;
    setRefused('');
    const r = await work.run(async () => {
      await write('MakeSecretFromFinding', { target: p.target, field: f.field, line: f.line, col: f.col, rule: f.rule, name });
      await p.onFixed?.();
    });
    // a refusal stays in the dialog, with the dialog open
    if (!r.ok) return setRefused(r.error instanceof ApiError || r.error instanceof Error ? r.error.message : String(r.error));
    toast.success(t('parts.leakMadeSecret', { name }));
    setChosen(null);
  };
  if (!list.length) return null;
  return (
    <>
      <Alert
        variant="warning"
        icon={<KeyRoundIcon aria-hidden="true" />}
        statusLabel={t('apppage.statusWarning')}
        role="status"
        aria-label={t('parts.leakHeading', { n: list.length })}
        data-leak-findings={list.length}
      >
        <AlertTitle>{t('parts.leakHeading', { n: list.length })}</AlertTitle>
        <AlertDescription className="w-full">
          <p>{t('parts.leakSavedAnyway', { n: list.length })}</p>
          <ul className="mt-1 grid w-full gap-1.5">
            {list.map((f) => (
              <li
                key={`${f.field}:${f.line}:${f.col}:${f.rule}`}
                data-leak-row=""
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-1.5 text-foreground"
              >
                <span className="font-medium">{t('parts.leakWhere', { where: fieldWord(f.field), line: f.line })}</span>
                <span className="min-w-0 flex-1 text-muted-foreground">
                  {kindWord(f)} <Mono className="text-foreground">{f.excerpt}</Mono> {t('parts.leakLength', { n: f.length })}
                </span>
                {may ? (
                  f.can_fix ? (
                    <Button variant="outline" size="xs" onClick={() => ask(f)}>
                      <LockIcon aria-hidden="true" />
                      {t('parts.leakMakeSecret')}
                    </Button>
                  ) : (
                    <span className="text-meta text-muted-foreground" data-leak-by-hand="">
                      {t('parts.leakByHand')}
                    </span>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
      <Dialog open={!!chosen} onOpenChange={(o) => !o && setChosen(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('parts.leakMakeSecret')}</DialogTitle>
            <DialogDescription>
              {shown ? t('parts.leakDialogLine', { where: fieldWord(shown.field), line: shown.line }) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <label htmlFor="leak-secret-name" className="text-ui font-medium">
              {t('parts.leakSecretName')}
            </label>
            <TextField
              id="leak-secret-name"
              value={name}
              onInput={(v) => {
                setName(v);
                setRefused('');
              }}
              onEnter={() => void make()}
              mono
              autoFocus
              invalid={!!name && !valid}
            />
            {name && !valid ? <p className="text-ui text-destructive-text">{t('parts.leakNameRule')}</p> : null}
            <p className="text-ui text-muted-foreground">
              <Mono>{secretRef(name)}</Mono>
            </p>
            {refused ? (
              <p role="alert" className="text-ui text-destructive-text">
                {refused}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setChosen(null)}>
              {t('parts.cancel')}
            </Button>
            <Button size="sm" disabled={!valid} working={work.working} seal={work.seal} onClick={() => void make()}>
              {work.working ? t('work.saving') : t('parts.leakMakeSecret')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The Overview's word on the findings (the blocks themselves are on the tab whose text holds them): how many, where,
 * and a press to that tab. `onShow` gets the field of the first one (`compose`, `file_contents` or `environment`).
 */
export function LeaksNotice(p: { findings: LeakFinding[] | undefined; onShow: (field: string) => void }) {
  const list = p.findings ?? [];
  if (!list.length) return null;
  const fields = [...new Set(list.map((f) => fieldKey(f.field)))];
  const field = fields.length === 1 ? fields[0]! : 'other';
  return (
    <Notice
      icon={KeyRoundIcon}
      tone="warn"
      action={
        <Button variant="ghost" size="sm" data-leaks-show="" onClick={() => p.onShow(list[0]!.field)}>
          {t('parts.leakShow')}
          <ArrowRightIcon aria-hidden="true" />
        </Button>
      }
    >
      <span data-leaks={list.length}>{t('parts.leakNotice', { n: list.length, field })}</span>
    </Notice>
  );
}

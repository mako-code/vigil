/**
 * Upgrading Vigil itself (an agent, several agents, Core): the button that runs the upgrade and the dialog that asks
 * first. The dialog says what happens, step by step; an upgrade across a major version asks the person to have read the
 * Upgrade guide (its link, and a box to tick); a server outside its maintenance windows is upgraded only with "Upgrade
 * now anyway". The run itself follows the run (ExecButton). Settings › Core and a server's page use it.
 *
 *   <UpgradeButton name="UpgradeCore" params={{}} what="Core" from="1.0.0" to="1.1.0" steps={CORE_STEPS()} />
 *   <ComposeNote text={…} line={…} />     Core run by docker compose: the image line its file needs
 */
import { focusWhenScrollable } from '../lib/scroll-focus';
import { useId, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { toast } from '@/etro/ui/toast';
import { AlertIcon, ClockIcon, CopyIcon, RefreshIcon } from '@/etro/ui/icons';
import type { ExecParams } from '../lib/api';
import type { UpdateItem } from '../lib/store';
import { ExecButton } from './run';
import { Notice } from './Notice';
import { Msg, t } from '../i18n';

export const RELEASE_NOTES = '/docs/prologue/release-notes';
export const UPGRADE_GUIDE = '/docs/prologue/upgrade';
export const UPGRADING = '/docs/operations/upgrading';

/** the release line a version is in, as the Upgrade guide names its sections ("1", or "0.2" before 1.0) */
const line = (v: string) => {
  const [maj, min] = v.split('.');
  return maj === '0' ? `0.${min}` : maj!;
};

type UpgradeName = 'UpgradeAgent' | 'UpgradeAgents' | 'UpgradeCore';

export function UpgradeButton<N extends UpgradeName>(p: {
  name: N;
  /** whose: the server, or the servers (the version and the confirmations are added here) */
  params: ExecParams<N>;
  /** what is upgraded, in words: "edge-1's agent", "3 agents", "Core" */
  what: string;
  from?: string;
  to: string;
  crossesMajor?: boolean;
  /** the server is outside its maintenance windows: only "now anyway" */
  outsideWindow?: boolean;
  /** what happens, in order */
  steps: string[];
  /** Core run by docker compose: what to change in its file (composeAdvice's `before`) */
  compose?: { text: string; line: string };
  label?: string;
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'sm' | 'default';
  onStarted?: (u: UpdateItem) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [read, setRead] = useState(false);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const box = useId();
  const ask = () =>
    new Promise<boolean>((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setRead(false);
      setAsking(true);
    });
  const done = (ok: boolean) => {
    answer.current?.(ok);
    answer.current = null;
    setAsking(false);
  };
  const confirmWords = p.outsideWindow ? t('parts.upgradeNowAnyway') : t('parts.upgradeToTo', { to: p.to });
  return (
    <>
      <ExecButton
        name={p.name}
        params={
          {
            ...(p.params as object),
            version: p.name === 'UpgradeAgents' ? undefined : p.to,
            confirm_major: p.crossesMajor ? true : undefined,
            // Core has no maintenance windows of its own: only an agent's upgrade may run outside them
            ...(p.outsideWindow && p.name !== 'UpgradeCore' ? { anyway: true } : {}),
          } as ExecParams<N>
        }
        label={p.label ?? t('parts.upgradeToTo', { to: p.to })}
        icon={<RefreshIcon aria-hidden="true" />}
        variant={p.variant ?? 'outline'}
        size={p.size}
        confirm={ask}
        onStarted={p.onStarted}
      />
      <Dialog open={asking} onOpenChange={(o) => !o && done(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('parts.upgradeWhatToTo', { what: p.what, to: p.to })}</DialogTitle>
            <DialogDescription>
              {p.from ? t('parts.fromFromToTo', { from: p.from, to: p.to }) : t('parts.toTo', { to: p.to })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 text-ui">
            {p.crossesMajor ? (
              <>
                <Notice icon={AlertIcon} tone="warn">
                  <Msg
                    k="parts.thisCrossesAMajorVersion"
                    values={{
                      line: p.from ? line(p.from) : '?',
                      line2: line(p.to),
                      link: (inner) => (
                        <a href={UPGRADE_GUIDE} target="_blank" rel="noopener" className="underline underline-offset-2">
                          {inner}
                        </a>
                      ),
                    }}
                  />
                </Notice>
                <label htmlFor={box} className="flex items-center gap-2">
                  <Checkbox id={box} checked={read} onCheckedChange={(v) => setRead(!!v)} />
                  {t('parts.iHaveReadTheUpgrade')}
                </label>
              </>
            ) : null}
            {p.outsideWindow ? (
              <Notice icon={ClockIcon} tone="warn">
                {t('parts.itIsOutsideItsMaintenance')}
              </Notice>
            ) : null}
            {p.compose ? <ComposeNote text={p.compose.text} line={p.compose.line} /> : null}
            <ol className="grid list-decimal gap-1.5 pl-5 text-foreground">
              {p.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            <p className="text-muted-foreground">
              <a href={RELEASE_NOTES} target="_blank" rel="noopener" className="underline underline-offset-2">
                {t('parts.whatToBrings', { to: p.to })}
              </a>
              {' · '}
              <a href={UPGRADING} target="_blank" rel="noopener" className="underline underline-offset-2">
                {t('parts.howUpgradesWork')}
              </a>
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => done(false)}>
              {t('parts.cancel')}
            </Button>
            <Button disabled={!!p.crossesMajor && !read} onClick={() => done(true)}>
              {confirmWords}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Core run by `docker compose`: its file names the old image after an upgrade from the app, so the next
 * `docker compose up` brings the old version back. The words, and the image line to copy into the file.
 */
export function ComposeNote({ text, line: imageLine }: { text: string; line: string }) {
  const copy = () =>
    void navigator.clipboard
      ?.writeText(imageLine)
      .then(() => toast.success(t('parts.copied'), { timeout: 1200 }))
      .catch(() => {});
  return (
    <Notice
      icon={AlertIcon}
      tone="warn"
      action={
        <Button variant="ghost" size="xs" onClick={copy}>
          <CopyIcon aria-hidden="true" />
          {t('parts.copyTheLine')}
        </Button>
      }
    >
      <span className="grid gap-1.5">
        <span>{text}</span>
        <pre
          ref={focusWhenScrollable}
          className="focus-visible:focus-ring-inset overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-meta"
        >
          {imageLine}
        </pre>
      </span>
    </Notice>
  );
}

/** what an agent upgrade does, for its dialog */
export const AGENT_STEPS = (): string[] => [t('parts.agentStep1'), t('parts.agentStep2'), t('parts.agentStep3'), t('parts.agentStep4')];
/** what Core's upgrade does, for its dialog */
export const CORE_STEPS = (): string[] => [t('parts.coreStep1'), t('parts.coreStep2'), t('parts.coreStep3'), t('parts.coreStep4')];

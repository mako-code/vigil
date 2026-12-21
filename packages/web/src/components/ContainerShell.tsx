/**
 * A shell in a container, or attached to its main process, for a page's tab (a container's Shell, a service's Shell):
 * one line over the terminal (how the connection stands, the mode, the shell, a new shell or attach again, find, the
 * full page), and the terminal down to the window's foot. A container that is not running
 * says so, with how to get a shell. A fresh shell ends when the tab is left; a kept one is the Terminals place's.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/etro/ui/tooltip';
import { FullscreenIcon, RefreshIcon, SearchIcon, TerminalIcon } from '@/etro/ui/icons';
import { A } from '../lib/router';
import { shellOptions } from '../pages/fleet-shared';
import { Empty } from './app-parts';
import { Terminal, TerminalStatus, type TerminalControls, type TerminalState } from './Terminal';
import { t } from '../i18n';

/** the terminal's height: the window's foot less the room above it, never under 320 px */
export function useFootHeight(ref: React.RefObject<HTMLElement | null>, gap = 32, deps: unknown[] = []) {
  const [h, setH] = useState(520);
  useEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (el) setH(Math.max(320, Math.round(window.innerHeight - el.getBoundingClientRect().top - gap)));
    };
    const raf = requestAnimationFrame(fit);
    addEventListener('resize', fit);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', fit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return h;
}

export function ContainerShell(p: {
  /** where the container is: its server, or its app (a service's container) */
  scope: Record<string, string>;
  container: string;
  running: boolean;
  /** a shell (exec) or attached to its main process */
  mode?: 'exec' | 'attach';
  /** offered when the person may do both */
  onMode?: (m: 'exec' | 'attach') => void;
  /** the full page's address for the shell chosen */
  fullHref?: (shell: string) => string;
  fullKey?: string;
  /** what to say when it is not running */
  notRunning?: string;
}) {
  const [shell, setShell] = useState('auto');
  const [st, setSt] = useState<TerminalState>('connecting');
  const [detail, setDetail] = useState('');
  const ctl = useRef<TerminalControls | undefined>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const attach = p.mode === 'attach';
  const h = useFootHeight(frame, 32, [p.running, st === 'failed' && !!detail]);

  if (!p.running)
    return (
      <Empty
        icon={TerminalIcon}
        title={t('container.notRunning2')}
        line={p.notRunning ?? t('container.startTheContainerToV', { what: attach ? 'attach' : 'shell' })}
      />
    );

  const words =
    st === 'connecting'
      ? attach
        ? t('parts.attachingDots')
        : t('parts.connectingDots')
      : st === 'reconnecting'
        ? t('parts.reconnectingDots')
        : st === 'failed' && detail
          ? detail
          : st !== 'open'
            ? attach
              ? t('container.detachedTheContainerCarriesOn')
              : t('container.theShellEnded')
            : attach
              ? t('container.attachedToItsMainProcess')
              : t('container.aFreshShellItEnds');
  const stream = attach
    ? { kind: 'container_attach' as const, params: { ...p.scope, container: p.container } }
    : { kind: 'container_exec' as const, params: { ...p.scope, container: p.container, shell } };

  return (
    <section
      data-mode={p.mode ?? 'exec'}
      aria-label={
        attach
          ? t('container.attachedToContainer', { container: p.container })
          : t('container.aShellInContainer', { container: p.container })
      }
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2">
        {/* how it stands, and what that means, on hover and keyboard focus: the line keeps its room for the controls */}
        <Tooltip>
          <TooltipTrigger
            render={<span tabIndex={0} aria-describedby={hintId} className="rounded-full outline-none focus-visible:focus-ring" />}
          >
            <TerminalStatus state={st} attach={attach} />
          </TooltipTrigger>
          <TooltipContent className="max-w-80">{words}</TooltipContent>
        </Tooltip>
        <span id={hintId} hidden>
          {words}
        </span>
        {p.onMode ? (
          <SegmentedControl
            size="sm"
            value={p.mode ?? 'exec'}
            onValueChange={(v) => p.onMode!(v as 'exec' | 'attach')}
            aria-label={t('container.mode')}
          >
            <SegmentedControlItem value="exec">{t('container.shell')}</SegmentedControlItem>
            <SegmentedControlItem value="attach">{t('container.attach')}</SegmentedControlItem>
          </SegmentedControl>
        ) : null}
        {!attach ? (
          <SegmentedControl size="sm" value={shell} onValueChange={(v) => setShell(String(v))} aria-label={t('container.shell')}>
            {shellOptions(true).map((o) => (
              <SegmentedControlItem key={o.value} value={o.value}>
                {o.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}
        <span className="ms-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => ctl.current?.reconnect()}>
            <RefreshIcon aria-hidden="true" />
            {attach ? t('container.attachAgain') : t('container.newShell')}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('container.findInTheTerminal')}
            title={t('container.findInTheTerminal')}
            onClick={() => ctl.current?.find()}
          >
            <SearchIcon aria-hidden="true" />
          </Button>
          {!attach && p.fullHref ? (
            <A href={p.fullHref(shell)} data-morph-key={p.fullKey} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
              <FullscreenIcon aria-hidden="true" />
              {t('container.fullPage')}
            </A>
          ) : null}
        </span>
      </div>
      {st === 'failed' && detail ? (
        <p role="alert" className="border-b border-border px-3 py-2 text-meta text-destructive-text">
          {detail}
        </p>
      ) : null}
      <div ref={frame} style={{ height: h }}>
        <Terminal
          stream={stream}
          label={
            attach
              ? t('container.attachedToContainer', { container: p.container })
              : t('container.shellInContainer', { container: p.container })
          }
          autofocus
          onState={(s, d) => {
            setSt(s);
            setDetail(d ?? '');
          }}
          controls={(c) => (ctl.current = c)}
        />
      </div>
    </section>
  );
}

/**
 * A sandbox's Terminal tab (SandboxPage.tsx, fetched in a chunk of its own with xterm when the tab opens): a shell in
 * the microVM (msb exec -t) that ends when the tab is left. One line over it (how the connection stands, the shell, a
 * new shell, find), the terminal down to the window's foot, and under it that msb keeps a
 * transcript of the session.
 */
import { useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { RefreshIcon, SearchIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { shellOptions } from '../fleet-shared';
import { useFootHeight } from '../../components/ContainerShell';
import { Terminal, TerminalStatus, type TerminalControls, type TerminalState } from '../../components/Terminal';
import { t } from '../../i18n';

export function SandboxShell(p: { sandbox: string; name: string }) {
  const [shell, setShell] = useState('auto');
  const [st, setSt] = useState<TerminalState>('connecting');
  const [detail, setDetail] = useState('');
  const ctl = useRef<TerminalControls | undefined>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  // the two lines under the terminal stay in view
  const h = useFootHeight(frame, 96);
  // how the connection stands when it is not simply open (connected, the chip says it): what failed, in full
  const words =
    st === 'connecting'
      ? t('parts.connectingDots')
      : st === 'reconnecting'
        ? t('parts.reconnectingDots')
        : st === 'failed' && detail
          ? detail
          : st !== 'open'
            ? t('sandbox.theShellEnded')
            : '';
  return (
    <div className="grid min-w-0 gap-2">
      <section
        aria-label={t('sandbox.shellInName', { name: p.name })}
        className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2">
          <TerminalStatus state={st} />
          <SegmentedControl size="sm" value={shell} onValueChange={(v) => setShell(String(v))} aria-label={t('sandbox.shell')}>
            {shellOptions(true).map((o) => (
              <SegmentedControlItem key={o.value} value={o.value}>
                {o.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {words ? (
            <span
              role="status"
              className={cn(
                'min-w-0 flex-1 basis-48 text-meta text-pretty',
                st === 'failed' ? 'text-destructive-text' : 'text-muted-foreground',
              )}
            >
              {words}
            </span>
          ) : null}
          <span className="ms-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => ctl.current?.reconnect()}>
              <RefreshIcon aria-hidden="true" />
              {t('sandbox.newShell')}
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
          </span>
        </div>
        <div ref={frame} style={{ height: h }}>
          <Terminal
            stream={{ kind: 'sandbox_exec', params: { sandbox: p.sandbox, shell } }}
            label={t('sandbox.shellInName', { name: p.name })}
            autofocus
            onState={(s, d) => {
              setSt(s);
              setDetail(d ?? '');
            }}
            controls={(c) => (ctl.current = c)}
          />
        </div>
      </section>
      {/* what this shell is, and what msb keeps of it: two sentences under the terminal */}
      <p className="grid gap-0.5 px-1 text-meta text-pretty text-muted-foreground">
        <span>{t('sandbox.aShellInNameMsb', { name: p.name })}</span>
        <span>{t('sandbox.msbKeepsATranscriptOf')}</span>
      </p>
    </div>
  );
}

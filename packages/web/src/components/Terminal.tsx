/**
 * A terminal over the live socket: xterm.js dressed in Etro's tokens. Its colours are read from the theme (the screen
 * the page's background, ink `--foreground`, the caret `--mark`, the selection `--selected`, ANSI from the status
 * colours so every colour holds its contrast) and read again when the theme turns. It fits its box and tells the PTY
 * each new size, replays a kept session's screen when the socket comes back, finds text (Mod F), opens links, and can
 * copy what you select. It is a real PTY, which Etro's `terminal` item (a command runner) is not, so xterm stays.
 *
 *   <Terminal stream={{ kind: 'terminal', params: { server, terminal } }} label="…" onState={…} controls={…} />
 */
import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { toast } from '@/etro/ui/toast';
import { CloseIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { connected, openStream, type StreamHandle } from '../lib/live';
import { t } from '../i18n';

export type TerminalState = 'connecting' | 'open' | 'reconnecting' | 'ended' | 'failed';

export interface TerminalStream {
  kind: 'terminal' | 'container_exec' | 'container_attach' | 'sandbox_exec';
  params: Record<string, unknown>;
}

export interface TerminalControls {
  reconnect(): void;
  focus(): void;
  clear(): void;
  find(): void;
  /** type into the session (a command, a key) */
  send(data: string): void;
}

/**
 * The shell a container's image does not have, from what Docker printed when the exec could not start it
 * (`OCI runtime exec failed: … exec: "sh": executable file not found in $PATH`), else undefined.
 */
function missingShell(text: string): string | undefined {
  const m = text.match(/exec failed[^\n]*?exec: "([^"]+)": (?:executable file not found|no such file or directory)/i);
  return m ? m[1] : undefined;
}

// ---------------------------------------------------------------- colours from tokens
let probeCanvas: CanvasRenderingContext2D | null = null;
/** Any CSS colour (oklch, color-mix, a var) as rgba(), which xterm reads. */
function rgba(el: HTMLElement, css: string): string {
  const probe = document.createElement('span');
  probe.style.color = css;
  probe.style.display = 'none';
  el.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  if (/^rgba?\(/.test(resolved)) return resolved;
  // a colour space xterm can't read: let the canvas turn it into pixels
  probeCanvas ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probeCanvas) return resolved;
  probeCanvas.clearRect(0, 0, 1, 1);
  probeCanvas.fillStyle = resolved;
  probeCanvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probeCanvas.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${(a! / 255).toFixed(3)})`;
}

function themeFrom(el: HTMLElement): ITheme {
  const c = (v: string) => rgba(el, v);
  const mix = (a: string, b: string, p: number) => c(`color-mix(in oklab, var(${a}) ${p}%, var(${b}))`);
  return {
    background: c('var(--background)'),
    foreground: c('var(--foreground)'),
    cursor: c('var(--mark)'),
    cursorAccent: c('var(--background)'),
    selectionBackground: c('var(--selected)'),
    selectionInactiveBackground: c('var(--accent)'),
    selectionForeground: undefined,
    black: mix('--muted-foreground', '--background', 60),
    brightBlack: c('var(--muted-foreground)'),
    red: c('var(--destructive-text)'),
    brightRed: c('var(--destructive)'),
    green: c('var(--success-text)'),
    brightGreen: c('var(--success)'),
    yellow: c('var(--warning-text)'),
    brightYellow: c('var(--warning)'),
    blue: c('var(--info-text)'),
    brightBlue: c('var(--info)'),
    magenta: mix('--destructive-text', '--info-text', 50),
    brightMagenta: mix('--destructive', '--info', 55),
    cyan: mix('--info-text', '--success-text', 55),
    brightCyan: mix('--info', '--success', 45),
    white: mix('--foreground', '--muted-foreground', 60),
    brightWhite: c('var(--foreground)'),
  };
}

/** how a terminal's connection stands, as a mark and its word (Running is green) */
const STATE_MARK: Record<TerminalState, MarkStatus> = {
  connecting: 'starting',
  open: 'healthy',
  reconnecting: 'restarting',
  ended: 'stopped',
  failed: 'failed',
};

/** A terminal's state as a chip: Connecting, Connected (Attached), Reconnecting, Ended, Failed. Said once when it changes. */
export function TerminalStatus({ state, attach }: { state: TerminalState; attach?: boolean }) {
  const words: Record<TerminalState, string> = {
    connecting: t('terminal.connecting'),
    open: attach ? t('container.attached') : t('terminal.connected'),
    reconnecting: t('terminal.reconnecting'),
    ended: t('terminal.ended'),
    failed: t('terminal.failed'),
  };
  return (
    <StatusMark
      variant="chip"
      status={STATE_MARK[state]}
      labels={{
        starting: words.connecting,
        healthy: words.open,
        restarting: words.reconnecting,
        stopped: words.ended,
        failed: words.failed,
      }}
      showLabel
    />
  );
}

function fontFrom(el: HTMLElement) {
  const cs = getComputedStyle(el);
  return { family: cs.getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace', size: 13 };
}

export function Terminal(p: {
  stream: TerminalStream | null;
  label: string;
  copyOnSelect?: boolean;
  autofocus?: boolean;
  onState?: (s: TerminalState, detail?: string) => void;
  controls?: (c: TerminalControls) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const handle = useRef<StreamHandle | null>(null);
  const generation = useRef(0);
  const state = useRef<TerminalState>('connecting');
  const [shown, setShown] = useState<TerminalState>('connecting');
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<number | undefined>();
  // the latest props, read from the terminal's own callbacks (made once)
  const props = useRef(p);
  props.current = p;
  const streamKey = JSON.stringify(p.stream);

  const say = (s: TerminalState, detail?: string) => {
    state.current = s;
    setShown(s);
    props.current.onState?.(s, detail);
  };

  const connect = () => {
    handle.current?.close();
    handle.current = null;
    const x = term.current;
    const stream = props.current.stream;
    if (!x || !stream) return;
    const mine = ++generation.current;
    say('connecting');
    let first = true;
    // an exec into an image with no such shell: said plainly, Docker's own words under it
    let head = '';
    let noShell: string | undefined;
    handle.current = openStream(
      stream.kind,
      { ...stream.params, cols: x.cols, rows: x.rows },
      (d: { data?: string; replay?: boolean; exit?: number }) => {
        if (mine !== generation.current) return;
        if (state.current !== 'open') say('open');
        // a kept session shows where it was: start from a clean screen so nothing doubles
        if (d.replay || (first && stream.kind !== 'terminal')) x.reset();
        first = false;
        if (typeof d.data === 'string') {
          if (!noShell && head.length < 4096 && stream.kind.endsWith('_exec')) {
            head += d.data;
            noShell = missingShell(head);
            if (noShell) {
              x.reset();
              x.write(
                `\x1b[1m${t('parts.thisImageHasNoShell', { noShell })}\x1b[0m\r\n\r\n\x1b[2m${head.trim().replace(/\r?\n/g, '\r\n')}\x1b[0m\r\n`,
              );
              say('failed', t('parts.thisImageHasNoShell', { noShell }));
              return;
            }
          }
          x.write(d.data);
        }
        if (d.exit !== undefined && !noShell) x.write(`\r\n\x1b[2m[${t('container.exitedWithCodeCode', { code: d.exit })}]\x1b[0m\r\n`);
      },
      (end) => {
        if (mine !== generation.current) return;
        handle.current = null;
        const shell = noShell ?? (end.error ? missingShell(end.error) : undefined);
        if (shell) say('failed', t('parts.thisImageHasNoShell2', { shell }));
        else if (end.error) {
          term.current?.write(`\r\n\x1b[31m${end.error}\x1b[0m\r\n`);
          say('failed', end.error);
        } else say('ended');
      },
    );
    // a stream that opens quietly (a shell waiting for input) is open once the socket carries it
    setTimeout(() => {
      if (mine === generation.current && handle.current && state.current === 'connecting' && connected() === 'open') say('open');
    }, 700);
  };
  const connectRef = useRef(connect);
  connectRef.current = connect;

  // the terminal itself, made once
  useEffect(() => {
    const el = box.current!;
    const f = fontFrom(el);
    const x = new XTerm({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      fontFamily: f.family,
      fontSize: f.size,
      lineHeight: 1.25,
      letterSpacing: 0,
      scrollback: 10_000,
      macOptionIsMeta: true,
      theme: themeFrom(el),
      allowTransparency: false,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 4.5,
    });
    const fa = new FitAddon();
    const sa = new SearchAddon();
    x.loadAddon(fa);
    x.loadAddon(sa);
    x.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank', 'noopener,noreferrer')));
    x.open(host.current!);
    term.current = x;
    fit.current = fa;
    search.current = sa;
    // what was queued for a frame (a resize, the theme turning) does nothing once the terminal is gone: xterm throws when
    // a disposed terminal is fitted or given options
    let gone = false;
    const later = (fn: () => void) =>
      requestAnimationFrame(() => {
        if (!gone) fn();
      });
    const refit = () => {
      if (gone) return;
      try {
        fa.fit();
      } catch {}
    };
    refit();
    x.onData((data) => handle.current?.input({ data }));
    x.onBinary((data) => handle.current?.input({ data }));
    x.onResize(({ cols, rows }) => handle.current?.input({ resize: { cols, rows } }));
    x.onSelectionChange(() => {
      if (!props.current.copyOnSelect) return;
      const text = x.getSelection();
      if (text) void navigator.clipboard?.writeText(text).then(() => toast.success(t('parts.copied'), { timeout: 900 }));
    });
    sa.onDidChangeResults?.((r) => setFound(r ? r.resultCount : undefined));
    x.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFinding(true);
        return false;
      }
      // Mod+C copies a selection instead of sending ^C
      if (e.type === 'keydown' && e.metaKey && e.key.toLowerCase() === 'c' && x.hasSelection()) {
        void navigator.clipboard?.writeText(x.getSelection());
        return false;
      }
      return true;
    });
    const applyTheme = () => {
      if (gone) return;
      x.options.theme = themeFrom(el);
      const ff = fontFrom(el);
      x.options.fontFamily = ff.family;
      x.options.fontSize = ff.size;
      refit();
    };
    const ro = new ResizeObserver(() => later(refit));
    ro.observe(el);
    // the theme turns: read the tokens again
    const mo = new MutationObserver(() => later(applyTheme));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-pair', 'class', 'style'] });
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => later(applyTheme);
    mq.addEventListener('change', onScheme);
    // fonts arrive after the first paint: measure again
    void document.fonts?.ready.then(() => term.current === x && applyTheme());
    if (props.current.autofocus) x.focus();
    props.current.controls?.({
      reconnect: () => connectRef.current(),
      focus: () => x.focus(),
      clear: () => x.clear(),
      find: () => setFinding(true),
      send: (data) => handle.current?.input({ data }),
    });
    return () => {
      gone = true;
      ro.disconnect();
      mo.disconnect();
      mq.removeEventListener('change', onScheme);
      generation.current++;
      handle.current?.close();
      handle.current = null;
      term.current = null;
      // after what open() queued for its viewport (a timer that reads the renderer): disposed in the same tick, as
      // React's development build does with every effect, the terminal would throw from it
      setTimeout(() => x.dispose(), 0);
    };
  }, []);

  // a new stream (another session, another shell) connects afresh
  useEffect(() => {
    if (!term.current) return;
    term.current.reset();
    connectRef.current();
  }, [streamKey]);

  // the socket dropped: say so; live.ts opens the stream again when it is back
  useEffect(() => {
    let prev = connected();
    return connected.subscribe(() => {
      const c = connected();
      if (c !== 'open' && handle.current && state.current === 'open') say('reconnecting');
      if (c === 'open' && prev !== 'open' && handle.current) {
        say('connecting');
        // the stream opened again with the size it had at first: tell the PTY the size it has now
        setTimeout(() => {
          const x = term.current;
          if (x) handle.current?.input({ resize: { cols: x.cols, rows: x.rows } });
        }, 400);
      }
      prev = c;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const findNext = (q: string, back = false) => {
    if (!search.current || !q) return;
    if (back) search.current.findPrevious(q, { incremental: false });
    else search.current.findNext(q, { incremental: true });
  };
  const closeFind = () => {
    setFinding(false);
    search.current?.clearDecorations();
    term.current?.focus();
  };

  return (
    <div
      ref={box}
      data-state={shown}
      role="group"
      aria-label={p.label}
      className={cn('relative h-full min-h-0 w-full overflow-hidden bg-background', p.className)}
    >
      <div ref={host} className="absolute inset-0 px-3 py-2 [&_.xterm]:h-full [&_.xterm-viewport]:bg-transparent!" />
      {finding ? (
        <div
          className="absolute top-2 right-3 z-10 flex items-center gap-1.5 rounded-md border border-border bg-popover p-1.5 shadow-md"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              closeFind();
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              findNext(query, e.shiftKey);
            }
          }}
        >
          <SearchInput
            size="sm"
            shortcut={null}
            autoFocus
            value={query}
            onValueChange={(v) => {
              setQuery(v);
              findNext(v);
            }}
            placeholder={t('parts.findInTheTerminal')}
            aria-label={t('parts.findInTheTerminal')}
            className="w-56"
          />
          {query && found !== undefined ? (
            <span className="text-meta text-muted-foreground tabular-nums">{t('count.match', { n: found })}</span>
          ) : null}
          <Button variant="ghost" size="icon-sm" aria-label={t('parts.closeFind')} title={t('parts.closeFind')} onClick={closeFind}>
            <CloseIcon aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

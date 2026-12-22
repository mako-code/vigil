/**
 * One terminal at the pane's width and down to the window's foot: a one-line header (the
 * name and what it is attached to, how the connection stands, the shell, copy on select, find, Reconnect and Close
 * session), then the terminal, which takes the rest of the height.
 *
 *   /terminals/server?server=…[&terminal=…]           a kept shell on a server (made if missing, "term" by default)
 *   /terminals/session?server=…&terminal=<agent name> a kept session, any target
 *   /terminals/exec?server=…|app=…&container=…[&shell=…]   a fresh shell in a container, gone when you leave
 *
 * Choosing another shell makes a kept session again with it; a closed session can be opened again under its own name.
 * The line is the morph target of the session's row (`term:<server>:<agent name>`) and of a shell tab's Full page.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Toggle } from '@/etro/ui/toggle';
import { toast } from '@/etro/ui/toast';
import { AlertCircleIcon, ClipboardIcon, CloseIcon, PlayIcon, RefreshIcon, SearchIcon, TerminalIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, read, write, ApiError } from '../lib/api';
import { useList } from '../lib/store';
import { A, go, setQuery, useQuery } from '../lib/router';
import { useTitle } from '../lib/title';
import { Page } from '../components/page';
import { useAsk } from '../components/AskFirst';
import { useFootHeight } from '../components/ContainerShell';
import { Terminal, TerminalStatus, type TerminalControls, type TerminalState, type TerminalStream } from '../components/Terminal';
import { decodeSession, remember, remembered, shellOptions, targetHref, termKey } from './fleet-shared';
import { t, Msg } from '../i18n';

type Session = ReadResult<'ListTerminals'>[number];

export function TerminalPage(p: { kind: string }) {
  const q = useQuery();
  const kind = p.kind === 'exec' || p.kind === 'session' ? p.kind : 'server';
  const serverId = q.get('server') ?? '';
  const appId = q.get('app') ?? '';
  const terminal = q.get('terminal') ?? '';
  const server = useList('Server').find((s) => s.id === serverId);
  const container = q.get('container') ?? '';
  const [shell, setShell] = useState(q.get('shell') ?? (kind === 'exec' ? 'auto' : ''));
  const [state, setState] = useState<TerminalState>('connecting');
  const [detail, setDetail] = useState<string | undefined>();
  const [copyOnSelect, setCopyOnSelect] = useState(() => remembered('vigil.term.copyOnSelect', '0') === '1');
  const ctl = useRef<TerminalControls | undefined>(undefined);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [again, setAgain] = useState(0);
  /** the session's shell is over, or its server no longer has it (Core or the agent started again): only a new one helps */
  const [over, setOver] = useState(false);
  const { ask, Asking } = useAsk();

  // a kept session: make it (server kind) or find it (session kind)
  useEffect(() => {
    if (kind === 'exec') return;
    let gone = false;
    const fail = (e: unknown) => {
      if (gone) return;
      setState('failed');
      setDetail(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
      setSession(null);
    };
    (async () => {
      if (kind === 'server') {
        try {
          const it = await write('CreateTerminal', {
            name: terminal || 'term',
            target: { type: 'Server', params: { server: serverId } },
            command: shell || undefined,
            recreate: shell ? 'DifferentCommand' : 'Never',
          });
          // an answer that is not a session (no name on its agent) says so rather than drawing a page of nothing
          if (!it?.agent_name || !it.target) throw new Error(t('terminal.noSessionFromCore'));
          if (!gone) setSession(it);
        } catch (e) {
          fail(e);
        }
        return;
      }
      let all: Session[];
      try {
        all = await read('ListTerminals', {});
      } catch (e) {
        // the sessions could not be read: said as it is, never "this session has closed"
        return fail(e);
      }
      if (gone) return;
      const it = all.find((x) => x.server_id === serverId && x.agent_name === terminal) ?? null;
      if (!it) {
        setState('failed');
        setDetail(t('terminal.thisSessionHasClosedIts'));
      }
      setSession(it);
    })();
    return () => {
      gone = true;
    };
    // a new shell on a server's kind makes the session again; the session kind changes shell itself (pickShell)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, serverId, terminal, kind === 'server' ? shell : '', again]);

  const stream: TerminalStream | null =
    kind === 'exec'
      ? container
        ? { kind: 'container_exec', params: { ...(appId ? { app: appId } : { server: serverId }), container, shell: shell || 'auto' } }
        : null
      : session
        ? // created_at: a session made again under the same name connects afresh
          { kind: 'terminal', params: { server: session.server_id, terminal: session.agent_name, v: session.created_at } }
        : null;

  const title = kind === 'exec' ? container : (session?.name ?? (terminal || 'term'));
  useTitle(title);
  // known from the address, so the row that opened this page lands in its line at once
  const morphKey =
    kind === 'exec'
      ? `exec:${serverId}:${container}`
      : kind === 'session'
        ? termKey({ server_id: serverId, agent_name: terminal })
        : session
          ? termKey(session)
          : undefined;
  const isAttach = session?.mode === 'attach';

  const pickShell = (v: string) => {
    setShell(v);
    setQuery({ shell: v || null });
    if (kind === 'session' && session) {
      // the same session, made again with this shell
      void write('CreateTerminal', {
        name: session.name,
        target: session.target,
        command: v || undefined,
        recreate: 'DifferentCommand',
        mode: session.mode,
      })
        .then((it) => {
          if (it.agent_name !== session.agent_name) setQuery({ terminal: it.agent_name });
          setAgain((n) => n + 1);
        })
        .catch((e) => toast.error(t('terminal.theShellDidnTChange'), { description: e instanceof ApiError ? e.message : String(e) }));
    }
  };

  const closeSession = async () => {
    const it = session;
    if (!it) return;
    const ok = await ask({
      title: t('terminal.closeName', { name: it.name }),
      body: t('terminal.itsShellEndsAndIts'),
      confirm: t('terminal.closeSession'),
      danger: true,
    });
    if (!ok) return;
    try {
      await write('DeleteTerminal', { target: it.target, terminal: it.name });
      toast.success(t('terminal.closedName', { name: it.name }));
      go('/terminals');
    } catch (e) {
      toast.error(t('terminal.theSessionDidnTClose'), { description: e instanceof ApiError ? e.message : String(e) });
    }
  };

  /** what the terminal says of itself; a kept session that failed is looked for, as a lost connection is no end */
  const onState = (s: TerminalState, d?: string) => {
    setState(s);
    setDetail(d);
    if (kind === 'exec') return;
    setOver(s === 'ended');
    if (s === 'failed' && session)
      read('ListTerminals', {}).then(
        (all) => setOver(!all.some((x) => x.server_id === session.server_id && x.agent_name === session.agent_name)),
        // not known: Reconnect tries the one there was
        () => {},
      );
  };

  // a session that is over, or closed, made again under its own name and target
  const reopen = async () => {
    const d = session ?? { ...decodeSession(serverId, terminal || 'term'), mode: undefined };
    try {
      const it = await write('CreateTerminal', {
        name: d.name,
        target: d.target,
        command: shell && shell !== 'auto' ? shell : undefined,
        mode: d.mode,
        recreate: 'Always',
      });
      setOver(false);
      setDetail(undefined);
      setQuery({ terminal: it.agent_name });
      setAgain((n) => n + 1);
    } catch (e) {
      toast.error(t('terminal.itDidnTOpen'), { description: e instanceof ApiError ? e.message : String(e) });
    }
  };

  const toggleCopy = () => {
    const v = !copyOnSelect;
    setCopyOnSelect(v);
    remember('vigil.term.copyOnSelect', v ? '1' : '0');
    toast(v ? t('terminal.selectingTextCopiesIt') : t('terminal.selectingTextNoLongerCopies'), { timeout: 1400 });
  };

  const link = cn('text-foreground underline underline-offset-4 hover:text-mark');
  const attachedTo: ReactNode =
    kind === 'exec' ? (
      server ? (
        <Msg
          k="terminal.shellInAContainerOn"
          values={{
            name: server.name,
            link: (inner: ReactNode) => (
              <A href={`/servers/${server.id}`} morph={false} className={link}>
                {inner}
              </A>
            ),
          }}
        />
      ) : (
        t('terminal.shellInAContainer')
      )
    ) : session ? (
      <Msg
        k="terminal.sessionOn"
        values={{
          kind: isAttach ? 'attach' : session.target.type === 'Server' ? 'server' : 'other',
          name: `${session.target_name}${session.container ? ` · ${session.container}` : ''}`,
          link: (inner: ReactNode) => (
            <A href={targetHref(session)} morph={false} className={link}>
              {inner}
            </A>
          ),
        }}
      />
    ) : (
      t('terminal.terminal')
    );
  const kept =
    kind === 'exec' ? t('terminal.aFreshShellItEnds') : isAttach ? t('terminal.itsMainProcessWhatYou') : t('terminal.keptOnItsServerIt');
  const closed = (kind === 'session' && session === null) || over;
  const box = useRef<HTMLDivElement>(null);
  const h = useFootHeight(box, 24, [detail && state === 'failed']);

  return (
    <Page kind="list" className="pb-0">
      {/* one line: the terminal gets the height */}
      <div
        data-page-part="0"
        data-morph-key={morphKey}
        data-morph-target={morphKey ? '' : undefined}
        role="group"
        aria-label={t('terminal.terminalActions')}
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-4 pb-3"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <TerminalIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <h1 className="truncate text-title font-semibold text-foreground">{title}</h1>
        </span>
        <span className="min-w-0 truncate text-ui text-muted-foreground" title={kept}>
          {attachedTo}
        </span>
        <span aria-live="polite">
          <TerminalStatus state={state} attach={isAttach} />
        </span>
        {kind !== 'exec' && session ? (
          <code className="hidden max-w-48 truncate font-mono text-meta text-muted-foreground lg:inline" title={session.command}>
            {session.command}
          </code>
        ) : null}
        <span className="ms-auto flex flex-wrap items-center gap-1.5">
          {!isAttach ? (
            <SegmentedControl size="sm" value={shell} onValueChange={(v) => pickShell(String(v))} aria-label={t('terminal.shell')}>
              {shellOptions(kind === 'exec' || (session?.target.type ?? 'Server') !== 'Server').map((o) => (
                <SegmentedControlItem key={o.value || 'default'} value={o.value}>
                  {o.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          ) : null}
          <Toggle
            variant="outline"
            size="sm"
            pressed={copyOnSelect}
            onPressedChange={toggleCopy}
            aria-label={copyOnSelect ? t('terminal.selectingCopiesTurnItOff') : t('terminal.copyWhatYouSelect')}
            title={copyOnSelect ? t('terminal.selectingCopiesTurnItOff') : t('terminal.copyWhatYouSelect')}
          >
            <ClipboardIcon aria-hidden="true" />
          </Toggle>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('terminal.findF')}
            title={t('terminal.findF')}
            onClick={() => ctl.current?.find()}
          >
            <SearchIcon aria-hidden="true" />
          </Button>
          {closed ? (
            <Button size="sm" onClick={() => void reopen()}>
              <PlayIcon aria-hidden="true" />
              {t('terminal.openItAgain')}
            </Button>
          ) : (
            <Button
              variant={state === 'ended' || state === 'failed' ? 'default' : 'outline'}
              size="sm"
              onClick={() => (session === null && kind !== 'exec' ? setAgain((n) => n + 1) : ctl.current?.reconnect())}
            >
              <RefreshIcon aria-hidden="true" />
              {t('terminal.reconnect')}
            </Button>
          )}
          {kind !== 'exec' && session ? (
            <Button variant="outline" size="sm" onClick={() => void closeSession()}>
              <CloseIcon aria-hidden="true" />
              {t('terminal.closeSession')}
            </Button>
          ) : null}
        </span>
      </div>
      {detail && state === 'failed' ? (
        <p
          role="alert"
          className="mx-5 mb-3 flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2 text-ui text-destructive-text"
        >
          <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{detail}</span>
        </p>
      ) : null}
      <div className="px-5" data-page-part="1">
        <div ref={box} style={{ height: h }} className={cn('overflow-hidden rounded-xl border border-border')}>
          <Terminal
            stream={stream}
            label={t('terminal.terminalTitle', { title })}
            copyOnSelect={copyOnSelect}
            autofocus
            controls={(c) => (ctl.current = c)}
            onState={onState}
          />
        </div>
      </div>
      <Asking />
    </Page>
  );
}

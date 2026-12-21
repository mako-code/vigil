import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { containerStart, statusSeconds, type TimedContainer } from './container-start';
import { pollVisible } from './poll';
import { signal } from './signal';
import { t, fmt } from '../i18n';

const time = signal(Date.now());
let viewers = 0;
let stop: () => void;

function subscribe(refresh: () => void) {
  if (viewers++ === 0) stop = pollVisible(1000, async () => time.set(Date.now()));
  const release = time.subscribe(refresh);
  return () => {
    release();
    if (--viewers === 0) stop();
  };
}

const stationary = () => () => {};
const now = () => (viewers ? time() : Date.now());

/** Keep the estimate with its mounted label. The clock only repaints labels whose displayed span changes. */
export function useContainerTime(c?: TimedContainer, inspected?: string) {
  const [previous, setPrevious] = useState(() => containerStart(c, inspected, now()));
  const start = containerStart(c, inspected, now(), previous);
  if (previous !== start) setPrevious(start);
  const span = useSyncExternalStore(start ? subscribe : stationary, () => start && fmt().span((now() - start.at) / 1000));
  return { span, status: span !== undefined ? t('app.upSpan', { span }) : statusWords(c) };
}

export function ContainerStatus({ container, startedAt }: { container: TimedContainer; startedAt?: string }) {
  return useContainerTime(container, startedAt).status;
}

export function ContainerUptime({
  container,
  label,
  fallback = '—',
}: {
  container?: TimedContainer;
  label?: boolean;
  fallback?: ReactNode;
}) {
  const { span, status } = useContainerTime(container);
  return span === undefined ? fallback : label ? status : span;
}

/** Docker's "2 minutes ago" said in the person's language ("vor 2 Min."); undefined when it does not read */
export function dockerAgo(s: string): string | undefined {
  const secs = statusSeconds(`Up ${s.replace(/\s+ago$/i, '')}`); // i18n-ignore: Docker's own words, read back
  const at = Date.now();
  return secs === undefined ? undefined : fmt().ago(at - secs * 1000, at);
}

function statusWords(c: TimedContainer | undefined): string {
  if (!c) return '';
  const ex = /^Exited \((\d+)\)\s*(.*)$/i.exec(c.status ?? '');
  if (ex) {
    const when = dockerAgo(ex[2]!);
    return t('app.exitedWithCodeExV', { ex: ex[1], v: when !== undefined ? `, ${when}` : '' });
  }
  const st = /^(Created|Restarting|Paused|Dead|Removing)\b/i.exec(c.status ?? '')?.[1] ?? c.state ?? c.status ?? '';
  return t('app.dockerState', { state: st.toLowerCase() || 'none' });
}

/** `docker compose ls`'s status ("running(2), exited(1)") in the person's language */
export function composeStatusWords(status: string | undefined): string {
  return (status ?? '')
    .split(/,\s*/)
    .filter(Boolean)
    .map((p) => {
      const m = /^(\w+)\((\d+)\)$/.exec(p.trim());
      return m ? t('server.composeStatus', { state: m[1]!.toLowerCase(), n: Number(m[2]) }) : p;
    })
    .join(', ');
}

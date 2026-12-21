/**
 * An alert's words in the reader's language. Core keeps an alert as its type and data and words it on every read, in
 * every language Vigil speaks (`words`, ListAlerts and GetAlert); this picks the reader's, and follows a change of
 * language at once. An alert without them (a live event before its list is read again) shows the
 * English Core gave (`title`, `body`, `detail`), else its type's name.
 */
import { probeSaid } from '@vigil/shared/i18n/said';
import { locale, tk } from '../i18n';

interface AlertSaid {
  title: string;
  body?: string;
  detail?: string;
}

interface Worded {
  type: string;
  title?: string;
  body?: string;
  detail?: string;
  words?: Partial<Record<string, AlertSaid>>;
}

/** the alert's title, body and detail in the reader's language (`typeWord` names a type when there are no words at all) */
export function alertSaid(a: Worded, typeWord?: (type: string) => string | undefined): AlertSaid {
  const w = a.words?.[locale()];
  if (w?.title) return w;
  return { title: a.title ?? typeWord?.(a.type) ?? a.type, body: a.body, detail: a.detail };
}

/** an uptime probe's error (Core keeps the probe's English) in the reader's language; another text as it is */
export function probeError(e: string | null | undefined): string | undefined {
  if (!e) return undefined;
  const c = probeSaid(e);
  return c ? tk(c.code, c.params, e) : e;
}

/** a failed step's or stage's words: Core's own (a code it kept) in the reader's language, else as written */
export function saidOr(text: string | undefined, coded?: { code?: string; params?: Record<string, unknown> }): string | undefined {
  return coded?.code ? tk(coded.code, coded.params, text) : text;
}

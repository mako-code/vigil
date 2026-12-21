/**
 * The words on screen (t.ts has the language, `t`, `tk`, `fmt`); here what React needs of them: `useWords()` (the
 * app's root reads it, so the window draws again when the language changes or an area's words arrive) and `Msg`, for
 * messages with element parts.
 */
import { Fragment, isValidElement, type ReactNode } from 'react';
import { formatParts } from '@vigil/shared/i18n/message';
import { useValue } from '../lib/signal';
import { catalogs, locale, word, type Key, type Locale } from './t';

export * from './t';

/** The language worn and the catalogs' version: a component that reads it draws again when either changes. */
export function useWords(): { locale: Locale; version: number } {
  const l = useValue(locale);
  const c = useValue(catalogs);
  return { locale: l, version: c };
}

/** a message's values: text and numbers, elements, and for each `<tag>` a function given its inner parts */
type Parts = Record<string, string | number | boolean | null | undefined | ReactNode | ((inner: ReactNode) => ReactNode)>;

/** a message with element parts: `<Msg k="x" values={{ b: (inner) => <b>{inner}</b> }} />` */
export function Msg(p: { k: Key; values?: Parts }) {
  const l = locale();
  const src = word(l, p.k) ?? p.k;
  // a message's parts come as a list (words and elements): each element in a keyed fragment, as React wants a list of
  // children (Children.toArray would not do: React still warns for an element that had no key of its own)
  const keyed = (v: ReactNode) => (Array.isArray(v) ? v.map((x, i) => (isValidElement(x) ? <Fragment key={i}>{x}</Fragment> : x)) : v);
  const values = Object.fromEntries(
    Object.entries(p.values ?? {}).map(([k, v]) => [k, typeof v === 'function' ? (inner: ReactNode) => v(keyed(inner)) : v]),
  );
  return <>{keyed(formatParts(src, values, l) as ReactNode)}</>;
}

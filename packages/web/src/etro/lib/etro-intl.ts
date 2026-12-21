// Etro's words and number formats. Guide: /docs/internationalisation.
import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

type Map_<V> = { readonly [key: string]: V };
export type PluralForms = { [form in "zero" | "one" | "two" | "few" | "many"]?: string } & { other: string };
export type Message = string | PluralForms;
export type MessageTable = Map_<Message>;
export type MessageBundle = { readonly ns: string; readonly tables: Map_<MessageTable> };
export type MessageOverrides = Map_<MessageTable>;
export type MessageValues = Map_<unknown>;
type TextValues = Map_<string | number | bigint | boolean | null | undefined>;

export const DEFAULT_LOCALE = "en";
export const ETRO_LOCALES = ["en", "de"] as const;

const shared = new Map<string, Map<string, Message>>();

export function defineMessages<const T extends Map_<MessageTable>>(ns: string, tables: T): MessageBundle {
  for (const [tag, table] of Object.entries(tables)) {
    const words = shared.get(tag) ?? shared.set(tag, new Map()).get(tag)!;
    for (const k in table) if (!words.has(k)) words.set(k, table[k]!);
  }
  return { ns, tables };
}

export const msg = (source: string): string => source;
export const languageOf = (locale: string) => locale.split("-")[0]!.toLowerCase();

export type Translate = {
  (source: string, values?: TextValues): string;
  (source: string, values: MessageValues): React.ReactNode;
  <S extends string | null | undefined>(source: S, values?: TextValues): S extends string ? string : S;
  readonly locale: string;
  readonly fmt: Formatters;
};

// One per bundle and locale, so it is stable across renders.
const made = new WeakMap<object, Map<string, Translate>>();
export function translator(bundle: MessageBundle | null, locale = DEFAULT_LOCALE, overrides?: MessageOverrides): Translate {
  if (overrides) return build(bundle, locale, overrides);
  const m = made.get(bundle ?? shared) ?? made.set(bundle ?? shared, new Map()).get(bundle ?? shared)!;
  return m.get(locale) ?? m.set(locale, build(bundle, locale)).get(locale)!;
}
function build(bundle: MessageBundle | null, locale: string, overrides?: MessageOverrides): Translate {
  const p = locale.split("-");
  const tags = [...p.map((_, i) => p.slice(0, p.length - i).join("-")), DEFAULT_LOCALE];
  const t = (source: string | null | undefined, values?: MessageValues): React.ReactNode => {
    if (source == null) return source;
    let m = (bundle && overrides?.[bundle.ns]?.[source]) ?? overrides?.["*"]?.[source];
    for (const tag of tags) m ??= bundle?.tables[tag]?.[source] ?? shared.get(tag)?.get(source);
    const n = values?.count;
    const text = typeof (m ??= source) === "string" ? m : (m[typeof n === "number" ? pluralCategory(locale, n) : "other"] ?? m.other);
    const out: unknown[] = [];
    let last = 0;
    for (const x of values ? text.matchAll(/\{([\w$]+)\}/g) : []) {
      if (!(x[1]! in values!)) continue;
      const v = values![x[1]!];
      out.push(text.slice(last, x.index), typeof v === "number" ? plain(locale, v) : v == null ? "" : typeof v === "object" ? v : String(v));
      last = x.index! + x[0].length;
    }
    out.push(text.slice(last));
    return out.every((x) => typeof x === "string") ? out.join("") : React.createElement(React.Fragment, null, ...(out as React.ReactNode[]));
  };
  return Object.assign(t, { locale, fmt: formatters(locale) }) as Translate;
}

const cache = new Map<string, unknown>();
const cached = <T>(key: string, make: () => T): T => (cache.get(key) ?? cache.set(key, make()).get(key)) as T;
const intl =
  <T, O>(C: new (l: string, o?: O) => T) =>
  (locale: string, o?: O): T =>
    cached(C.name + locale + JSON.stringify(o ?? 0), () => new C(locale === "en" ? "en-US" : locale, o)); // US English
export const numberFormat = intl(Intl.NumberFormat);
export const dateTimeFormat = intl(Intl.DateTimeFormat);
export const relativeTimeFormat = intl(Intl.RelativeTimeFormat);
const pluralCategory = (locale: string, n: number) => intl(Intl.PluralRules)(locale).select(n);
const plain = (locale: string, n: number) => (!Number.isFinite(n) || Number.isInteger(n) || languageOf(locale) === "en" ? String(n) : numberFormat(locale, { useGrouping: false, maximumFractionDigits: 20 }).format(n));

// Fixed for en and de, so server and browser agree.
const SHORT: Map_<string[]> = { en: ["Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec", "Sun|Mon|Tue|Wed|Thu|Fri|Sat"], de: ["Jan.|Feb.|März|Apr.|Mai|Juni|Juli|Aug.|Sept.|Okt.|Nov.|Dez.", "So.|Mo.|Di.|Mi.|Do.|Fr.|Sa."] };

/** Weekdays from Sunday, as Date.getDay counts. */
export const calendarNames = (locale: string) =>
  cached("names" + locale, () => {
    const fixed = SHORT[languageOf(locale)]?.map((s) => s.split("|"));
    // 2021-08-01 was a Sunday.
    const f = (o: Intl.DateTimeFormatOptions, n: number, at: (i: number) => number) => Array.from({ length: n }, (_, i) => dateTimeFormat(locale, { ...o, timeZone: "UTC" }).format(at(i)));
    const [month, day] = [(i: number) => Date.UTC(2021, i, 15), (i: number) => Date.UTC(2021, 7, 1 + i)];
    return { monthsShort: fixed?.[0] ?? f({ month: "short" }, 12, month), monthsLong: f({ month: "long" }, 12, month), weekdaysShort: fixed?.[1] ?? f({ weekday: "short" }, 7, day) } as const;
  });

type NumberOptions = Intl.NumberFormatOptions;
const make = (locale: string) => {
  const lang = languageOf(locale);
  const names = calendarNames(locale);
  const num = (o?: NumberOptions) => numberFormat(locale, o);
  return {
    locale,
    names,
    numberFormat: num,
    number: (n: number, o?: NumberOptions) => num(o).format(n),
    fixed: (n: number, digits: number) => (lang === "en" ? n.toFixed(digits) : num({ minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false, signDisplay: "negative" }).format(n)),
    currency: (amount: number, currency: string, o?: NumberOptions) => num({ style: "currency", currency, ...o }).format(amount),
    // n is already ×100: "12.5%", "12,5 %".
    percent: (n: number, digits?: number) => (lang === "en" ? `${digits === undefined ? n : n.toFixed(digits)}%` : num({ style: "percent", minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 20, useGrouping: false }).format(n / 100)),
  };
};
export type Formatters = ReturnType<typeof make>;
export const formatters = (locale = DEFAULT_LOCALE): Formatters => cached("fmt" + locale, () => make(locale));

"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
// Guide: /docs/internationalisation.
import * as React from "react";
import { DEFAULT_LOCALE, formatters, translator, type Formatters, type MessageBundle as Bundle, type MessageOverrides as Overrides, type Translate } from "@/etro/lib/etro-intl";

export * from "@/etro/lib/etro-intl";

type State = { readonly locale: string; readonly overrides?: Overrides };
const NONE: State = { locale: DEFAULT_LOCALE };
const Ctx = React.createContext<State>(NONE);

export type EtroLocaleProviderProps = { locale?: string; messages?: Overrides; children: React.ReactNode };

/** The same locale on server and client; never navigator.language while rendering. */
export function EtroLocaleProvider({ locale, messages, children }: EtroLocaleProviderProps) {
  const parent = React.useContext(Ctx);
  const active = locale ?? parent.locale;
  // A parent's words fit its language only.
  const inherited = active === parent.locale ? parent.overrides : undefined;
  const value = React.useMemo(() => {
    const keys = new Set([...Object.keys(inherited ?? {}), ...Object.keys(messages ?? {})]);
    return { locale: active, overrides: inherited && messages ? Object.fromEntries([...keys].map((ns) => [ns, { ...inherited[ns], ...messages[ns] }])) : (inherited ?? messages) };
  }, [active, inherited, messages]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useEtroLocale = (): Formatters => formatters(React.useContext(Ctx).locale);

export function useProvidedLocale(): string | undefined {
  const state = React.useContext(Ctx);
  return state === NONE ? undefined : state.locale;
}

export function useEtroMessages(bundle: Bundle): Translate {
  const { locale, overrides } = React.useContext(Ctx);
  return React.useMemo(() => translator(bundle, locale, overrides), [bundle, locale, overrides]);
}

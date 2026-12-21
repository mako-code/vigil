import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

export type UseDebouncedValueOptions = {
  /** Longest a changing value may wait, in ms. Keeps results flowing while someone types without pause. */
  maxWait?: number;
};

/**
 * The value, once it has stopped changing for `delay` ms. The first render returns the value as is.
 * With `maxWait`, a value that keeps changing still commits at least that often.
 */
export function useDebouncedValue<T>(value: T, delay = 300, { maxWait }: UseDebouncedValueOptions = {}): T {
  const [debounced, setDebounced] = React.useState(value);
  const pendingSince = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (Object.is(value, debounced)) {
      pendingSince.current = null;
      return;
    }
    const now = Date.now();
    pendingSince.current ??= now;
    const wait = maxWait === undefined ? delay : Math.max(0, Math.min(delay, pendingSince.current + maxWait - now));
    const id = setTimeout(() => {
      pendingSince.current = null;
      setDebounced(() => value);
    }, wait);
    return () => clearTimeout(id);
  }, [value, debounced, delay, maxWait]);

  return debounced;
}

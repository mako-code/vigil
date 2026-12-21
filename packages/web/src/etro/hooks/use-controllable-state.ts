import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// The bundler writes it in. Typed here for apps without Node's types.
declare const process: { env: { NODE_ENV?: string } };

const useIsoLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

export type UseControllableStateParams<T> = {
  /** The controlled value. Pass `undefined` to leave the state uncontrolled. */
  value?: T;
  /** The initial value when uncontrolled. */
  defaultValue: T;
  /** Called with the next value whenever it changes, in both modes. */
  onChange?: (value: T) => void;
  /** Component and prop names used in the development warning, such as "Tabs" and "value". */
  name?: string;
  prop?: string;
};

export type SetControllableState<T> = (next: T | ((prev: T) => T)) => void;

/**
 * State that a parent may control. When `value` is defined the parent owns it, and the setter only
 * calls `onChange`. Otherwise the hook keeps its own state, seeded from `defaultValue`.
 * The setter is stable, accepts an updater function, and skips `onChange` when nothing changed.
 * In development it warns once when a component switches between controlled and uncontrolled.
 */
export function useControllableState<T>({
  value,
  defaultValue,
  onChange,
  name = "Component",
  prop = "value",
}: UseControllableStateParams<T>): [T, SetControllableState<T>] {
  const controlled = value !== undefined;
  const [internal, setInternal] = React.useState(defaultValue);
  const current = controlled ? (value as T) : internal;

  const latest = React.useRef(current);
  const controlledRef = React.useRef(controlled);
  const onChangeRef = React.useRef(onChange);
  useIsoLayoutEffect(() => {
    latest.current = current;
    controlledRef.current = controlled;
    onChangeRef.current = onChange;
  });

  const wasControlled = React.useRef(controlled);
  const warned = React.useRef(false);
  React.useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    if (wasControlled.current !== controlled && !warned.current) {
      warned.current = true;
      const from = wasControlled.current ? "controlled" : "uncontrolled";
      const to = controlled ? "controlled" : "uncontrolled";
      console.error(
        `${name} is changing the ${from} prop "${prop}" to be ${to}. ` +
          `Decide between controlled and uncontrolled for the lifetime of the component: ` +
          `pass "${prop}" every render (use null, not undefined, for "empty"), or pass only a default.`,
      );
    }
    wasControlled.current = controlled;
  }, [controlled, name, prop]);

  const setValue = React.useCallback<SetControllableState<T>>((next) => {
    const prev = latest.current;
    const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
    if (Object.is(resolved, prev)) return;
    // Updated now so a second call in the same event builds on this one.
    latest.current = resolved;
    if (!controlledRef.current) setInternal(() => resolved);
    onChangeRef.current?.(resolved);
  }, []);

  return [current, setValue];
}

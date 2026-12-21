import * as React from "react";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";

export type UseIntervalOptions = {
  /** Stop ticking. Resuming starts a fresh interval; missed ticks are not replayed. */
  paused?: boolean;
  /** Stop ticking while the tab is hidden. Default false. */
  pauseWhenHidden?: boolean;
  /** Also run the callback each time the interval starts or resumes, such as on returning to the tab. */
  immediate?: boolean;
};

/**
 * Calls `callback` every `delay` ms. `delay: null` or `paused` stops it. The callback is read from a
 * ref, so a new function each render never restarts the timer; only delay and pause state do.
 */
export function useInterval(
  callback: () => void,
  delay: number | null,
  { paused = false, pauseWhenHidden = false, immediate = false }: UseIntervalOptions = {},
): void {
  const saved = React.useRef(callback);
  React.useEffect(() => {
    saved.current = callback;
  });

  const visible = usePageVisibility();
  const running = delay !== null && !paused && (!pauseWhenHidden || visible);

  React.useEffect(() => {
    if (!running || delay === null) return;
    if (immediate) saved.current();
    const id = setInterval(() => saved.current(), Math.max(0, delay));
    return () => clearInterval(id);
  }, [running, delay, immediate]);
}

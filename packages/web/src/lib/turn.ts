/**
 * A slow answer belongs to the choice it was asked for. `useTurn(...choice)` gives a function that is called as the
 * asking starts; what it returns says, once the answer is there, whether that choice still stands:
 *
 *   const turn = useTurn(env, format);
 *   const go = async () => { const mine = turn(); const v = await ask(env); if (mine()) show(v); };
 *
 * A choice changed and changed back is a new one, and nothing stands once the part has left the page.
 */
import { useCallback, useEffect, useRef } from 'react';

export function useTurn(...choice: unknown[]) {
  const key = JSON.stringify(choice);
  const at = useRef({ key, n: 0 });
  if (at.current.key !== key) at.current = { key, n: at.current.n + 1 };
  useEffect(
    () => () => {
      at.current = { ...at.current, n: at.current.n + 1 };
    },
    [],
  );
  return useCallback(() => {
    const { n } = at.current;
    return () => at.current.n === n;
  }, []);
}

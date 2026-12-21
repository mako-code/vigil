import { useMemo, useSyncExternalStore } from 'react';

/** Follow breakpoint crossings without a render for every pixel of a resize. */
export function useMediaQuery(query: string) {
  const media = useMemo(() => {
    const list = window.matchMedia(query);
    return {
      matches: () => list.matches,
      subscribe(changed: () => void) {
        list.addEventListener('change', changed);
        return () => list.removeEventListener('change', changed);
      },
    };
  }, [query]);
  return useSyncExternalStore(media.subscribe, media.matches);
}

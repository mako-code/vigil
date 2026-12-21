import { lazy } from 'react';
import { wordsReady } from './t';

export class ViewLoadError extends Error {}

async function translated<T>(load: () => Promise<T>): Promise<T> {
  try {
    const view = await load();
    await wordsReady();
    return view;
  } catch (cause) {
    throw new ViewLoadError('Unable to load view', { cause });
  }
}

/** A tab or dialog can bring its own message areas after the route has loaded. */
export const lazyTranslated: typeof lazy = (load) => lazy(() => translated(load));

/**
 * Share a single import between link preloading and React's use(). Mark a preloaded view as fulfilled so
 * React can show it in the first frame. A failed module import stays failed until a document reload.
 */
export function preloadable<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (pending) return pending;
    const loading = translated(load).then((value) => {
      Object.assign(loading, { status: 'fulfilled', value });
      return value;
    });
    pending = loading;
    return loading;
  };
}

import { signal } from './signal';

/** A browser preference shared across tabs for one signed-in account. */
export function browserPreference<T>(name: string, initial: T, parse: (raw: unknown) => T) {
  const value = signal(initial);
  const key = (account: string) => `vigil:${name}:${account}`;

  function read(account: string) {
    try {
      const raw = localStorage.getItem(key(account));
      return raw === null ? initial : parse(JSON.parse(raw));
    } catch {
      return initial;
    }
  }

  function watch(account: string) {
    value.set(read(account));
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key === key(account)) value.set(read(account));
    };
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      value.set(initial);
    };
  }

  function save(account: string, next: T | null) {
    try {
      if (next === null) localStorage.removeItem(key(account));
      else localStorage.setItem(key(account), JSON.stringify(next));
    } catch {
      return false;
    }
    value.set(next ?? initial);
    return true;
  }

  return { value, read, watch, save };
}

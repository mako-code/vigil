import { hrefOf, TYPE_OF_SLUG } from './paths';
import { store } from './store';

interface Recent {
  path: string;
  title: string;
}

const KEEP = 8;
const key = () => `vigil:recent:${store.user()?.id ?? ''}`;
let unsaved: { key: string; items: Recent[] } | undefined;

function saved(): Recent[] {
  const account = key();
  if (unsaved?.key === account) return unsaved.items;
  try {
    const list = JSON.parse(localStorage.getItem(account) ?? '[]');
    if (Array.isArray(list)) return list.filter((x) => typeof x?.path === 'string' && typeof x.title === 'string').slice(0, KEEP);
  } catch {}
  return [];
}

function resource(path: string) {
  const end = path.lastIndexOf('/');
  const slug = path.slice(1, end);
  const id = path.slice(end + 1);
  if (id === 'new' || !Object.hasOwn(TYPE_OF_SLUG, slug)) return;
  const type = TYPE_OF_SLUG[slug];
  return { type, item: store.find(type, id) };
}

/** Resolve resource names from the current fleet. A resource no longer in view has no shortcut. */
export function recent(): Recent[] {
  return saved().flatMap((entry) => {
    const ref = resource(entry.path);
    if (!ref) return [entry];
    return ref.item ? [{ path: hrefOf(ref.type, ref.item.id), title: ref.item.name }] : [];
  });
}

export function remember(path: string, title: string) {
  if (path === '/' || !title || !store.user()?.id) return;
  const ref = resource(path);
  if (ref) {
    if (ref.item) path = hrefOf(ref.type, ref.item.id);
    title = '';
  }
  const list = saved();
  if (list[0]?.path === path && list[0].title === title) return;
  const items = [{ path, title }, ...list.filter((x) => x.path !== path)].slice(0, KEEP);
  try {
    localStorage.setItem(key(), JSON.stringify(items));
    unsaved = undefined;
  } catch {
    unsaved = { key: key(), items };
  }
}

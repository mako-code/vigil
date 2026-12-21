import { RESOURCE_TYPES, type ResourceType } from '@vigil/shared';
import { browserPreference } from './browser-preference';
import { store } from './store';
import { onLive } from './live';

type Pin = { type: ResourceType; id: string };
const saved = browserPreference<Pin[]>('pins', [], (raw) => {
  if (!Array.isArray(raw)) return [];
  const unique = new Map<string, Pin>();
  for (const pin of raw) {
    if (!RESOURCE_TYPES.includes(pin?.type) || !pin.id || typeof pin.id !== 'string') continue;
    unique.set(`${pin.type}:${pin.id}`, { type: pin.type, id: pin.id });
  }
  return [...unique.values()];
});

export const pins = saved.value;

export function watchPins(account: string) {
  const stop = saved.watch(account);
  const off = onLive((event) => {
    // A missing list entry may just be hidden from this account. Only a deletion retires its pin.
    if (event.type !== 'resource' || !event.deleted) return;
    const pin = pins().find(({ type, id }) => type === event.target.type && id === event.target.id);
    if (pin) update(account, pin, false);
  });
  return () => {
    off();
    stop();
  };
}

export function setPinned(type: ResourceType, id: string, pin: boolean) {
  const account = store.user()?.id;
  return account ? update(account, { type, id }, pin) : false;
}

function update(account: string, { type, id }: Pin, pin: boolean) {
  const next = saved.read(account).filter((x) => x.type !== type || x.id !== id);
  if (pin) next.unshift({ type, id });
  return saved.save(account, next.length ? next : null);
}

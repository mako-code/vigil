import { browserPreference } from './browser-preference';
import { bindingsFrom, boundKeys, type Bindings } from './go-keys';
import { placesToOpen } from './places';

export const navigationKeys = browserPreference<Bindings>('go-keys', {}, bindingsFrom);

export function availableKeys() {
  const available = new Set(placesToOpen().map((place) => place.href));
  return boundKeys(navigationKeys.value()).filter((g) => available.has(g.href));
}

/**
 * The choices of a field that holds another thing's id (the server an app runs on). The person's list has only what
 * they may view, so an id that is saved but not in it keeps a choice of its own, named by `hidden` and never by the
 * raw id: the field says what it holds, and saving leaves it as it is. Pure.
 */
export interface PickOption {
  value: string;
  label: string;
}

export function withHidden(options: PickOption[], ids: (string | undefined)[], hidden: string): PickOption[] {
  const missing = [...new Set(ids)].filter((id): id is string => !!id && !options.some((o) => o.value === id));
  return [...missing.map((value) => ({ value, label: hidden })), ...options];
}

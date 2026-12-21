import { signal } from './signal.ts';

/** Only a complete read establishes a baseline. Live events can still arrive after a failed read. */
export interface Snapshot {
  at: number;
  error: unknown;
}

export const initialSnapshot: Snapshot = { at: 0, error: null };
export const snapshot = () => signal(initialSnapshot);
export const current = ({ at, error }: Snapshot) => !!at && error == null;

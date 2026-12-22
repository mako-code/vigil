/**
 * The event bus: everything that changes (an update's logs, a resource's state, a server's stats, an alert)
 * is published here, and the browser socket forwards each event to the clients allowed to see it.
 */
import type { Run, VigilEvent } from '@vigil/shared';
import { log } from './log.ts';

export type BusEvent =
  | Exclude<VigilEvent, { type: 'run' }>
  /** inside Core a run is whole, its output too; the browsers' socket sends it without (ws.ts) */
  | { type: 'run'; run: Run }
  /** a session ended (signed out, revoked, gone idle): never sent to a browser; its sockets close and its reveal grant goes */
  | { type: 'session_revoked'; session_id: string; user_id: string }
  /** an account was deactivated: never sent to a browser; every socket and stream of that person closes, key-opened ones too */
  | { type: 'user_deactivated'; user_id: string };

type Listener = (e: BusEvent) => void;

class Bus {
  private listeners = new Set<Listener>();
  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(e: BusEvent) {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch (err) {
        log.error('bus listener failed', err);
      }
    }
  }
}

export const bus = new Bus();

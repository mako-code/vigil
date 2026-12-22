/**
 * An action's failure said in a snackbar stays until it is read; once the same action goes through, the old
 * failure is wrong, so it goes. `failed(key, …)` tells the failure (replacing that action's earlier one) and
 * `succeeded(key)` takes it away. The key names the action: a write and its target, a form's submit.
 */
import { toast, type ToastOptions } from '@/etro/ui/toast';

const shown = new Map<string, string>();

export function failed(key: string, o: { title: string; body?: string; action?: ToastOptions['action'] }) {
  const was = shown.get(key);
  if (was !== undefined) toast.dismiss(was);
  shown.set(key, toast.error(o.title, { description: o.body, timeout: 0, priority: 'high', ...(o.action ? { action: o.action } : {}) }));
}

export function succeeded(key: string) {
  const was = shown.get(key);
  if (was === undefined) return;
  toast.dismiss(was);
  shown.delete(key);
}

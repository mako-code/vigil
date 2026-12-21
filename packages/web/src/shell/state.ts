/**
 * What the window opens from anywhere: the command bar (⌘K) and the shortcut sheet (Shift+/); and the page the person
 * was on before Settings (the settings navigation's "Back to Vigil" goes there; the Dashboard when there was none).
 */
import { signal } from '../lib/signal';

export const omniOpen = signal(false);
export const keysOpen = signal(false);
export const outside = signal('/');

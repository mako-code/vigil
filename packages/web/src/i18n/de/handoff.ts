/** handoff: German (docs/i18n/GLOSSARY.de.md); every key of en/handoff.ts. */
import type en from '../en/handoff';

export default {
  'handoff.continue': "Weiter zu GitHub",
  'handoff.line': "Vigil leitet dich zu GitHub weiter. Dort bestätigst du die App und kommst danach hierher zurück.",
  'handoff.title': "Die GitHub App wird erstellt",
} satisfies Partial<Record<keyof typeof en, string>>;

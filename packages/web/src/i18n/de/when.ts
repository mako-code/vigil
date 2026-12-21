/** when: German (docs/i18n/GLOSSARY.de.md); every key of en/when.ts. */
import type en from '../en/when';

export default {
  'when.d': "Tg.",
  'when.h': "Std.",
  'when.m': "Min.",
  'when.s': "s",
} satisfies Partial<Record<keyof typeof en, string>>;

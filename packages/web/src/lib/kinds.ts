/** i18n-dynamic: state. (components/StateMark.tsx stateWord reads `state.<the state>`) */
/**
 * A resource type in words, in the person's language (`kind.*` messages): a label standing alone (`kindName`,
 * `kindNames`), a word in a list (`kindWord`, `kindWords`), a count (`kindCount`). Never a word for a sentence: a
 * message that says a type takes the type itself (`t('app.noNounWithThatId', { type })`) and selects on it, one branch
 * per type with its own article and case (docs/i18n/GLOSSARY.de.md › Sätze mit Platzhaltern). The nouns' gender and
 * forms are in @vigil/shared/i18n/nouns; `node scripts/i18n/select.mjs` writes such a select from them, and
 * scripts/i18n-check.mjs renders every one for every type.
 */
import { EXECUTIONS } from '@vigil/shared';
import { t, tk } from '../i18n';

export const kindName = (type: string) => t('kind.name', { type });
export const kindNames = (type: string) => t('kind.names', { type });
export const kindWord = (type: string) => t('kind.word', { type });
export const kindWords = (type: string) => t('kind.words', { type });
export const kindCount = (type: string, n: number) => t('kind.count', { type, n });
/**
 * Every execution's meta (`EXECUTIONS`) with its label in the person's language (`op.<Name>`), read when it is shown:
 * the same object for every other field.
 */
export const EXEC_META: Record<string, any> = Object.fromEntries(
  Object.entries(EXECUTIONS as Record<string, { label: string }>).map(([k, m]) => [
    k,
    Object.defineProperty({ ...m }, 'label', { get: () => tk(`op.${k}`, undefined, m.label), enumerable: true }),
  ]),
);

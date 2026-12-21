/** forms: German (docs/i18n/GLOSSARY.de.md); every key of en/forms.ts. */
import type en from '../en/forms';

export default {
  'forms.follow': "{n, plural, =0 {Folgen} one {Folgen · # neue Zeile} other {Folgen · # neue Zeilen}}",
  'forms.keepName': "{name} behalten",
  'forms.newRuns': "{n, plural, one {# neuer Run} other {# neue Runs}}",
  'forms.notSet': "Nicht festgelegt",
  'forms.off': "Aus",
  'forms.on': "An",
  'forms.view': "Ansicht",
  'forms.viewOptions': "Wie das Log angezeigt wird",
} satisfies Partial<Record<keyof typeof en, string>>;

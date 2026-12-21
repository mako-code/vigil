/** seeded: German (docs/i18n/GLOSSARY.de.md); every key of en/seeded.ts. */
import type en from '../en/seeded';

export default {
  'seeded.globalAutoUpdate': "Pullt und aktualisiert die Apps, die nach Updates suchen oder sich selbst aktualisieren.",
  'seeded.localServer': "Core verwaltet Docker auf diesem Host über den lokalen Agenten.",
  'seeded.pullAndRedeploy': "Pullen und neu deployen",
  'seeded.rotateKeys': "Schlüssel erneuern",
  'seeded.rotateServerKeys': "Erneuert die Schlüssel aller verbundenen Server, bei denen das automatische Erneuern eingeschaltet ist.",
} satisfies Partial<Record<keyof typeof en, string>>;

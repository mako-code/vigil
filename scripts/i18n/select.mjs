#!/usr/bin/env node
/**
 * Writes a select on a resource type, one branch per type, from the nouns' gender and forms
 * (packages/shared/src/i18n/nouns.ts; docs/i18n/GLOSSARY.de.md › Sätze mit Platzhaltern):
 *
 *   node scripts/i18n/select.mjs de "{Kein} {N} mit dieser ID"      → {type, select, Server {Kein Server mit dieser ID} …}
 *   node scripts/i18n/select.mjs de "{der} {adj:neu} {N:name}" kind  → a select on `kind`
 *   node scripts/i18n/select.mjs en "No {N} yet"
 *
 * German: an article by its masculine form names its case ({der} {den} {dem} {des}, {ein} {einen} {einem} {eines},
 * {kein}…, {dieser} {diesen} {diesem} {dieses:gen}, {sein}…, {jeder}…; a capital writes a capital), {adj:neu} the
 * adjective with the ending the article before it needs, {N} the noun in a sentence („Kanal“), {N:name} its name
 * standing alone („Benachrichtigungskanal“), {N:gen}, {N:pl}, {N:pl:dat}. English: {a}/{A}, {N}, {N:name}, {N:pl},
 * {N:Pl}. Anything else (a `{name}`) is kept as written.
 */
import { typeSelect } from '../../packages/shared/src/i18n/nouns.ts';

const [lang, template, param = 'type'] = process.argv.slice(2);
if ((lang !== 'en' && lang !== 'de') || !template) {
  console.error('usage: node scripts/i18n/select.mjs <en|de> "<template>" [param]');
  process.exit(2);
}
console.log(typeSelect(lang, template, param));

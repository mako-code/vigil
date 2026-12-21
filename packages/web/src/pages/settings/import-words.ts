/**
 * What Settings › Import's parts share: the session as Core answers it, and how its codes become words. The importer may
 * name the tools it imports from (a person picks their source by name): their names are product names, the same in
 * every language.
 */
import type { ImportOutcome, ImportPreview, ImportRow, ImportSource, ImportWarning } from '@vigil/shared';
import { ArchiveIcon, BanIcon, BranchIcon, CpuIcon, KeyRoundIcon, TagIcon } from '@/etro/ui/icons';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { hrefOf } from '../../lib/paths';
import { t, tk } from '../../i18n';

// i18n-dynamic: importer.warn., importer.detail., importer.target., importer.group., importer.source., importer.status., importer.choice., importer.name., importer.keyHelp., importer.addressHelp., importer.check., importer.tool.

/** a server the import made or matched, and whether Vigil's agent is on it (GetImportPreview) */
export interface ImportServer {
  row: string;
  server_id: string;
  name: string;
  connected: boolean;
  was_at: string;
  made: boolean;
}
/** a session's preview; GetImportPreview adds what its runs did and its servers */
export type Preview = ImportPreview & {
  outcomes?: ImportOutcome[];
  handed?: string[];
  running?: boolean;
  servers?: ImportServer[];
};

/** a tool's name (a product's: the same in every language) */
export const toolName = (s: ImportSource) => tk(`importer.name.${s}`);
/** what a reference to a secret looks like, in the words that name one */
const REF = '${{ secrets.NAME }}';
export const warnWords = (w: ImportWarning) => tk(`importer.warn.${w.code}`, { ref: REF, ...w.params });
/** what is only said (no work for the person): quiet, never amber */
export const QUIET = new Set([
  'valuesToSecrets',
  'variablesRewritten',
  'endpointSecret',
  'imageFromBuild',
  'alreadyImported',
  'sharedValues',
  'envLayered',
]);
/** a row's kind: the source's own word, shown as it is, except the words Vigil gives what a folder holds */
const KIND_WORDS: Record<string, () => string> = { Folder: () => t('importer.kind.folder'), 'Env file': () => t('importer.kind.envFile') };
export const kindWords = (kind: string) => KIND_WORDS[kind]?.() ?? kind;
export const detailWords = (r: ImportRow) => (r.detail ? tk(`importer.detail.${r.detail.code}`, r.detail.params ?? {}) : '');

/** what a row becomes, drawn */
export const TARGET_ICON: Record<string, Icon> = {
  ...TYPE_ICON,
  Secret: KeyRoundIcon,
  GitAccount: BranchIcon,
  RegistryAccount: ArchiveIcon,
  Tag: TagIcon,
  BuildMachine: CpuIcon,
  none: BanIcon,
};

/** where what a row became lives (a resource's page, or the settings page that lists it) */
export const hrefFor = (d: { type: string; id: string }) =>
  ({
    Secret: '/secrets',
    GitAccount: '/settings/providers',
    RegistryAccount: '/settings/providers',
    Tag: '/settings/tags',
    BuildMachine: '/settings/builds',
  })[d.type] ?? (hrefOf(d.type, d.id) === '/' ? '/settings' : hrefOf(d.type, d.id));

/** what came over and can be handed over (the old tool stops managing it) */
export const handable = (p: Preview) =>
  (p.outcomes ?? []).filter(
    (o) => (o.status === 'imported' || o.status === 'merged' || o.status === 'already') && p.rows.find((r) => r.id === o.row)?.hand_over,
  );

/** how many rows still to import want a look (a warning that asks something of the person) */
export const warnedOf = (p: Preview) => p.rows.filter((r) => !r.done && r.warnings.some((w) => !QUIET.has(w.code))).length;

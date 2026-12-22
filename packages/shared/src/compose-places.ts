/**
 * What compose does with a value by where it stands in a compose file: splits it into words (a command), or takes a list
 * or a map there. Through anchors too: `x-app: &app` with a `command` is one where a service merges `*app`. The agent has
 * the same in Go (internal/text/places.go).
 */
import type { YamlPlace } from './yaml-scalars.ts';

/** `l`: a list, `m`: a map, `lm`: either */
type Takes = 'l' | 'm' | 'lm';
export interface ComposeRole {
  /** a command written as one string, which compose splits into words itself */
  command: boolean;
  /** it is used where it is no command as well */
  other: boolean;
  takes: string;
}

const LISTS =
  'cache_from cache_to cap_add cap_drop command configs device_cgroup_rules devices dns dns_opt dns_search entrypoint env_file expose external_links gpus group_add label_file links platforms ports post_start pre_stop profiles secrets security_opt tags tmpfs volumes volumes_from';
const MAPS =
  'blkio_config build credential_spec deploy develop extends healthcheck logging networks.* provider storage_opt ulimits ulimits.* depends_on.* logging.options networks.*.driver_opts deploy.placement deploy.resources deploy.restart_policy deploy.rollback_config deploy.update_config deploy.resources.limits deploy.resources.reservations build.ulimits';
const EITHER =
  'annotations depends_on environment extra_hosts labels models networks sysctls build.additional_contexts build.args build.extra_hosts build.labels build.ssh deploy.labels';
const MORE_LISTS =
  'healthcheck.test networks.*.aliases networks.*.link_local_ips deploy.placement.constraints deploy.placement.preferences deploy.resources.reservations.devices build.cache_from build.cache_to build.entitlements build.no_cache_filter build.platforms build.secrets build.tags develop.watch post_start.*.command post_start.*.environment pre_stop.*.command pre_stop.*.environment';
/** lists whose items may be maps (an item is '' below its list) */
const ITEMS = 'ports volumes secrets configs env_file post_start pre_stop build.secrets develop.watch deploy.placement.preferences';
/** by the keys under a service */
const SERVICE = new Map<string, Takes>([
  ...`${LISTS} ${MORE_LISTS}`.split(' ').map((k) => [k, 'l'] as const),
  ...`${MAPS} ${ITEMS.replaceAll(/(?= |$)/g, '.')}`.split(' ').map((k) => [k, 'm'] as const),
  ...`${EITHER} post_start.*.environment pre_stop.*.environment`.split(' ').map((k) => [k, 'lm'] as const),
]);
/** by the keys under a network, a volume, a secret or a config of the file */
const SHARED = new Map<string, Takes>([
  ['', 'm'],
  ['driver_opts', 'm'],
  ['ipam', 'm'],
  ['ipam.config', 'l'],
  ['ipam.options', 'm'],
  ['labels', 'lm'],
]);
const TOP = ['services', 'networks', 'volumes', 'secrets', 'configs'];

/** names further down than this are nothing compose reads as a command, a list or a map */
const DEEPEST = 8;
/** how many places are looked at for one text: aliases of aliases could be more than anybody can count */
const MOST = 1_000_000;

function takesAt(names: string[]): Takes | '' {
  const [top, , ...rest] = names;
  if (!TOP.includes(top!)) return '';
  if (names.length <= 2) return names.at(-1) ? 'm' : '';
  const find = (keys: string[]) => (top === 'services' ? SERVICE : SHARED).get(keys.join('.'));
  return find(rest) ?? (rest.length > 1 && rest.at(-1) ? find([rest[0]!, '*', ...rest.slice(2)]) : undefined) ?? '';
}
const isCommand = (names: string[]) =>
  names[0] === 'services' &&
  ['command', 'entrypoint'].includes(names.at(-1)!) &&
  (names.length === 3 || (names.length === 5 && ['post_start', 'pre_stop'].includes(names[2]!)));

/** Tells the role of a place of one text: any, once the text's aliases are too many to follow. */
export function composeRoles(): (at: YamlPlace) => ComposeRole {
  let left = MOST;
  return (at) => {
    const role: ComposeRole = { command: false, other: false, takes: '' };
    const see = (names: string[]) => {
      if (isCommand(names)) role.command = true;
      else if (!names[0]?.startsWith('x-')) role.other = true;
      role.takes += takesAt(names);
    };
    /** every way from the top of the file down to `from` and on through `below` */
    const follow = (from: YamlPlace, below: string[], hops: number) => {
      let names = below;
      for (let p: YamlPlace | undefined = from; ; p = p.up) {
        if (--left < 0) return;
        if (!p?.up) return see(names);
        if (hops < DEEPEST) for (const use of p.uses ?? []) follow(use, names, hops + 1);
        if (names.length === DEEPEST) return void (role.other = true);
        names = [p.name, ...names];
      }
    };
    follow(at, [], 0);
    return left < 0 ? { command: true, other: true, takes: '' } : role;
  };
}

/** Whether a text is a whole YAML list (`[a, b]`) or map (`{a: b}`) on one line: its brackets and quotes all close. */
export function flowCollection(v: string): 'l' | 'm' | undefined {
  if (v[0] !== '[' && v[0] !== '{') return undefined;
  const open: string[] = [];
  /** where a value may begin: a quote there opens one */
  let fresh = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if (c === '[' || c === '{') {
      if (open.length === 100) return undefined;
      open.push(c === '[' ? ']' : '}');
      fresh = true;
    } else if (c === ']' || c === '}') {
      if (open.pop() !== c) return undefined;
      if (!open.length) return i === v.length - 1 ? (c === ']' ? 'l' : 'm') : undefined;
      fresh = false;
    } else if (fresh && (c === '"' || c === "'")) {
      for (i++; i < v.length && (v[i] !== c || (c === "'" && v[i + 1] === c)); i++) if (c === "'" ? v[i] === c : v[i] === '\\') i++;
      fresh = false;
    } else if (c === '#' && (v[i - 1] === ' ' || v[i - 1] === '\t')) return undefined;
    else if (c === ',') fresh = true;
    else if (c === ':') fresh = /[ \t]/.test(v[i + 1] ?? '') || /["']/.test(v[i - 1]!);
    else if (c !== ' ' && c !== '\t') fresh = false;
  }
  return undefined;
}

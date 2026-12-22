/**
 * What went wrong, in plain words, for an alert's body (modules/alerts.ts describe()): Docker's and compose's own
 * failure texts ("…driver failed programming external connectivity on endpoint shop-front-1 (4c50d…): Bind for
 * 0.0.0.0:23866 failed: port is already allocated") said as a person would ("Port 23866 is already in use on local
 * (front could not start)"), a dialer's error said where it stands ("nothing answers at 10.0.0.5:8461"), and anything
 * else as it was, never cut in the middle of a word. The raw text is given back beside the words, for the alert's
 * technical detail. Pure: no Core state, so it is tested on its own (test/alert-words.test.ts).
 */
import { clipWords, plainErrorsIn } from '@vigil/shared';
import { coreText } from '@vigil/shared/i18n/core';
import type { Locale } from '@vigil/shared/i18n/locales';

/** the longest an alert's line of what went wrong runs before it ends, at a word, with an ellipsis */
export const WORDS_MAX = 240;

export interface Where {
  /** the server (or swarm) it happened on */
  server?: string;
  /** the compose project its containers are named after (an app's), to name a service from its container */
  project?: string;
}

const quoteless = (s: string) => s.replace(/^["'/]+|["',.:]+$/g, '');

/** a compose container's service: "shop-front-1" in project "shop" is "front" */
function serviceOf(container: string, project?: string): string {
  let s = container.replace(/^\//, '');
  if (project && s.startsWith(`${project}-`)) s = s.slice(project.length + 1);
  else if (project && s.startsWith(`${project}_`)) s = s.slice(project.length + 1);
  return s.replace(/[-_]\d+$/, '');
}

/** a path on the agent (its apps' folders, its caches) said by the file's own name: "…/agent/apps/web/compose.yaml" → "compose.yaml" */
const withoutAgentPaths = (t: string) => t.replace(/(?:\/[^\s:'"/]+)+\/(?:apps|\.cache|builds|repos)\/[^\s:'"/]+\/([^\s:'"]+)/g, '$1');

/** Docker's and compose's common failures in plain words (in `lang`), or undefined for one Vigil has no words for. */
export function dockerWords(text: string, w: Where = {}, lang: Locale = 'en'): string | undefined {
  const t = String(text ?? '');
  const L = (code: string, params: Record<string, unknown> = {}) => coreText(code, params, lang);
  const on = w.server ? L('alert.docker.on', { server: w.server }) : '';
  // docker without its compose plugin reads "compose" as nothing it knows and stops at our first option
  if (/unknown shorthand flag: 'p' in -p|docker: 'compose' is not a docker command|unknown command: docker compose/.test(t))
    return L('alert.docker.composeMissing', { on });
  // a compose file that is not YAML: "failed to parse /…/apps/web/compose.yaml: go-yaml load error in parser
  // (while parsing a block mapping) at L2.C3-L4.C4: did not find expected key", or "yaml: line 4: did not find …"
  const parse = /failed to parse ([^\s:]+):\s*(.*)$/m.exec(t) ?? /(?:^|\s)(?:([\w./-]+\.ya?ml):\s*)?yaml: (line \d+: .*)$/m.exec(t);
  if (parse) {
    const file = (parse[1] ?? 'compose.yaml').split('/').pop()!;
    const rest = parse[2]!;
    const lines = [...rest.matchAll(/\bL(\d+)\.C\d+/g)].map((m) => m[1]);
    const line = lines.length ? lines[lines.length - 1] : /line (\d+)/.exec(rest)?.[1];
    const why = rest
      .replace(/^.*?(?:at L\d+\.C\d+(?:-L\d+\.C\d+)?|line \d+):\s*/, '')
      .replace(/^(?:go-yaml|yaml)[^:]*:\s*/, '')
      .replace(/[.\s]+$/, '');
    return line
      ? L('alert.docker.yamlLine', { file, line, why: why || L('alert.docker.notYaml') })
      : `${file}: ${why || L('alert.docker.notYaml')}`;
  }
  // a registry that cannot be reached: 'failed to resolve reference "reg:5999/app:1": … dial tcp [::1]:5999: connect: connection refused'
  const ref = /failed to resolve reference "([^"]+)"/.exec(t);
  if (ref && /dial tcp|no such host|i\/o timeout|connection refused|TLS handshake/.test(t)) {
    const at = /dial tcp (\[[^\]]*\]:\d+|[^\s:]+:\d+)/.exec(t)?.[1];
    return L('alert.docker.registryUnreachable', { ref: ref[1], on, at: at ? L('alert.docker.nothingAnswersAt', { at }) : '' });
  }
  // a published port someone else holds: "Bind for 0.0.0.0:23866 failed: port is already allocated", or
  // "listen tcp4 0.0.0.0:80: bind: address already in use"
  const bind =
    /Bind for (?:\[[^\]]*\]|[\d.]*):(\d+)/.exec(t) ??
    (/address already in use/.test(t) ? /(?:listen \w+ )?(?:\[[^\]]*\]|[\d.]*):(\d+): bind/.exec(t) : null);
  if (bind || /port is already allocated/.test(t)) {
    const port = bind?.[1];
    const endpoint = /on endpoint ([\w.-]+)/.exec(t)?.[1];
    const svc = endpoint ? serviceOf(endpoint, w.project) : undefined;
    return L('alert.docker.portInUse', { port: port ?? 'none', on, svc: svc ? L('alert.docker.couldNotStart', { svc }) : '' });
  }
  // an image a registry would not give: it does not exist, or the registry wants a sign-in
  const denied = /pull access denied for ([^\s,]+)/.exec(t);
  if (denied) return L('alert.docker.pullDenied', { image: quoteless(denied[1]!), on });
  const manifest =
    /manifest for (\S+) not found/.exec(t) ?? /(\S+): manifest unknown/.exec(t.replace(/^.*Error response from daemon:\s*/, ''));
  // Docker 29 / containerd: 'failed to resolve reference "docker.io/library/busybox:9.99": docker.io/library/busybox:9.99: not found'
  const unresolved = /failed to resolve reference "([^"]+)": \S+: not found/.exec(t);
  if (unresolved) return L('alert.docker.noSuchTag', { image: quoteless(unresolved[1]!).replace(/^docker\.io\/(?:library\/)?/, '') });
  if (manifest && !/^manifest$/.test(manifest[1]!)) return L('alert.docker.noSuchTag', { image: quoteless(manifest[1]!) });
  if (/manifest unknown/.test(t)) return L('alert.docker.itsImageNoSuchTag');
  const noImage = /No such image: (\S+)/.exec(t);
  if (noImage) return L('alert.docker.noImage', { image: quoteless(noImage[1]!), on });
  // a network it names that is not there: "network shop-net not found", "declared as external, but could not be found"
  const net =
    /network ([\w.-]+) (?:not found|declared as external, but could not be found)/.exec(t) ?? /No such network: ([\w.-]+)/.exec(t);
  if (net) return L('alert.docker.noNetwork', { net: net[1], on });
  // the disk filled up
  if (/no space left on device/i.test(t)) return L('alert.docker.diskFull', { server: w.server ?? 'none' });
  // a container name another container has: 'The container name "/web" is already in use by container "4c3…"'
  const name = /container name "?\/?([\w.-]+)"? is already in use/.exec(t);
  if (name) return L('alert.docker.nameTaken', { name: name[1], on });
  return undefined;
}

/**
 * A failed step in Vigil's own English ("Verify failed: web exited with code 3, 0 s after the deploy"), as the run and
 * its agent write it, in another language; undefined for what is not one. The step's own error stays as it was said.
 */
function stepWords(t: string, lang: Locale): string | undefined {
  const L = (code: string, params: Record<string, unknown> = {}) => coreText(code, params, lang);
  const m = /^([A-Z][A-Za-z ]{1,40}) failed(?:: ([\s\S]+))?$/.exec(t);
  if (!m) return undefined;
  const why = m[2] ?? '';
  const seen =
    /^(\S+) (?:exited with code (\d+)|is (unhealthy|paused|restarting)(?: \(exit code (\d+)[^)]*\))?), (\d+) s after the deploy$/.exec(why);
  const words = seen
    ? L('alert.docker.sinceDeploy', {
        service: seen[1],
        ended: seen[2] !== undefined ? 'code' : ({ unhealthy: 'sick', paused: 'held' }[seen[3]!] ?? 'loops'),
        code: seen[2] ?? seen[4] ?? '',
        s: Number(seen[5]),
      })
    : why;
  return L('alert.docker.stepFailed', { step: m[1], why: words || 'none' });
}

/**
 * What went wrong, for an alert's body: Docker's words in plain ones, a dialer's error said where it stands, anything
 * else as it is; at most WORDS_MAX long, ending at a word with an ellipsis. `raw` is the text as it came, when the words
 * say it otherwise (the alert's technical detail).
 */
export function whatWentWrong(text: unknown, w: Where = {}, lang: Locale = 'en'): { words: string; raw?: string } {
  const raw = String(text ?? '').trim();
  const t = withoutAgentPaths(raw);
  const d = dockerWords(t, w, lang);
  if (d) return { words: d, raw: withoutAgentPaths(raw) };
  const own = lang === 'en' ? undefined : stepWords(t, lang);
  if (own) return { words: clipWords(own, WORDS_MAX), raw: withoutAgentPaths(raw) };
  const plain = clipWords(plainErrorsIn(t), WORDS_MAX);
  // what was taken out (an agent's path) stays out of the detail too
  return plain === raw ? { words: plain } : { words: plain, raw: withoutAgentPaths(raw) };
}

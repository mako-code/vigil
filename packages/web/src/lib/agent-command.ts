/**
 * The command that starts Vigil's agent on a host, as every page that shows one writes it (Servers › Add a server,
 * Settings › Onboarding keys, Settings › Import): one image, the one of this Core's own version from its release
 * channel (`GetCoreInfo.agent_image`), never `latest` (an agent of another version than its Core is refused or asks
 * for an upgrade). Pure: the words of the first line come from the caller's messages.
 */
export interface CoreForAgent {
  tailscale?: { url?: string };
  version?: string;
  public_url?: string;
  public_key?: string;
  /** `<repository>:<Core's version>`, as the hosts pull it */
  agent_image?: string;
}

/** The agent's image at Core's version. Before Core answered: the default repository, with a version to fill in. */
export const agentImage = (core: CoreForAgent | undefined) =>
  core?.agent_image || `ghcr.io/mako-code/vigil-agent:${core?.version || '<version>'}`;

/**
 * A value as one word of a shell command: as it is when it holds nothing a shell reads, else in single quotes. A
 * server's name can come from another tool (an import): it must never be more than a name where it is pasted.
 */
export const shellWord = (value: string) => (/^[A-Za-z0-9_.:/@%+=,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

/** An outbound agent in Docker: it dials Core with an onboarding key and takes the server of this name. */
export function outboundAgentCommand(o: {
  head: string;
  core_address: string;
  key: string;
  name: string;
  public_key?: string;
  image: string;
}): string {
  return [
    o.head,
    '  -v /var/run/docker.sock:/var/run/docker.sock \\',
    '  -v /proc:/host/proc:ro \\',
    '  -v /etc/vigil:/etc/vigil \\',
    `  -e VIGIL_CORE_ADDRESS=${shellWord(o.core_address)} \\`,
    `  -e VIGIL_ONBOARDING_KEY=${shellWord(o.key)} \\`,
    `  -e VIGIL_CONNECT_AS=${shellWord(o.name)} \\`,
    `  -e VIGIL_CORE_PUBLIC_KEYS=${shellWord(o.public_key ?? '')} \\`,
    '  -e VIGIL_PROC_DIR=/host/proc -e VIGIL_PORT=0 \\',
    `  ${o.image}`,
  ].join('\n');
}

/** Only advertise a private agent route when Core supplies a Tailscale HTTPS origin. */
export function tailnetAddress(core?: CoreForAgent) {
  const url = core?.tailscale?.url || core?.public_url;
  if (!url || !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::[0-9]{1,5})?\/?$/i.test(url) || !URL.canParse(url)) return;
  return new URL(url).origin.replace(/^https:/, 'wss:');
}

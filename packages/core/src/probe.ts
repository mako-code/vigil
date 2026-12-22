/**
 * Where Core may connect for someone (guardHost): the same rules the Go agent's net.probe keeps (agent/internal/probe).
 * Core uses guardHost for every address it fetches; the probes of checks run on the agents.
 *
 * Refused: link-local addresses (169.254.0.0/16, fe80::/10: cloud metadata answers at 169.254.169.254 with the host's
 * credentials); the metadata services' other addresses and names (fd00:ec2::/64, 100.100.100.200,
 * metadata.google.internal; Azure's wire server 168.63.129.16, Google's IPv6 metadata fd20:ce::254,
 * Oracle's 192.0.0.192); unspecified, multicast, reserved and broadcast addresses; any of those inside an IPv6 address
 * that carries an IPv4 one (mapped, compatible, NAT64, 6to4), in any form it is written (read into
 * bytes, checked by subnet). `publicOnly` also refuses private and loopback addresses (for someone else's URLs).
 * A name is resolved once and every address it gives is checked; the caller connects to the checked address.
 */
import dns from 'node:dns';
import net from 'node:net';

const METADATA_NAMES = /^(metadata|metadata\.google\.internal|instance-data|instance-data\.ec2\.internal|metadata\.azure\.internal)\.?$/i;

// addresses are read into bytes and checked by subnet (net.BlockList), whatever form they were written
// in: an IPv6 address that carries an IPv4 one (mapped ::ffff:0:0/96, compatible ::/96, NAT64 64:ff9b::/96 and
// 64:ff9b:1::/48, 6to4 2002::/16) is checked as that IPv4 address too.
const V4_RULES: [string, number, string][] = [
  ['169.254.0.0', 16, 'a link-local address, where cloud metadata answers'],
  ['100.100.100.200', 32, 'a cloud metadata address'],
  // Azure's wire server (the VM's goal state and extension settings) and Oracle Cloud's second metadata
  // address: neither is link-local
  ['168.63.129.16', 32, 'a cloud metadata address'],
  ['192.0.0.192', 32, 'a cloud metadata address'],
  ['0.0.0.0', 8, 'an unspecified address'],
  ['224.0.0.0', 4, 'a multicast address'],
  ['240.0.0.0', 4, 'a reserved or broadcast address'],
];
const V6_RULES: [string, number, string][] = [
  ['::', 128, 'an unspecified address'],
  ['fe80::', 10, 'a link-local address'],
  ['ff00::', 8, 'a multicast address'],
  // AWS's IPv6 instance metadata (fd00:ec2::254) and EKS Pod Identity (fd00:ec2::23)
  ['fd00:ec2::', 64, 'a cloud metadata address'],
  // Google Cloud's IPv6 metadata server (fd20:ce::254)
  ['fd20:ce::', 64, 'a cloud metadata address'],
];
const rules = (xs: [string, number, string][], family: 'ipv4' | 'ipv6') =>
  xs.map(([at, prefix, why]) => {
    const b = new net.BlockList();
    b.addSubnet(at, prefix, family);
    return { b, why };
  });
const V4_BLOCKED = rules(V4_RULES, 'ipv4');
const V6_BLOCKED = rules(V6_RULES, 'ipv6');

/** An IPv6 address as its 16 bytes (a zone id dropped, a dotted IPv4 tail read too), or null. Pure. */
function ipv6Bytes(ip: string): Uint8Array | null {
  const t = ip.replace(/^([^%]*)%.*$/, '$1').toLowerCase();
  if (!net.isIPv6(t)) return null;
  let head = t;
  const tail: number[] = [];
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (dotted) {
    if (!net.isIPv4(dotted[2]!)) return null;
    head = dotted[1]!.endsWith('::') ? dotted[1]! : dotted[1]!.slice(0, -1);
    const [a, b, c, d] = dotted[2]!.split('.').map(Number);
    tail.push((a! << 8) | b!, (c! << 8) | d!);
  }
  const words = (g: string) => (g === '' ? [] : g.split(':').map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN)));
  const gap = head.indexOf('::');
  const left = gap >= 0 ? words(head.slice(0, gap)) : words(head);
  const right = gap >= 0 ? words(head.slice(gap + 2)) : [];
  const fill = 8 - left.length - right.length - tail.length;
  if (fill < 0 || (gap < 0 && fill !== 0)) return null;
  const groups = [...left, ...new Array<number>(fill).fill(0), ...right, ...tail];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

const v4Of = (b: Uint8Array, at: number) => `${b[at]}.${b[at + 1]}.${b[at + 2]}.${b[at + 3]}`;
const zero = (b: Uint8Array, from: number, to: number) => b.subarray(from, to).every((x) => x === 0);

/** The IPv4 address an IPv6 one carries (mapped, compatible, NAT64, 6to4), or null. Pure. */
function embeddedIPv4(b: Uint8Array): string | null {
  // ::ffff:a.b.c.d (mapped), and ::a.b.c.d (compatible; :: and ::1 are themselves)
  if (zero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Of(b, 12);
  if (zero(b, 0, 12) && !(zero(b, 12, 15) && (b[15] === 0 || b[15] === 1))) return v4Of(b, 12);
  // 64:ff9b::/96, the well-known NAT64 prefix, and 64:ff9b:1::/48, the local-use one (the IPv4 in the last 32 bits)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && (zero(b, 4, 12) || (b[4] === 0 && b[5] === 1)))
    return v4Of(b, 12);
  // 2002:aabb:ccdd::/48, 6to4
  if (b[0] === 0x20 && b[1] === 0x02) return v4Of(b, 2);
  return null;
}

/** Why an address may not be probed, or null when it may. Every textual form of IPv4 and IPv6 is read. */
export function refusedAddress(ip: string): string | null {
  const v4 = (a: string) => V4_BLOCKED.find((r) => r.b.check(a, 'ipv4'))?.why ?? null;
  if (net.isIPv4(ip)) return v4(ip);
  const b = ipv6Bytes(ip);
  if (!b) return 'an address that could not be read';
  const full = [...Array(8).keys()].map((i) => ((b[i * 2]! << 8) | b[i * 2 + 1]!).toString(16)).join(':');
  const why = V6_BLOCKED.find((r) => r.b.check(full, 'ipv6'))?.why;
  if (why) return why;
  const inner = embeddedIPv4(b);
  return inner ? v4(inner) : null;
}
const refusedHere = refusedAddress;

// Vigil: what Core reads from the internet for anyone (an app template source) goes to public addresses only:
// on top of the rules above, never loopback, private, shared (CGNAT), benchmarking or unique-local addresses
const PRIVATE_V4: [string, number, string][] = [
  ['127.0.0.0', 8, 'a loopback address'],
  ['10.0.0.0', 8, 'a private address'],
  ['172.16.0.0', 12, 'a private address'],
  ['192.168.0.0', 16, 'a private address'],
  ['100.64.0.0', 10, 'a shared (carrier-grade NAT) address'],
  ['198.18.0.0', 15, 'a benchmarking address'],
  ['192.0.0.0', 24, 'a protocol assignment address'],
  // the documentation ranges (TEST-NET-1, 2 and 3) route nowhere public
  ['192.0.2.0', 24, 'a documentation address'],
  ['198.51.100.0', 24, 'a documentation address'],
  ['203.0.113.0', 24, 'a documentation address'],
];
const PRIVATE_V6: [string, number, string][] = [
  ['::1', 128, 'a loopback address'],
  ['fc00::', 7, 'a unique-local (private) address'],
  ['fec0::', 10, 'a site-local (private) address'],
  // SIIT (::ffff:0:a.b.c.d) and Teredo carry an IPv4 address a translator or tunnel would reach; the
  // documentation prefix routes nowhere public
  ['::ffff:0:0:0', 96, 'a translated (SIIT) address'],
  ['2001::', 32, 'a Teredo tunnel address'],
  ['2001:db8::', 32, 'a documentation address'],
];
const V4_PRIVATE = rules(PRIVATE_V4, 'ipv4');
const V6_PRIVATE = rules(PRIVATE_V6, 'ipv6');

/** Why an address is not a public one, or null when it is (refusedAddress's rules, then private ranges). Pure. */
export function refusedPublicAddress(ip: string): string | null {
  const base = refusedAddress(ip);
  if (base) return base;
  const v4 = (a: string) => V4_PRIVATE.find((r) => r.b.check(a, 'ipv4'))?.why ?? null;
  if (net.isIPv4(ip)) return v4(ip);
  const b = ipv6Bytes(ip)!;
  const full = [...Array(8).keys()].map((i) => ((b[i * 2]! << 8) | b[i * 2 + 1]!).toString(16)).join(':');
  const why = V6_PRIVATE.find((r) => r.b.check(full, 'ipv6'))?.why;
  if (why) return why;
  const inner = embeddedIPv4(b);
  return inner ? v4(inner) : null;
}

class Refused extends Error {}

/** how names resolve (tests replace it) */
export const probeDns = { lookup: (host: string) => dns.promises.lookup(host, { all: true, verbatim: true }) };

/**
 * The checked address to connect to for a host. Throws Refused, or a DNS error. `publicOnly`: private and loopback
 * addresses are refused too (refusedPublicAddress).
 */
export async function guardHost(host: string, o: { publicOnly?: boolean } = {}): Promise<{ address: string; family: 4 | 6 }> {
  const refusedAddress = o.publicOnly ? refusedPublicAddress : refusedHere;
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    const why = refusedAddress(bare);
    if (why) throw new Refused(why);
    return { address: bare, family: net.isIPv6(bare) ? 6 : 4 };
  }
  if (METADATA_NAMES.test(bare)) throw new Refused('a cloud metadata name');
  if (o.publicOnly && /^localhost\.?$|\.localhost\.?$/i.test(bare)) throw new Refused('a loopback name');
  const found = await probeDns.lookup(bare.replace(/\.$/, ''));
  if (!found.length) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  for (const a of found) {
    const why = refusedAddress(a.address);
    if (why) throw new Refused(why);
  }
  const first = found.find((a) => a.family === 4) ?? found[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

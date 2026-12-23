/** What agents report about a host's Docker and its system: lists, stats and facts, shaped for the UI. */

import type { ResourceType } from './common.ts';

export type ContainerStateStatus =
  'running' | 'created' | 'restarting' | 'removing' | 'paused' | 'exited' | 'dead' | 'stopping' | 'unknown';

export interface PortBinding {
  ip?: string;
  private_port: number;
  public_port?: number;
  type: string;
}
/** Inspections keep engine-specific fields alongside the ones Vigil uses. */
interface InspectionConfig {
  Image?: string;
  Entrypoint?: string[] | null;
  Cmd?: string[] | null;
  WorkingDir?: string;
  User?: string;
  ExposedPorts?: Record<string, unknown> | null;
  Volumes?: Record<string, unknown> | null;
  Env?: string[] | null;
  Labels?: Record<string, string> | null;
  StopSignal?: string;
  StopTimeout?: number | null;
  [key: string]: unknown;
}
export interface ContainerInspection {
  Id: string;
  Name: string;
  Image: string;
  Created?: string;
  State?: { Running?: boolean; StartedAt?: string; [key: string]: unknown };
  RestartCount?: number;
  Config?: InspectionConfig | null;
  HostConfig?: {
    RestartPolicy?: { Name?: string; [key: string]: unknown };
    NetworkMode?: string;
    PortBindings?: Record<string, { HostIp?: string; HostPort?: string; [key: string]: unknown }[] | null> | null;
    Binds?: string[] | null;
    [key: string]: unknown;
  } | null;
  Mounts?: { Type: string; Name?: string; Destination: string; RW: boolean; [key: string]: unknown }[] | null;
  NetworkSettings?: { Networks?: Record<string, unknown> | null; [key: string]: unknown } | null;
  [key: string]: unknown;
}
export interface ImageInspection {
  Id: string;
  Os?: string;
  Architecture?: string;
  Variant?: string;
  Created?: string;
  Size?: number;
  RepoTags?: string[] | null;
  RepoDigests?: string[] | null;
  Config?: InspectionConfig | null;
  [key: string]: unknown;
}
export interface NetworkInspection {
  Id: string;
  Name: string;
  Driver: string;
  Scope: string;
  Created?: string;
  Internal?: boolean;
  Attachable?: boolean;
  EnableIPv6?: boolean;
  IPAM?: { Config?: { Subnet?: string; Gateway?: string; [key: string]: unknown }[] | null; [key: string]: unknown } | null;
  Labels?: Record<string, string> | null;
  Containers?: Record<string, { Name: string; IPv4Address?: string; MacAddress?: string; [key: string]: unknown }> | null;
  [key: string]: unknown;
}
export interface VolumeInspection {
  Name: string;
  Driver: string;
  Scope: string;
  Mountpoint: string;
  CreatedAt?: string;
  Labels?: Record<string, string> | null;
  Options?: Record<string, string> | null;
  [key: string]: unknown;
}
export interface SwarmInspection {
  Spec?: { Labels?: Record<string, string> | null; [key: string]: unknown };
  [key: string]: unknown;
}
interface ContainerSummary {
  id: string;
  name: string;
  image: string;
  image_id: string;
  state: ContainerStateStatus;
  /** "Up 3 hours (healthy)" */
  status: string;
  health?: 'healthy' | 'unhealthy' | 'starting' | 'none';
  created: number;
  ports: PortBinding[];
  networks: string[];
  volumes: string[];
  /** compose project / service from labels */
  project?: string;
  service?: string;
  /** the container the agent runs in (agent/internal/self): Core's own for Core's embedded agent, else the agent's */
  self?: boolean;
}

export interface ContainerListItem extends ContainerSummary {
  server_id?: string;
  server_name?: string;
  labels: Record<string, string>;
}

/** A fleet row identifies its server and visible owner. Labels stay on the single-server result. */
export interface FleetContainer extends ContainerSummary {
  server_id: string;
  server_name: string;
  owner?: { type: ResourceType; id: string; name: string };
  vigil?: 'core' | 'agent';
  swarm_task?: true;
}

export interface ImageListItem {
  id: string;
  tags: string[];
  digests: string[];
  size: number;
  created: number;
  /** number of containers using it */
  in_use: number;
  dangling: boolean;
}
export interface NetworkListItem {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  attachable: boolean;
  ipam_subnets: string[];
  containers: number;
  in_use: boolean;
  created: number;
}
export interface VolumeListItem {
  name: string;
  driver: string;
  mountpoint: string;
  scope: string;
  created: number;
  size?: number;
  in_use: boolean;
  labels: Record<string, string>;
}
export interface ComposeProject {
  name: string;
  status: string;
  compose_files: string[];
  /** a Vigil App that owns it, if any */
  app_id?: string;
}
export interface ImageHistoryItem {
  id: string;
  created: number;
  created_by: string;
  tags: string[];
  size: number;
  comment: string;
}

export interface SystemLoadAverage {
  one: number;
  five: number;
  fifteen: number;
}
export interface DiskUsage {
  mount: string;
  file_system: string;
  used_gb: number;
  total_gb: number;
}
export interface NetworkUsage {
  name: string;
  /** bytes per second since the last sample */
  ingress_bps: number;
  egress_bps: number;
}
export interface SystemStats {
  ts: number;
  cpu_perc: number;
  /** per logical core */
  cpu_cores: number[];
  load_average: SystemLoadAverage;
  mem_total_gb: number;
  mem_used_gb: number;
  mem_free_gb: number;
  mem_buff_cache_gb: number;
  mem_zfs_arc_gb: number;
  swap_total_gb: number;
  swap_used_gb: number;
  disks: DiskUsage[];
  /** where the host has disks mounted that an agent in a container cannot read */ disks_unseen?: string[];
  disk_read_bps: number;
  disk_write_bps: number;
  network: NetworkUsage[];
  network_ingress_bps: number;
  network_egress_bps: number;
  /** seconds */
  uptime: number;
}
export interface SystemInformation {
  name?: string;
  os?: string;
  kernel?: string;
  core_count?: number;
  logical_core_count?: number;
  host_name?: string;
  cpu_brand?: string;
  terminals_disabled: boolean;
  container_terminals_disabled: boolean;
  /** false when the agent runs with Docker off (VIGIL_DOCKER=off): sandboxes, host terminals and stats only. Left out: Docker on. */
  docker?: boolean;
  docker_version?: string;
  compose_version?: string;
  arch?: string;
  total_mem_gb?: number;
}
export interface SystemProcess {
  pid: number;
  /** the user it runs as (from ps; not read from /proc) */
  user?: string;
  name: string;
  exe: string;
  cmd: string[];
  start_time: number;
  cpu_perc: number;
  mem_mb: number;
  disk_read_kb: number;
  disk_write_kb: number;
}
export interface ContainerStats {
  id: string;
  name: string;
  cpu_perc: number;
  mem_used_mb: number;
  mem_limit_mb: number;
  mem_perc: number;
  net_rx_bps: number;
  net_tx_bps: number;
  block_read_bps: number;
  block_write_bps: number;
  pids: number;
}
export interface FleetContainerStats extends ContainerStats {
  server_id: string;
}

export interface DockerEvent {
  ts: number;
  type: string;
  action: string;
  actor_id: string;
  actor_name?: string;
  attributes: Record<string, string>;
  server_id?: string;
}

export interface NetworkTopology {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  attachable: boolean;
  ingress: boolean;
  subnets: string[];
  gateways: string[];
  labels: Record<string, string>;
  containers: { id: string; name: string; ipv4?: string; ipv6?: string; mac?: string }[];
}

export interface VolumeUser {
  id: string;
  name: string;
  state: string;
  image: string;
  mounts: { destination: string; rw: boolean }[];
}

// ------------------------------------------------------------------ swarm
export interface SwarmInfo {
  state: string;
  manager: boolean;
  managers: number;
  nodes: number;
  node_id?: string;
  node_addr?: string;
  cluster_id?: string;
  error?: string;
  hostname?: string;
}

export interface SwarmNode {
  id: string;
  hostname: string;
  role: 'manager' | 'worker';
  availability: 'active' | 'pause' | 'drain';
  state: string;
  addr: string;
  leader: boolean;
  manager_reachability?: string;
  engine_version: string;
  labels: Record<string, string>;
  platform: string;
  cpus: number;
  memory_bytes: number;
}
export interface SwarmService {
  id: string;
  name: string;
  image: string;
  mode: 'replicated' | 'global' | 'replicated-job' | 'global-job';
  replicas_running: number;
  replicas_desired: number;
  replicas_completed?: number;
  ports: PortBinding[];
  stack?: string;
  created: number;
  updated: number;
  update_status?: string;
  /** the service's own labels  */
  labels?: Record<string, string>;
}
export interface SwarmTask {
  id: string;
  service_id: string;
  service_name?: string;
  node_id: string;
  node_name?: string;
  slot?: number;
  state: string;
  desired_state: string;
  message: string;
  error?: string;
  image: string;
  container_id?: string;
  updated: number;
}
export interface SwarmStack {
  name: string;
  services: number;
  orchestrator: string;
}
export interface SwarmConfigItem {
  id: string;
  name: string;
  created: number;
  updated: number;
  labels: Record<string, string>;
  template_driver?: string;
  in_use_by: string[];
}

export interface LogLine {
  /** ms since epoch */
  ts?: number;
  stream: 'stdout' | 'stderr';
  text: string;
  /** compose service or container name for merged logs */
  source?: string;
}

// ---------------------------------------------------------------- an image reference's repository and tag
/** An image reference as written, in parts (image-tags.ts `splitImageRef` reads it as a registry does): `repository` as written (registry and path), and its tag and digest. Pure. */
export function imageRefAsWritten(ref: string): { repository: string; tag?: string; digest?: string } {
  const at = ref.indexOf('@');
  const digest = at >= 0 ? ref.slice(at + 1) : undefined;
  const name = at >= 0 ? ref.slice(0, at) : ref;
  const colon = name.lastIndexOf(':');
  const tag = colon > name.lastIndexOf('/') ? name.slice(colon + 1) : undefined;
  return { repository: tag !== undefined ? name.slice(0, colon) : name, tag, digest };
}
/** A repository as Docker reads it: `nginx` is docker.io/library/nginx, `acme/app` docker.io/acme/app; lowercased. Pure. */
export function canonicalRepository(repository: string): string {
  const r = repository
    .trim()
    .toLowerCase()
    .replace(/^index\.docker\.io\//, 'docker.io/');
  const first = r.split('/')[0]!;
  const hasRegistry = r.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  if (hasRegistry) return /^docker\.io\/[^/]+$/.test(r) ? r.replace(/^docker\.io\//, 'docker.io/library/') : r;
  return r.includes('/') ? `docker.io/${r}` : `docker.io/library/${r}`;
}
const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
/**
 * Vigil: the image an app's service runs once a CI says "this was pushed": the service's own repository, as written,
 * with the tag or digest the CI gave (`v2`, `sha256:…`, or a whole reference whose repository is the same one).
 * Never another repository: the caller picks a version, not an image. Pure.
 */
export function imageWithTag(
  configured: string,
  given: string,
  what: { the: string; this: string } = { the: 'The app', this: 'this app' },
): { image: string } | { error: string } {
  const own = imageRefAsWritten(configured.trim());
  if (!own.repository) return { error: `${what.the} has no image to take a new tag of` };
  if (own.repository.includes('$'))
    return { error: `${what.the}’s image is written with a variable, so a new tag cannot be set from outside` };
  const g = given.trim();
  if (!g || g.length > 512 || /\s/.test(g)) return { error: 'image is a tag, a digest or a whole image reference' };
  let tag: string | undefined;
  let digest: string | undefined;
  if (IMAGE_DIGEST.test(g)) digest = g;
  else if (IMAGE_TAG.test(g)) tag = g;
  else {
    const p = imageRefAsWritten(g);
    if (canonicalRepository(p.repository) !== canonicalRepository(own.repository))
      return {
        error: `${p.repository.slice(0, 200)} is not the image ${what.this} runs (${own.repository}): only its tag or digest can be given`,
      };
    tag = p.tag;
    digest = p.digest;
    if (!tag && !digest) return { error: 'The reference names no tag or digest' };
  }
  if (tag !== undefined && !IMAGE_TAG.test(tag)) return { error: 'That is not an image tag (letters, digits, _ . -, at most 128)' };
  if (digest !== undefined && !IMAGE_DIGEST.test(digest)) return { error: 'A digest is sha256: and 64 hex digits' };
  return { image: `${own.repository}${tag ? `:${tag}` : ''}${digest ? `@${digest}` : ''}` };
}

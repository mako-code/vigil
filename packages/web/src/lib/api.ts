/**
 * Talking to Core: read, write and execute by name, as the API defines them. Errors come back as ApiError with
 * Core's own words; `run` wraps an execution with a toast that follows the run to its end.
 */
import { decodeApiResponse } from '@vigil/client';
import { resourceKey, type ResourceType, type Account, type Run, type SessionUser, type SignInInfo, type User } from '@vigil/shared';
import type { Executions, Reads, Writes } from '@vigil/shared/api-calls';
import { answerOf, noAnswer } from './no-answer';
import { t, tk } from '../i18n';

/**
 * A refusal from Core. `message` is in the person's language when Core gave a code (`code` + `params`: the messages
 * `err.*` in `@vigil/shared/i18n/core`). Core gives one for every refusal: what an agent, Docker or a registry said
 * comes under Core's code with their words as `params.detail` (`err.agent.failed`, `err.passedOn`), and a fault in
 * Core is `err.internal` with an id. Only an answer that is not Core's (a proxy's error page) has no code: then
 * `message` gives the status.
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  params?: Record<string, unknown>;
  english: string;
  constructor(status: number, message: string, code?: string, params?: Record<string, unknown>) {
    super(code ? tk(code, params, message) : message);
    this.english = message;
    this.status = status;
    if (code) this.code = code;
    if (params) this.params = params;
  }
}

/**
 * Core did not answer at all: it is down, or the network is (lib/no-answer). An ApiError in the person's language, so
 * a caller that only shows what went wrong says that, never the browser's own "TypeError: Failed to fetch".
 */
class CoreUnreachable extends ApiError {
  constructor(status = 0) {
    super(status, t('parts.readUnreachable'));
  }
}

/** Every request to Core starts here, so one with no answer says the same thing everywhere. */
export const reach = (path: string, init?: RequestInit) =>
  answerOf(
    () => fetch(path, init),
    () => new CoreUnreachable(),
  );

/** what a failed call says: Core's refusal in its words, else the error's own */
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);
/** Core said this session may only set up two-step sign-in (the policy's grace ran out while the app was open) */
let onRestricted: (() => void) | null = null;
export const setRestrictedHandler = (fn: () => void) => (onRestricted = fn);

/** A request to Core: a POST with a JSON body, or a GET without one; a refusal is thrown as an ApiError. */
async function request<T>(path: string, body?: { json: unknown }): Promise<T> {
  const res = await reach(
    path,
    body
      ? {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body.json ?? {}),
        }
      : { credentials: 'same-origin' },
  );
  const reply = await decodeApiResponse(res);
  if (!reply.ok) {
    // 401 is "no session" and nothing else (Core answers a wrong password or code in a re-auth step 403 or 400);
    // a refused sign-in attempt is not a session ending either
    if (res.status === 401 && !/^\/auth\/(login|signup|mfa\/|invite\/)/.test(path)) onUnauthorized?.();
    if (res.status === 403 && reply.code === 'err.policy.setUpTwoStepFirst') onRestricted?.();
    // a proxy's own page while Core is down; a reason in Core's JSON is Core's, with a code or without
    if (reply.invalidJson && noAnswer(res.status, reply.code)) throw new CoreUnreachable(res.status);
    const message = reply.invalidJson
      ? t('shell.invalidApiResponse', { status: res.status })
      : res.status === 202
        ? t('shell.invalidApproval')
        : reply.error;
    throw new ApiError(res.status, message, reply.code, reply.params);
  }
  if (reply.approval) {
    const { approval_request, message, code, params } = reply.approval;
    onApprovalWaits?.(approval_request.id);
    throw new ApprovalWaits(approval_request.id, message, code, params);
  }
  return reply.data as T;
}
const post = <T>(path: string, body: unknown) => request<T>(path, { json: body });

/**
 * A protected app: Core did nothing, a request for it waits for approval. An ApiError in its words (a caller that
 * only shows a refusal says the right thing), told apart by callers that would otherwise report a failure.
 */
export class ApprovalWaits extends ApiError {
  request_id: string;
  constructor(request_id: string, message: string, code?: string, params?: Record<string, unknown>) {
    super(202, message, code, params);
    this.request_id = request_id;
  }
}
let onApprovalWaits: ((request_id: string) => void) | null = null;
export const setApprovalWaitsHandler = (fn: (request_id: string) => void) => (onApprovalWaits = fn);

// ------------------------------------------------------------------ the calls, typed by name (@vigil/shared/api-calls)
/** a read's, write's or execution's name, as Core registers it: a name it does not register fails the typecheck */
export type ReadName = keyof Reads;
type WriteName = keyof Writes;
export type ReadResult<N extends ReadName> = Reads[N]['result'];
export type WriteResult<N extends WriteName> = Writes[N]['result'];
export type ExecuteName = keyof Executions;
type Definition = { params: object; result: unknown };
type ParamsOf<M extends Record<keyof M, Definition>, N extends keyof M> = M[N]['params'];
type ResultOf<M extends Record<keyof M, Definition>, N extends keyof M> = M[N]['result'];
/** A parameter object is always valid. Only an operation without required fields can omit it. */
type Args<M extends Record<keyof M, Definition>, N extends keyof M> =
  [params: ParamsOf<M, N>] | ({} extends ParamsOf<M, N> ? [params?: undefined] : never);
type Call<M extends Record<keyof M, Definition>> = <N extends keyof M & string>(name: N, ...args: Args<M, N>) => Promise<ResultOf<M, N>>;

export function resourceParams<T extends ResourceType>(type: T, id: string) {
  return { [resourceKey(type)]: id } as Reads[`Get${T}`]['params'];
}

export const read: Call<Reads> = <N extends ReadName>(name: N, params: object = {}) => {
  const cached = pendingRead(name, params);
  if (!cached) return post<ReadResult<N>>(`/api/v1/${name}`, params);
  ahead.delete(cached.key);
  return cached.answer;
};

// ------------------------------------------------------------------ reads asked for ahead
/**
 * Reads asked for before the code that needs them runs: a fresh load asks for the first reads of the page it opens on
 * (routes.tsx, lib/router `readFirst`) beside the page's chunk, once Core has said who is signed in. The first `read()`
 * of the same name and params takes that answer (or the read still on its way) instead of asking again: once, and only
 * within AHEAD_MS. `aheadAnswer()` gives a page the answer as it is first drawn (lib/resource), so it is in the window's
 * first frame. Kept in this page's memory only.
 */
const AHEAD_MS = 10_000;
interface Ahead<T = unknown> {
  key: string;
  at: number;
  answer: Promise<T>;
  value?: T;
}
const ahead = new Map<string, Ahead>();
const aheadKey = (name: ReadName, params: object) => `${name}\u0000${JSON.stringify(params)}`;

function pendingRead<N extends ReadName>(name: N, params: object) {
  if (!ahead.size) return undefined;
  // A single map holds all response types. The operation in the key selects the result type.
  const entry = ahead.get(aheadKey(name, params)) as Ahead<ReadResult<N>> | undefined;
  return entry && Date.now() - entry.at <= AHEAD_MS ? entry : undefined;
}

/** Start the read now. Only the consumer reports a failure. */
export async function readAhead<N extends ReadName>(name: N, params: Reads[N]['params']): Promise<void> {
  let entry = pendingRead(name, params);
  if (!entry) {
    const key = aheadKey(name, params);
    entry = { key, at: Date.now(), answer: post<ReadResult<N>>(`/api/v1/${name}`, params) };
    ahead.set(key, entry);
    setTimeout(() => ahead.get(key) === entry && ahead.delete(key), AHEAD_MS);
  }
  try {
    entry.value = await entry.answer;
  } catch {
    // read() takes the original rejected promise.
  }
}

export function aheadAnswer<N extends ReadName>(name: N, params: Reads[N]['params']): ReadResult<N> | undefined {
  return pendingRead(name, params)?.value;
}
export const write: Call<Writes> = (name: string, params: object = {}) => post(`/api/v1/${name}`, params);
/** a write's params, by its name */
export type WriteParams<N extends WriteName> = ParamsOf<Writes, N>;
/** an execution's params, by its name */
export type ExecParams<N extends ExecuteName> = ParamsOf<Executions, N>;
/** an execution and its params, checked together (a bulk action's, a flow's last step) */
export type Execution = { [N in ExecuteName]: { name: N; params: ExecParams<N> } }[ExecuteName];
/** `execute('DeployApp', { app })`: starts it, and answers the run that follows it */
export const execute = <N extends ExecuteName>(name: N, params: ExecParams<N>) => post<Run>(`/api/v1/${name}`, params ?? {});
/**
 * An execution on one resource, from code over every resource type (a list's bulk actions): the name is checked, and
 * the param is the type's key (`{ app: id }`), as every such execution names its target.
 */
export const onResource = (name: ExecuteName, key: string, id: string) => ({ name, params: { [key]: id } }) as Execution;
/** a call by a name only known as it runs (the API reference's Try it): neither its name nor its params are checked here, Core checks both */
export const callByName = <T = unknown>(name: string, params: object) => post<T>(`/api/v1/${name}`, params);

// A successful form can return the user before /auth/me fills in the session details.
// The enrolment screen receives only the fields needed to finish setup.
export type CurrentUser = (User | Account) & Partial<SessionUser>;

export const auth = {
  /** `asked`: the same request already on its way (a fresh load's, lib/early.ts), taken instead of asking again */
  info: async (asked?: Promise<Response>): Promise<SignInInfo> => {
    const response = await (asked ?? fetch('/auth/info'));
    if (!response.ok) throw new Error(`Core answered ${response.status}`);
    const info = await response.json();
    if (!info || typeof info !== 'object') throw new Error('Missing sign-in information');
    return info;
  },
  // signed out is null, which Core answers with a 200; anything else (offline, a proxy's 502 or 404 while Core is down) throws:
  // App says Core can't be reached
  me: (asked?: Promise<Response>): Promise<CurrentUser | null> =>
    (asked ?? fetch('/auth/me', { credentials: 'same-origin' })).then(async (r) => {
      if (!r.ok) throw new Error(`Core answered ${r.status}`);
      return (await r.json()).user ?? null;
    }),
  login: (username: string, password: string) =>
    post<{ user?: User; second_factor?: string[]; ticket?: string; change_password?: boolean }>('/auth/login', { username, password }),
  signup: (username: string, password: string) =>
    post<{ user: User; pending?: boolean; message?: string }>('/auth/signup', { username, password }),
  logout: () => post('/auth/logout', {}),
  post: <T = unknown>(path: string, body: object) => post<T>(`/auth/${path}`, body),
  /** a GET under /auth/ (passkeys, sign-in identities, an invitation): refused as a POST is, with the same session handling */
  get: <T = unknown>(path: string) => request<T>(`/auth/${path}`),
};

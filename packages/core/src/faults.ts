/**
 * Any failure of a call, said as a refusal a person may read (an HttpError: a status, a code, its params), for every
 * surface that answers one (the HTTP API, the MCP server):
 *
 *   - a refusal (HttpError) is said as it is, and so is someone else's answer written for people (PassedOn: a
 *     registry's, S3's, a sign-in provider's…), 502 unless its class says otherwise;
 *   - what a server's agent reported (a container Docker has no such thing as, a pull Docker refused) is the agent's
 *     words under Core's: 404 for what it did not find, 503 when it is not there to ask, 502 for the rest;
 *   - anything else is a fault in Core: the person gets a fixed message and an error id, and the log one line with
 *     that id, where it happened and the stack. Its own message (a database's, a TypeError's) never leaves Core.
 */
import { randomBytes } from 'node:crypto';
import { DOCKER_OFF, RpcError } from '@vigil/shared';
import { log } from './log.ts';
import { PassedOn } from './passed-on.ts';
import { HttpError } from './users.ts';

export function asRefusal(e: unknown, where: string): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof PassedOn) return new HttpError(e.answer_status, { code: 'err.passedOn', params: { detail: e.message } });
  if (e instanceof RpcError) {
    // a server whose agent runs with Docker off (VIGIL_DOCKER=off) refused a Docker call
    if (e.code === DOCKER_OFF) return new HttpError(409, { code: 'err.servers.dockerOffHere' });
    if (e.code === 'disconnected') return new HttpError(503, { code: 'err.agent.notConnected' });
    if (e.code === 'timeout') return new HttpError(503, { code: 'err.agent.timedOut', params: { detail: e.message } });
    const detail = e.message.replace(/^\(HTTP code 404\) /, '');
    if (e.code === 'not_found') return new HttpError(404, { code: 'err.agent.notFound', params: { detail } });
    return new HttpError(502, { code: 'err.agent.failed', params: { detail } });
  }
  const id = randomBytes(4).toString('hex');
  log.error('A call failed with an error Core did not expect', e, { error_id: id, where, stack: e instanceof Error ? e.stack : undefined });
  return new HttpError(500, { code: 'err.internal', params: { id } });
}

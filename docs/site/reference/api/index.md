---
title: API
---

# The API

The app, CLI and integrations use the same calls. Send a `POST` to `/api/v1/<Name>` with a JSON
object. For example, `POST /api/v1/ListApps` with `{}` lists the apps you can see. Each name identifies
one kind of operation and stays stable across releases.

| Kind | HTTP 200 response |
|---|---|
| **Read** | The requested data |
| **Write** | The result of the change |
| **Execution** | A [run](/observability/activity) you can follow while the work continues |

<!--@include: ./_counts.md-->

## Authenticating

Send an [API key](/security/api-keys) and its secret as headers:

```sh
curl -X POST https://vigil.example.com/api/v1/ListApps \
  -H "X-Api-Key: $VIGIL_API_KEY" \
  -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{}'
```

A call acts as the key's account, with its permissions. From a page on Core's own origin, the browser's session works without a key; a call carried by the session cookie from another site is refused. Only an API key or `Authorization: Bearer <session token>` stands in for the cookie: any other `Authorization` header (a proxy's `Basic` sign-in, for example) is ignored, and the cookie's rule applies.

## Params

The body is the call's params as a JSON object; `{}` for a call that takes none (`null`, a number or a list is refused with `400`). A resource is named by its name or its id, whichever you have:

```json
{ "app": "web" }
```

The param that names a thing is its word, in every call on it: `GetApp`, `UpdateApp`, `RenameApp` and `DeleteApp` all take `app` (a blueprint's word is `blueprint`, a notification channel's `channel`); a user is `user`, a group `user_group`, a tag `tag`, an image, network or volume `image`, `network` or `volume`. An Update, an alert or an API key is named by its `id` or `key`.

```json
{ "app": "web", "config": { "verify_s": 30 } }
```

Each call in this reference lists its params, their types, which are required, and what the caller needs.

## Answers and errors

HTTP 200 carries the result described for each call. If an [approval policy](/security/approvals)
holds an action, Core responds with HTTP 202. No change or run has started.

```json
{ "approval_request": { "id": "example", "status": "pending" }, "message": "Waiting for approval" }
```

Pass `approval_request.id` to `GetApprovalRequest` to check the decision. Submitting the action again
can create another request.

Errors include a message in `error`. When available, use `code` and `params` to handle the error
programmatically. The text may change.

```json
{ "error": "limit must be a number", "code": "err.api.paramType", "params": { "field": "limit", "expected": "number" } }
```

Every call's params are checked against the types this reference lists before the call runs. A number or `true`/`false` written as text (`"50"`, `"true"`) is taken as one; a value of another type, a required param left out, or a value outside its list is refused with `400`, and nothing runs:

| Code | Sentence |
|---|---|
| `err.api.paramType` | `id must be text`, `limit must be a number` (`expected`: string, number, integer, boolean, array or object) |
| `err.api.paramMissing` | `app is required` |
| `err.api.paramValue` | `type must be one of: Server, Swarm, App, …` (`allowed`) |
| `err.api.paramWrongType` | `target has the wrong type`: it is none of the shapes the param takes |

`field` names the param, with a dot or an index for one inside another (`target.id`, `changes[2].name`).

| Status | |
|---|---|
| `400` | the params are not right: the sentence says which |
| `401` | not signed in: no key, or a wrong one |
| `403` | not allowed |
| `404` | no such call, or no such resource |
| `409` | busy: "App web is deploying" |
| `413` | the body is over 16 MiB (with or without a `Content-Length`); the connection is closed |
| `415` | a browser's call that is not JSON (`content-type: application/json`) |
| `429` | too many wrong sign-ins from your address: the sentence says how long to wait |
| `500` | something went wrong in Core: `err.internal`, with an `id` its log has on a line with the stack (`docker logs vigil 2>&1 \| grep error_id=<id>`) |
| `502` | the server's agent reported an error: `err.agent.failed`, its words in `detail` (Docker's, for a container or image) |
| `503` | the server it needs is not connected, or did not answer in time |

## Executions

An execution answers at once with its run; the work goes on after. Follow it by asking again:

```sh
curl -s -X POST https://vigil.example.com/api/v1/GetRun \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"id": "6740c2…"}' | jq '.status, .success'
```

A run can be `Queued` or `InProgress`. Once it reaches `Complete`, check `cancelled` and `success` for the outcome. The `logs` array contains the stages in order. When you select several targets with `apps`, `builds` or a `pattern`, each target has its own run under the parent.

## The live socket

Connect to `/ws` with the same headers to receive run updates, state changes and alerts. Each message is JSON. A typical sequence looks like this.

```txt
core → { "t": "hello", "user": … }
core → { "t": "event", "e": { "type": "update_log", "id": "6740c2…", "log_index": 0, "stream": "out", "offset": 0, "text": "Ready\n", … } }
core → { "t": "event", "e": { "type": "run", "run": { "id": "6740c2…", "status": "Complete", … } } }
```

For live alerts, connect first and read [ListAlerts](./observability#ListAlerts) with `query.resolved` set to `false`. Keep the latest event for each ID while the list loads, then apply those events to the result. An open `alert` event carries the same translated text as the list. When `alert.resolved` is true, remove the ID from the open list. Read the list again after a reconnect.

For a live log viewer, connect first and then read `GetRun`. Use `log_index` to locate the stage in `logs`, even when two stages have the same name. The `out` and `err` streams have independent offsets into `stdout` and `stderr`. Each offset counts UTF-16 code units, the same units as JavaScript’s `string.length`.

If a message overlaps text you already have, append only the new part. If there’s a gap or the connection closes, read `GetRun` again. Older Cores can omit both position fields. A complete `run` event contains the final logs and supersedes any older read still in flight.

Every `run` event repeats the logs so far. To follow runs that print a lot, send `{ "t": "runs", "output": false }` once the socket is open. A `run` event then has `steps` instead of `run.logs`: each step without its text, with `out` and `err` saying how much it has printed. The text itself comes in the `update_log` events, and `GetRun` has it whole.

To follow a container’s logs on the same socket, send `{ "t": "stream", "id": "a", "kind": "container_logs", "params": { … } }`. Core replies with `{ "t": "data", "id": "a", "d": … }` until `{ "t": "end", "id": "a" }`. Both `vigil app logs -f` and `vigil ssh` use this protocol.

## OpenAPI

Core serves an OpenAPI 3.1 document at `/openapi.json`. Every operation has a request and response
schema. The document identifies calls that can wait for approval and lists the permission where
applicable. The totals are in `info.x-calls`.

What stays the same between versions, and what a new version may add, is on [Compatibility](/reference/compatibility).

## In the app

Your account menu → **API reference** lists every call in that document. Its header says Core's version and how many reads, writes and executions there are; **Your API keys** opens the **API keys** tab of your account.

- Search by name, purpose, permission or parameter. For example, `user_group` finds calls that accept a group. Select **Reads**, **Writes** or **Executions** to filter by kind. Select the same filter again to clear it.
- Select a call to open its details. The up and down arrow keys move between calls. Copy the address to link to that call, for example `https://vigil.example.com/api?call=read/GetTag`. A lock marks calls reserved for admins.
- **Params** marks required inputs. Expand a field to see its contents or allowed values. **Response fields** shows the result for each HTTP status, including `202` when a call may wait for approval. Exploring a response sends no request.
- Choose **curl** or **TypeScript** to copy an example. Replace the sample values with your own.
- **Try it** runs a read using your current account. Edit the JSON, then select **Run** to inspect the result or the reason Core refused it. Writes and executions can change resources, so they have no **Try it** control.
- **How to call with a key** shows which headers to send.

## From TypeScript

<a href="/vigil-client.ts" download="vigil-client.ts">Download vigil-client.ts</a>
and save it beside the file that imports it. It includes the client and the types for this version
of Core. It works without installing a package. After upgrading Core, download the file again to
pick up changes to the API.

You can also open a call in Vigil's API reference and choose **TypeScript** to download the client
beside the example. Inside the repository, import from `@vigil/client` or run
`node scripts/standalone-client.mts > vigil-client.ts` to produce the same file.

The registered call name determines the parameters and result type. For your own extension, supply
its result type with `vigil.read<MyResult>(name, params)`.

```ts
import { VigilApprovalRequired, VigilClient } from './vigil-client.ts';

const vigil = new VigilClient({
  url: 'https://vigil.example.com',
  key: process.env.VIGIL_API_KEY!,
  secret: process.env.VIGIL_API_SECRET!,
});
const apps = await vigil.read('ListApps', {});
const app = apps.find((item) => item.name === 'web');
if (!app) throw new Error('No app named web');

try {
  const run = await vigil.executeAndWait('DeployApp', { app: app.id }, { timeoutMs: 120_000 });
  if (!run.success) throw new Error(`Deployment failed. See run ${run.id} in Activity.`);
} catch (error) {
  if (!(error instanceof VigilApprovalRequired)) throw error;
  console.log('Waiting for approval', error.request.id);
}
```

- A protected operation can return HTTP 202. The typed methods raise `VigilApprovalRequired`.
  Follow `error.request.id` in [Approvals](/security/approvals). No run has started.
  The error's `request` contains only the ID and pending status. Read `GetApprovalRequest` for details.
  For the original response, use `vigil.call('execute', name, params)`.
- `executeAndWait` has one deadline for submission and polling. It defaults to ten minutes.
  Pass an `AbortSignal` as `options.signal` to stop waiting. An operation already accepted by Core continues.
  Use `waitForRun(id, options)` to resume following it. A completed run can have `success: false`.
- `VigilError` carries the call name, HTTP status, and Core's error code and parameters when available.
  An unexpected HTML page triggers an error even if the proxy returns HTTP 200.

Inside Vigil, a [workflow](/automation/workflows)'s scripts have a client ready as `vigil`.

## The calls

- [Deploying](./deploying): apps, sandboxes, builds and build machines, templates, git and the GitHub App.
- [Fleet](./fleet): servers and agents, onboarding keys, containers, images, networks, volumes, events, swarm, terminals.
- [Automation](./automation): workflows, schedules and blueprints.
- [Security](./security): the audit log, sessions, sign-in providers, the security policy, invitations, provisioning (SCIM), you, users, groups, permissions and roles, API keys and service users, secrets and their environments, the secrets password, the vault key, vulnerability scans.
- [Observability](./observability): alerts, notification channels, checks, Activity.
- [System](./system): Core, backups, tags, what every resource shares, and the rest: git and registry accounts, exports, language, directory sign-in, the MCP server, upgrades.

Every resource type also has the same calls: `List<Type>s`, `ListFull<Type>s`, `Get<Type>`, `Create<Type>`, `Copy<Type>`, `Update<Type>`, `Rename<Type>` and `Delete<Type>`, with its config as described in [Resource configuration](/reference/resources).

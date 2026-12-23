# The Core ↔ agent protocol (protocol 4)

What Core and an agent say to each other, written down from the code: Core speaks it in TypeScript, the agent (`agent/`,
Go) byte for byte the same. Where this page and the code disagree, the code wins and this page is wrong.

The sources: `packages/shared/src/protocol.ts` (frames, methods), `packages/shared/src/node/handshake.ts` (handshake,
channel, liveness, pre-auth limits), `packages/shared/src/node/keys.ts` (keys, fingerprints), `packages/shared/src/rpc.ts`
(RPC, answer caps), the agent's `agent/internal` (`trust`, `keys`, `config` and `cmd/vigil-agent`: its files, trust and
start-up rules; `protocol`: the calls and Docker off), and Core's side in `packages/core/src/agents.ts`,
`local-agent.ts` and the `/agent/ws` route of `packages/core/src/server.ts`. The tests that hold Core's side to this
page are `packages/shared/test/handshake-onboarding.test.ts`, `handshake-protocol.test.ts` and `sealed-frames.test.ts`; the agent's replay
the golden vectors (below).

**Protocol 4 in one paragraph.** A sealed frame's counter is exactly the one after the last, on every
receiver (a frame dropped on the way ends the connection). Everything `ready` says is signed. The transcript is
length-prefixed. Each direction's key has its own HKDF info. A listener says its version only in `ready`, to a dialer
it admitted. Protocol 3 is refused, in words that name the side to upgrade.

**Golden vectors.** `node scripts/agent-vectors.mts` runs the real TypeScript `dial`/`listen` and `RpcPeer` with fixed
randomness and writes every frame both ways to `agent/testdata/vectors.json` (see [The golden vectors](#the-golden-vectors)).
Every byte example on this page is from that file.

## 1. The two ends and who dials

There is one WebSocket per agent. Either side may open it; the side that opened it is the **dialer**, the other the
**listener**. After the handshake both speak the same RPC, whichever dialled.

| Mode | Dialer | Listener | Address |
|---|---|---|---|
| inbound | Core (`startDialer`, agents.ts) | the agent (`VIGIL_PORT`, default 8461) | the server's `address`: `ws://h:p`, `wss://…`; `http(s)://` is turned into `ws(s)://`, a bare `host:port` gets `ws://`. Any path: the agent's listener takes an upgrade on every path |
| outbound | the agent (`VIGIL_CORE_ADDRESS`) | Core | `<VIGIL_CORE_ADDRESS without trailing slashes>/agent/ws` |
| Core's own | Core (local-agent.ts) | the agent Core starts as a child process (`VIGIL_SOCKET`) | a unix socket in a folder of Core's own (0700, the socket 0600): `ws+unix://<path>:/`. Both keys pinned before anything is said: the agent gets Core's (`VIGIL_CORE_PUBLIC_KEYS`), Core trusts only the key in the agent's keys folder, which Core made. Restarted when it dies (1 s, doubling to 30 s); it ends with Core (`VIGIL_EXIT_WITH_STDIN`: its stdin is a pipe Core holds). Core's key is read at every dial and every start: after `RotateCoreKeys` Core dials with the new key, its own agent retires the old one like every other agent, and one started with the old key that refuses the new is started again |

- Text messages only. Every frame is one WebSocket text message: plain JSON during the handshake, base64 after it.
  A receiver takes binary messages too (Node's `ws` hands both over alike).
- No WebSocket extension is needed (permessage-deflate may be negotiated by Node's client; the Go agent turns it off).
- TLS: an agent always checks a `wss://` certificate. Core checks it unless the server's `insecure_tls` is on. Neither
  side follows a redirect. The agent uses no proxy.
- The agent's listener also answers `GET /health` with `{"ok":true}` and 404 to any other plain request. It says no
  version there (anyone who reaches the port may ask); Core learns it in the signed `ready`.

## 2. Keys and their files

Both sides have an **Ed25519** identity. A public key travels as **base64 of its DER SPKI** (44 bytes:
`302a300506032b6570032100` ‖ the 32-byte key), standard alphabet, padded: `MCowBQYDK2VwAyEA…` (60 characters).

| File | Whose | Format | Mode |
|---|---|---|---|
| `<VIGIL_KEYS_DIR>/agent.pem` | the agent's identity | PKCS#8 PEM (`-----BEGIN PRIVATE KEY-----`, 64-column base64) | 0600, written to `…tmp` and renamed |
| `<keys>/agent.pending.pem` | a key the agent proposed (`keys.propose`) and Core has not committed | as above | 0600 |
| `<keys>/trusted_core_keys` | Core keys this agent pinned (first use, `keys.trust_core`) | one key a line, canonical spelling, `\n` after the last | 0600, temp + rename |
| `<keys>/retired_core_keys` | Core keys Core retired (`keys.retire_core`) | as above | 0600 |
| `<VIGIL_DATA_DIR>/keys/core.pem` | Core's identity | PKCS#8 PEM | 0600 |

`<keys>` is `VIGIL_KEYS_DIR`, else `<VIGIL_ROOT_DIR>/keys`; the root is `VIGIL_ROOT_DIR`, else `/etc/vigil` for root,
else `~/.vigil`. A missing `agent.pem` is made at start. A `agent.pending.pem` found at start is kept as the proposal
; one that does not read is no proposal.

**Which Core keys an agent trusts**: the union of `VIGIL_CORE_PUBLIC_KEYS` (comma- or newline-separated) and
`trusted_core_keys`, less every key in `retired_core_keys`. A key is compared in its **canonical spelling** (`coreKey`):
trimmed, at most 200 characters, it must import as an Ed25519 SPKI key, and it is exported again (so `…=`, `…` without
padding, base64url and a trailing newline are one key). One that is no key matches nothing. Retiring never removes the
last trusted key; trusting a retired key again un-retires it. At start the agent says which keys it trusts beyond its
setting, and which keys the setting names that Core retired.

**Trust on first use**: with no key trusted at all, the first Core that completes a handshake is pinned (written to
`trusted_core_keys`) and the agent logs a warning. The start-up rules of §10 decide when that may happen at all.

**Fingerprint** (what people compare): the first 16 bytes of SHA-256 over the **raw 32-byte key** (not the
DER), as eight groups of four lowercase hex digits joined by `:`. Core's key in the vectors:
`MCowBQYDK2VwAyEAMZawu3J4oK+tV+DyDmCQvL3ECttHXYVzS/dGBd0W7JA=` → `4a81:2be4:9ccf:f77e:d136:7c12:c298:8b36`.
Something that is no key gets SHA-256 of whatever Node's base64 decoder makes of it (a stable mark, never an error).

**Key rotation proof**: `keys.propose { challenge }` (16–512 characters) makes a new key, saves it as
`agent.pending.pem` and answers `{ public_key, proof }`, `proof` = base64 Ed25519 signature by the **new** key over
the UTF-8 bytes of `"vigil-key-rotation\n" + challenge`. The prefix makes it useless as a handshake signature (those
sign a 32-byte hash). `keys.commit { public_key }` switches to the pending key only when it is that key.

## 3. The handshake

Four frames, then the channel is sealed. Each side signs a transcript of the whole exchange, so a signature is useless
in any other session, to any other peer, or on the other side, and nothing either side said in clear can be changed on
the way.

```
dialer   → hello { t, role, pub, nonce: n1, eph: E1, name?, enroll?, version, protocol }
listener → hello { t, role, pub, nonce: n2, eph: E2, protocol }                   (nothing signed yet, no version)
dialer   → auth  { t, sig: sign(dialer key, T("dialer")) }
listener   verifies the dialer, decides whether to admit it, derives the channel keys, then
listener → ready { t, sig: sign(listener key, T("listener", ready)), server_id?, enroll?, version }
dialer     verifies the listener's signature over what ready says, then whether it trusts the listener's key
```

The listener authenticates the dialer before it signs anything at all, and before it says its version.

### 3.1 The frames, byte for byte

JSON as `JSON.stringify` writes it: keys in this order, no spaces, fields that are `undefined` left out, no HTML
escaping. (The receiver parses JSON, so the order only matters for the golden vectors.)

| Frame | Keys in order | Notes |
|---|---|---|
| dialer's hello | `t:"hello"`, `role`, `pub`, `nonce`, `eph`, `name`?, `enroll`?, `version`, `protocol` | `name`: Core leaves it out; an agent sends `VIGIL_CONNECT_AS` when set. `enroll: true` only when it holds an onboarding key |
| listener's hello | `t:"hello"`, `role`, `pub`, `nonce`, `eph`, `protocol` | never a name, never enroll, **never a version** (this frame goes to whoever sent a well-formed hello, before they have proven a key) |
| auth | `t:"auth"`, `sig` | |
| ready | `t:"ready"`, `sig`, `server_id`?, `enroll`?, `version` | `version`: the listener's own, always. Core as listener: `server_id` = the server's name (none while enrolling), `enroll: true` while enrolling. All of it is signed (§3.3) |
| reject | `t:"reject"`, `reason` | the listener's refusal, before it closes |

- `role`: `"core"` or `"agent"`. `pub`: §2. `nonce`: 32 random bytes, base64. `eph`: the ephemeral X25519 public
  key as base64 DER SPKI (`302a300506032b656e032100` ‖ 32 bytes). `version`: the side's version (`1.0.0`).
  `protocol`: the number `4`.
- Randomness order (what the vectors fix): each side makes its ephemeral key first, then its nonce.

Inbound, from the vectors (Core dials):

```
d {"t":"hello","role":"core","pub":"MCowBQYDK2VwAyEAMZawu3J4oK+tV+DyDmCQ…","nonce":"OK7bQ7sz6aRLeFU6…","eph":"MCowBQYDK2VuAyEA…","version":"1.0.0-vectors","protocol":4}
l {"t":"hello","role":"agent","pub":"MCowBQYDK2VwAyEA4BoLNbVBSLiXgeFFMKQ1…","nonce":"cdeglD7eOCuGx2LG…","eph":"MCowBQYDK2VuAyEA…","protocol":4}
d {"t":"auth","sig":"fvSoQD4/L+N+ga1P…"}
l {"t":"ready","sig":"S9Kg2wp8SCESQVTt…","version":"1.0.0-vectors"}
```

### 3.2 What makes a hello and a ready well formed

A hello is used only when all of these hold; otherwise it is refused (§3.5):

- `t` is `"hello"`; there is **no `onboarding_key` key at all** (not even `null`);
- `role` is `"core"` or `"agent"`;
- `pub`: a string of 40 to 200 characters; `eph`: a string of at most 200; `name`: absent, `null`, or a string of at
  most 128. "Characters" are UTF-16 code units (JavaScript's `length`). None of these holds a character U+0000–U+001F
  or U+007F (they reach logs, the store and the browser; the transcript no longer depends on it: §3.3);
- `version`: in a **dialer's** hello a string of at most 64 with no control character; in a **listener's** hello the
  key is absent (a listener's hello that carries one is not this protocol's: the dialer stops before it signs);
- `nonce`: a string that base64-decodes (Node's lenient decoder) to exactly 32 bytes;
- `protocol`: an integer (and, checked before everything else, exactly `4`: §3.5);
- `enroll`: absent, `true` or `false` (`null` is refused).

A ready is used only when `version` is a non-empty string of at most 64, `server_id` is absent or a string of at most
128, neither holds a control character, and `enroll` is absent, `true` or `false`. Anything else fails as a bad
signature does (§3.5).

The pub's validity as a key, and the eph's, are checked when they are used (a signature that does not verify, a
shared secret that cannot be made).

### 3.3 The transcript

```
field(x)   = uint32_be(byte length of UTF-8(x)) ‖ UTF-8(x)
T(side, R) = SHA-256( field("vigil-handshake-v4") ‖ field(side) ‖
               field(D.role) ‖ field(D.pub) ‖ field(D.nonce) ‖ field(D.eph) ‖ field(String(D.protocol)) ‖ field(D.version) ‖
               field(D.name ?? "") ‖ field(D.enroll === true ? "1" : "0") ‖
               field(L.role) ‖ field(L.pub) ‖ field(L.nonce) ‖ field(L.eph) ‖ field(String(L.protocol)) ‖ field("") ‖
               [ side is "listener":  field(R.server_id ?? "") ‖ field(R.enroll === true ? "1" : "0") ‖ field(R.version) ] )
```

`D` is the dialer's hello and `L` the listener's, on both sides (each side builds `T` from the hello it sent and the
one it got, always in dialer, listener order). `side` is `"dialer"` for the dialer's signature and `"listener"` for the
listener's; `R` is the `ready` frame, part of the listener's transcript only (the dialer signs before any ready
exists). The empty field after `L.protocol` is the version a listener's hello does not say.

- **Length-prefixed**: every field is its length and its bytes, so no two exchanges encode alike whatever
  a field holds.
- A name or a server id that is absent is the empty text: absent and empty mean the same wherever they are read.
- **Everything `ready` says is signed**: the server name an agent is told, whether Core asks for the
  onboarding key, and the listener's version. Changed, added or removed on the way, the dialer's check of `sig` fails:
  an agent never logs another server's name, is never quietly left un-enrolled, and never sends its onboarding key to a
  call Core did not ask for.
- The protocol number and the dialer's version are signed.

`sig` is base64 of the 64-byte Ed25519 signature (pure Ed25519, no context) over the 32-byte `T`.

### 3.4 The channel keys

```
shared = X25519(my ephemeral private key, the other side's eph)
d2l    = HKDF-SHA256(ikm = shared, salt = T("dialer"), info = "vigil-handshake-v4 d2l", length = 32)   frames the dialer sends
l2d    = HKDF-SHA256(ikm = shared, salt = T("dialer"), info = "vigil-handshake-v4 l2d", length = 32)   frames the listener sends
```

Both sides use `T("dialer")` as the salt. Each direction's key comes from its own info. Both directions count frames from 1, so one key both ways would be one nonce used twice;
the two keys are separate derivations, not two halves of one. A low-order or invalid `eph` (shared secret all zeros, or
no X25519 key) fails here: the listener refuses with 4000 `Malformed hello` before it sends `ready` (it never says
ready and then has no channel); a dialer fails its dial. Vectors: `scenarios[inbound].shared_secret`, `key_d2l`,
`key_l2d`.

### 3.5 Checks, in order, and what each refusal says

The **listener**, on each frame:

| Step | Check | On failure: reject frame `reason`, close code | Close reason |
|---|---|---|---|
| 1 | the first frame's `t` is `hello` | `Expected hello`, 4000 | the reason |
| 2 | `protocol` is exactly the number 4 | the protocol refusal (below), **4002**, before anything is signed or sent | the reason, cut |
| 3 | well formed (§3.2), a version among it | `Malformed hello`, 4000 | |
| 4 | the dialer's role is not the listener's | `Same role`, 4000 | |
| – | sends its own hello (no version) | | |
| 5 | the next frame is `reject` | (the dialer gave up: no frame back; error `Rejected: <words>`) | |
| 6 | it is `auth` and `sig` verifies with the hello's `pub` over `T("dialer")` | `bad signature`, **4001** | |
| 7 | the owner admits the dialer (§5) | the owner's reason, **4003** | |
| 8 | the channel keys can be made | `Malformed hello`, 4000 | |
| – | sends ready (signed over what it says); the channel is sealed | | |

The close reason is the reason's UTF-8 bytes cut to 100, each byte outside 0x20–0x7E shown as `?` (a close reason is
at most 123 bytes). Then the listener's owner ends the socket (the agent terminates it; Core closes and terminates it
after 2 s).

The **dialer**: a `reject` at any step is an error `Rejected: <plainWords(reason)>`. A listener hello whose
`protocol` is not 4 closes **4002** `protocol` (error: the protocol refusal). A hello that is not well formed, or that
says a version (or a frame that is neither): error `Unexpected handshake frame`. The same role: `The other side claims
the same role`. A `ready` that is not well formed (§3.2) or whose `sig` does not verify over `T("listener", ready)`:
close **4001** `bad signature`, error `The other side failed to prove its key`. A listener key it does not trust: close
**4003** `untrusted key`, error `The other side presented a key this side does not trust`.

**The protocol refusal** names the side to upgrade:
`The <agent|Core> speaks <protocol N|no protocol number>; this side speaks protocol 4 only: <upgrade this agent to
Core's version|upgrade Core to this agent's version>`. `N` is the number when it is an integer; anything else (absent,
`"4"`, `4.5`) is "no protocol number". The side named is the other one when its number is lower (or none), this one
when it is higher. A protocol 3 peer is told to upgrade. All ten combinations are in `vectors.json ›
protocol_refusals`.

**Words from a peer** (`reason`, `server_id`, a version, error messages) pass through `plainWords` before a log
or an error: runs of U+0000–U+001F, U+007F–U+009F, U+2028, U+2029 become one space, trimmed, at most 300 characters
(128 for a server id, 64 for a version) and `…`.

## 4. The sealed channel

Every frame after `ready`, both ways:

```
iv     = 00 00 00 00 ‖ counter (uint64, big-endian)        12 bytes
frame  = base64( iv ‖ AES-256-GCM(key, iv, plaintext, no AAD) ‖ tag(16) )
```

- The plaintext is the RPC frame's JSON text (§6), UTF-8.
- The key is `d2l` for what the dialer sends, `l2d` for what the listener sends.
- A sender's counter starts at **1** and goes up by exactly one per frame, per direction. It never wraps (2^64 frames).
- A receiver base64-decodes (standard alphabet), refuses fewer than 28 bytes, reads the counter from bytes 4–12,
  refuses a counter that is **not exactly the one after the last it took** (the first is 1), opens with the tag, and
  only then takes the counter. Anything that does not open — too short, wrong key or direction, a flipped bit, a
  replay, an older counter, a counter that skips one, a plain JSON frame after `ready` — closes the connection **4004**
  `bad frame` ("a frame that does not open is an attack or a broken link").
- After a frame that did not open, **nothing more is read** from that connection, and every call waiting on it fails
  `disconnected` at once (a socket still hands over what was on its way while it closes).
- No plain frame is read after `ready`; the handshake's reader is detached from the socket.

**A frame dropped on the way ends the connection**. Protocol 3's TypeScript receivers took any larger
counter, so someone on the path who could remove a whole WebSocket message deleted a frame — a `cancel`, a run's
answer, a log line, `keys.retire_core` — and neither side noticed: the next frame opened. Now both implementations take
only the next counter, on both sides of every connection (Core's dialer, Core's `/agent/ws`, Core's own agent's socket,
the build-machine dialer, the agent's listener and dialer). WebSocket over TCP delivers in order and whole, so a gap is
never an accident. Vectors: `sealed-refusals › counter-zero`, `gap`, `reordered`, `replay`; both sides replay them.

## 5. Admission and onboarding

**An agent that listens** admits a dialer when its role is `core` and its key is trusted (§2; with none trusted, the
first is pinned), with the reason `Only Core may connect` or `This agent does not trust that Core key` otherwise.

**Core that listens** (`/agent/ws`, `admitAgent` in agents.ts) admits an agent whose key is pinned on exactly one
enabled server that Core does not dial itself and that is not Core's own host; `ready.server_id` is that server's name.
Otherwise:

- the dialer said `enroll: true` and its key is unknown: Core answers `ready { enroll: true }` (no `server_id`) and
  serves **one call** on that connection, `agent.enroll { onboarding_key }`, for **15 s**, with messages held to
  64 KiB (`limitPayload`) until it admits the agent;
- the agent, having verified Core's `ready` signature and that it trusts Core's key, calls `agent.enroll {
  onboarding_key }` **sealed** (timeout 20 s). The key is `<id>.<secret>`, at most 512 characters; Core compares an
  HMAC of the secret in constant time, checks it is enabled and not expired, and creates (or, for an admin-made server
  of that name, binds) the server. The answer is `{ server_id }` (the server's name); a refusal is an RPC error whose
  message the agent logs (`Core refused: Rejected: The onboarding key is not valid`), and Core closes 4003 `refused`;
- the onboarding key **never** travels in a hello (a hello that carries one is malformed).

Core's `admitAgent` refusals (all close 4003): `This agent's key is pinned on A and B: one agent is one server…`,
`… is disabled`, `… is connected with its current key; its previous key is not accepted while it is`,
`Core's own host is served in process; no agent may connect as it`, `… is dialled by Core at its address; it does not
connect itself`, `Unknown agent key. Connect with an onboarding key, or pin this key on a server first.`, the
onboarding key's own (`not valid`, `disabled`, `expired`) and those of binding a name.

A connection proven with a server's **previous** key (a rotation not yet settled) is never registered as the server:
Core calls `keys.commit { public_key: <pinned> }` on it and closes it either way.

## 6. RPC

Once sealed, both sides run an `RpcPeer`. Each frame is one JSON object:

| Frame | Keys in order | Meaning |
|---|---|---|
| call | `t:"req"`, `id`, `m`, `p` | call `m` with params `p`; `id` is the caller's (an integer from 1, per side) |
| event | `t:"evt"`, `id`, `d` | a streamed event of the call `id` (log lines, terminal output, progress) |
| answer | `t:"res"`, `id`, `ok:true`, `r` | the call ended; `r` is its result (`null` for none) |
| failure | `t:"res"`, `id`, `ok:false`, `e:{ message, code? }` | the call failed |
| cancel | `t:"cancel"`, `id` | the caller asks the callee to stop call `id` (its handler's signal fires) |
| input | `t:"in"`, `id`, `d` | input for a running call (terminal keystrokes `{data}`, `{resize:{cols,rows}}`) |
| ping / pong | `t:"ping"` / `t:"pong"` | the RPC's own ping: the other side answers `pong` (WebSocket pings are §7's) |

Example (vectors, inbound): `{"t":"req","id":1,"m":"agent.version","p":{}}` → `{"t":"res","id":1,"ok":true,"r":{"version":"1.0.0-vectors","protocol":4}}`.

Rules:

- Each side numbers its own calls; the two id spaces are independent (an enrolling agent's `agent.enroll` is its id 1,
  and Core's first call is Core's id 1).
- `p` missing or `null` is `{}`. A method is served only when it is a **string** and one of the table's **own** entries
  (never `constructor`, `toString`…); anything else answers `{ message: "Unknown method <first 80 chars>",
  code: "unknown_method" }` (nothing after "method " when `m` is not a string).
- Calls run concurrently. A failure's `message` is the error's words; `code` is the error's code, or `not_found` for a
  Docker 404 (Core answers 404). Codes Core acts on: `unknown_method`, `not_found`, `docker_off`, `too_large`,
  `timeout`, `cancelled`, `disconnected`.
- An event or answer for an id that is not waiting is dropped. A frame that is not JSON, not an object, or has an
  unknown `t` is dropped.
- A caller's timeout (Core's default 60 s; 0 waits for ever) sends `cancel` and fails the call `<m> timed out after
  <n> s` (`timeout`). A cancelled call fails `Cancelled` (`cancelled`). When the connection drops every waiting call
  fails (`disconnected`) and every running handler's signal fires.
- Core serves an agent no calls (an empty table), but one: `agent.enroll` while enrolling.

**Answer caps**. Core holds each answer of an agent to what its call may return (its JSON text, before
sealing):

| Calls | One answer at most |
|---|---|
| most | 8 MiB |
| `compose.deploy`, `compose.run*` (`compose.run_service` with it), `build.run`, `docker.container.run`, `git.ensure/commit`, `command.run`, `image.scan`, `volume.backup*` (`volume.backup.extract` with it), `volume.restore*`, `volume.outcome`, `msb.*` (a prefix match: runs that answer with logs) | 32 MiB |
| `docker.container.logs`, `compose.logs`, `swarm.service.logs` (log tails; a search is made in Core, after secrets are hidden) | 32 MiB |
| `files.read`, `files.compose_folders`, `compose.files`, `compose.config` | 16 MiB |
| one event (`evt`), any call | 2 MiB |

A larger one is dropped, the call fails `too_large` with words (`The agent's answer to system.stats is 9.0 MiB, more
than the 8.0 MiB that call may take: dropped`), and Core sends `cancel`. Core's socket itself takes at most
`ceil(max × 1.25 × 4/3) + 4096` bytes a message, where `max` is the largest cap of the calls now waiting (at least the 2 MiB of an
event; 8 MiB when nothing waits), never more than its own 64 MiB; a larger message closes the connection. Core → agent stays at 64 MiB a
message (Core is the side an agent trusts once its key is proven, one message is bounded, and
what is large streams in 256 KiB pieces). The values of every method are in `vectors.json › answer_max`.

The Go agent keeps under these itself: an answer over its call's cap is not sent, the call fails `too_large` in words
(`… not sent`); an event over 2 MiB is not sent and its call stops with `too_large`.

## 7. Liveness

Every end (the agent's listener and dialer, Core's dialer, Core's `/agent/ws`, the build-machine dialer) sends a **WebSocket
ping** every `VIGIL_PING_SECONDS` (default 15, held to 1…300; a value that is not a positive number is 15) and ends a
connection — terminate, no closing handshake — that brought **nothing** (no pong, no message) for twice that. A
half-open connection is noticed within three intervals (45 s by default). WebSocket implementations answer a ping with
a pong by themselves. The RPC's own `ping` frame (§6) is separate and rarely used.

## 8. Before anyone has proven anything

| Limit | Agent (listener) | Core (`/agent/ws`) |
|---|---|---|
| an upgrade request with an `Origin` header (a browser page) | refused, HTTP 403, before the handshake | (Core's `/agent/ws` takes any; it pins nothing on first use) |
| sockets that have proven nothing, at once | 16; the next upgrade gets HTTP 503 | 64; the next gets 503 with `Retry-After: 5` |
| one WebSocket message, until the peer is proven and admitted | 64 KiB (a larger one closes 1009) | 64 KiB |
| one handshake frame | 16 KiB: closes 4000 `oversized handshake frame` | the same |
| plain frames waiting to be read | 4: the next closes 4000 `too many handshake frames` (TypeScript); the Go agent reads one at a time, so nothing waits | 4 |
| each handshake step | 10 s (`Handshake timed out`) | 10 s |
| a frame that is no WebSocket frame (`f1 00`, reserved bits, a bad opcode) | the socket closes; the process lives | the same |
| after the proof | 64 MiB a message (Core → agent) | the answer caps (§6) |

A frame during the handshake that is not JSON, or JSON that is not an object, is passed over (it still counts against
the step's 10 s). An array is an object to JavaScript: it is a frame with no `t`.

## 9. Onboarding command and the agent's settings

| Setting | Default |
|---|---|
| `VIGIL_PORT` | 8461; `0` (or anything not a positive number) does not listen |
| `VIGIL_BIND` | `0.0.0.0` (IPv4 only) |
| `VIGIL_SOCKET` | none: a unix socket to listen on in place of the port (0600; Core's own agent). Counts as loopback for §10 |
| `VIGIL_EXIT_WITH_STDIN` | off: on, the agent stops when its stdin closes (Core's own agent ends with Core) |
| `VIGIL_CORE_ADDRESS` | none: no outbound |
| `VIGIL_CONNECT_AS` | none: the hello's `name` |
| `VIGIL_ONBOARDING_KEY` or `VIGIL_ONBOARDING_KEY_FILE` | none (both set stops the agent; a file over 1 MiB, missing or not a plain file stops it) |
| `VIGIL_CORE_PUBLIC_KEYS` | none: trust on first use, under §10's rules |
| `VIGIL_TRUST_FIRST_CORE` | off (`1`, `true`, `yes`) |
| `VIGIL_ROOT_DIR`, `VIGIL_KEYS_DIR` | §2 |
| `VIGIL_DOCKER` | on; `off`/`false`/`0`/`no` turns Docker off; anything else stops the agent |
| `VIGIL_PING_SECONDS` | 15 |
| `VIGIL_VERSION` | the built-in version, unless this reads like a version other than `0.0.0-dev` |
| `VIGIL_PROC_DIR`, `VIGIL_IGNORE_MOUNTS` | `/proc`, none: where stats are read |
| `VIGIL_PULL_POLICY` | `always`; `missing`; anything else stops the agent |
| `VIGIL_DISABLE_TERMINALS`, `VIGIL_DISABLE_CONTAINER_TERMINALS` | off (said by `system.info`) |
| `VIGIL_DEFAULT_TERMINAL_COMMAND` | `bash` (`zsh` on macOS): a server terminal's shell |
| `VIGIL_ALLOWED_PATHS` | none (any): absolute folders an app may use |
| `VIGIL_STATS_INTERVAL_MS` | 5000 |
| `VIGIL_SCANNER_IMAGE`, `VIGIL_SCANNER_CACHE_VOLUME` | Trivy 0.77.0 by digest, `vigil-trivy-cache` |
| `VIGIL_MSB_BIN`, `VIGIL_MSB_HYPERVISOR` | `msb` on PATH, then `~/.microsandbox/bin`; `assume` skips the KVM check (tests) |
| `VIGIL_VOLUME_BACKUP_DIR` | `<root>/volume-backups` |
| `VIGIL_HELPER_IMAGE` | `busybox:1.37` by digest: what volume helpers run |
| `VIGIL_SECRET_<NAME>` (and `_FILE`) | none: this host's own secrets, `${{ secrets.NAME }}` filled in here (a command gets one as a variable of its process: A command's secrets, below) and hidden in everything that goes back |
| `VIGIL_GIT_PROVIDERS`, `VIGIL_IMAGE_REGISTRIES` (and `_FILE`) | none: the agent's own accounts (JSON as Core's), a token filled in when Core sent none |
| `VIGIL_SELF_CONTAINER` | found from the mounts, the cgroup or the hostname: the container the agent runs in |
| `VIGIL_LOG_FORMAT` | text; `json` |
| `DOCKER_HOST` | `unix:///var/run/docker.sock` |

Core's own agent gets Core's settings of this table that are an agent's (local-agent.ts `AGENT_SETTINGS`), never
Core's secrets or accounts; `VIGIL_AGENT_BIN` tells Core where the binary is (`agent/bin/vigil-agent` in a checkout,
`/usr/local/bin/vigil-agent` in the image).

Every child process the agent runs gets the environment without `VIGIL_*` (`cleanEnv`).

## 10. Start-up rules

1. **Dialling**: with no Core key trusted, the agent refuses to start when `VIGIL_CORE_ADDRESS` is
   neither `wss://` nor this host (`127.0.0.1`, `[::1]`, `localhost`), unless `VIGIL_TRUST_FIRST_CORE=1`: anyone on
   the path could answer as Core and be pinned for good.
2. **Listening** happens when the port is positive and either `VIGIL_PORT` was given or there is no Core address. With
   no Core key trusted it refuses to listen beyond loopback (`VIGIL_BIND` not `127.0.0.1`, `::1` or `localhost`)
   unless `VIGIL_TRUST_FIRST_CORE=1`; it stops when there is nothing else to do.
3. Neither listening nor dialling: `Nothing to do: set VIGIL_PORT to listen for Core, or VIGIL_CORE_ADDRESS to dial it.`
4. Outbound reconnects after any close, waiting 1 s, doubling to 30 s; back to 1 s after a successful handshake.
5. SIGTERM and SIGINT stop the agent (exit 0). The Go agent closes its connections with 1001 first (at most 3 s).

The first log lines name the version, the public key, the fingerprint and the root; then the trust report.

## 11. Docker off (`VIGIL_DOCKER=off`)

An agent whose host's Docker another server already manages: sandboxes, host terminals and stats only. It never opens
the engine's socket and never runs the docker CLI. Every call that needs Docker answers `{ message: "Docker is off on
this agent (VIGIL_DOCKER=off): it runs sandboxes, host terminals and stats only.", code: "docker_off" }`, which Core
says in the reader's language (`err.servers.dockerOff`); `system.info` answers `docker: false` and Core keeps that in
the server's `info.docker`. The calls that still work are those the "Docker off" column says (`WorksWithoutDocker` in `agent/internal/protocol/protocol.go`,
and every `msb.*`).

## 12. Every call

Parameters and results as `AgentMethods` types them (`protocol.ts`, `sandbox.ts`, `volume-backup.ts`); the few calls
it does not type are named with the file that answers them. The table is written by `node scripts/agent-protocol-doc.mjs`
(`--check` is a CI step) from the agent's own table (`agent/internal/protocol/methods.go`, which a Go test holds equal to
the handlers).

<!-- methods:begin (scripts/agent-protocol-doc.mjs) -->

136 calls. With Docker off the agent answers every call the "Docker off" column marks `docker_off` with that refusal; anything else is `unknown_method`.

| Call | Docker off | Params (`p`) | Result (`r`) |
|---|---|---|---|
| `agent.version` | works | `Record<string, never>` | `{ version: string; protocol: number }` |
| `build.run` | `docker_off` | `BuildSpec` | `{ logs: Log[]; hash?: string; message?: string; dockerfile?: string }` |
| `command.run` | works | `CommandSpec & { redact?: string[]; mkdir?: boolean }` | `Log` |
| `compose.config` | `docker_off` | `ComposeSpec & { scratch?: boolean }` | `ComposeConfigResult` |
| `compose.deploy` | `docker_off` | `AppDeploySpec` | `{ logs: Log[]; services: { service_name: string; container_name: string; image: string }[]; config?: string; hash?: string; message?: string; repo_secrets?: RepoSecretScan; unscanned?: ImageToRun[]; checked?: boolean }` |
| `compose.files` | `docker_off` | `{ dir: string; git?: GitSource; checkout_dir?: string; files: string[]; env_files?: string[] }` | `{ files: FileContents[]; errors: FileContents[]; hash?: string; message?: string }` |
| `compose.logs` | `docker_off` | `ComposeSpec & { tail: number; timestamps?: boolean; services?: string[] }` | `LogLine[]` |
| `compose.run` | `docker_off` | `ComposeSpec & { command: 'start' \| 'stop' \| 'restart' \| 'pause' \| 'unpause' \| 'pull' \| 'down' \| 'build'; args?: string[] }` | `Log[]` |
| `compose.run_service` | `docker_off` | `ComposeSpec & { service: string; command?: string; args?: string[]; detach?: boolean }` | `Log` |
| `container.attach` | `docker_off` | `{ container: string; cols?: number; rows?: number }` | `{ ok: true }` |
| `container.exec` | works | `{ container: string; shell: string; cols?: number; rows?: number }` | `{ exit_code?: number }` |
| `deploy.image.push` | `docker_off` | `{ tags: string[]; registry?: RegistryAuth; redact?: string[] }` | `Log[]` |
| `docker.compose.projects` | `docker_off` | `Record<string, never>` | `ComposeProjectDetail[]` |
| `docker.container.action` | `docker_off` | `{ name: string; action: 'start' \| 'stop' \| 'restart' \| 'pause' \| 'unpause' \| 'kill' \| 'remove'; signal?: string; time?: number }` | `Log` |
| `docker.container.commit` | `docker_off` | `{ name: string; target: string; comment?: string }` | `Log` |
| `docker.container.create` | `docker_off` | `{ spec: Record<string, unknown>; start?: boolean; pull?: boolean }` | `{ id: string; log: Log }` |
| `docker.container.inspect` | `docker_off` | `{ name: string }` | `ContainerInspection` |
| `docker.container.logs` | `docker_off` | `{ name: string; tail: number; timestamps?: boolean; since?: number }` | `LogLine[]` |
| `docker.container.logs.follow` | `docker_off` | `{ name: string; tail: number; timestamps?: boolean }` | `{ ok: true }` |
| `docker.container.rename` | `docker_off` | `{ name: string; to: string }` | `Log` |
| `docker.container.stats` | `docker_off` | `{ names?: string[] }` | `ContainerStats[]` |
| `docker.container.top` | `docker_off` | `{ name: string }` | `{ titles: string[]; processes: string[][] }` |
| `docker.containers` | `docker_off` | `{ all?: boolean }` | `ContainerListItem[]` |
| `docker.containers.action` | `docker_off` | `{ action: 'start' \| 'stop' \| 'restart' \| 'pause' \| 'unpause'; names?: string[] }` | `Log[]` |
| `docker.df` | `docker_off` | `Record<string, never>` | `Record<string, unknown>` |
| `docker.events` | `docker_off` | `{ since?: number }` | `{ ok: true }` |
| `docker.image.check_update` | `docker_off` | `{ image: string; registry?: RegistryAuth; container?: string }` | `{ local?: string; remote?: string; update_available: boolean; error?: string }` |
| `docker.image.history` | `docker_off` | `{ name: string }` | `ImageHistoryItem[]` |
| `docker.image.inspect` | `docker_off` | `{ name: string }` | `ImageInspection` |
| `docker.image.pull` | `docker_off` | `{ image: string; registry?: RegistryAuth; auto?: boolean }` | `Log` |
| `docker.image.remove` | `docker_off` | `{ name: string; force?: boolean }` | `Log` |
| `docker.image.tag` | `docker_off` | `{ image: string; target: string }` | `Log` |
| `docker.images` | `docker_off` | `Record<string, never>` | `ImageListItem[]` |
| `docker.network.create` | `docker_off` | `{ name: string; driver?: string; subnet?: string; attachable?: boolean; internal?: boolean }` | `Log` |
| `docker.network.inspect` | `docker_off` | `{ name: string }` | `NetworkInspection` |
| `docker.network.remove` | `docker_off` | `{ name: string }` | `Log` |
| `docker.networks` | `docker_off` | `Record<string, never>` | `NetworkListItem[]` |
| `docker.prune` | `docker_off` | `{ what: 'containers' \| 'networks' \| 'images' \| 'volumes' \| 'builders' \| 'system'; all?: boolean }` | `Log` |
| `docker.volume.browse` | `docker_off` | `{ name: string; path: string }` | `{ entries: { name: string; dir: boolean; size: number; mtime: number }[]; total?: number }` |
| `docker.volume.create` | `docker_off` | `{ name: string; driver?: string; labels?: Record<string, string> }` | `Log` |
| `docker.volume.delete` | `docker_off` | `{ name: string; path: string }` | `{ ok: true }` |
| `docker.volume.inspect` | `docker_off` | `{ name: string }` | `VolumeInspection` |
| `docker.volume.mkdir` | `docker_off` | `{ name: string; path: string }` | `{ ok: true }` |
| `docker.volume.move` | `docker_off` | `{ name: string; from: string; to: string }` | `{ ok: true }` |
| `docker.volume.read` | `docker_off` | `{ name: string; path: string }` | `{ contents: string; truncated: boolean; utf8?: boolean }` |
| `docker.volume.remove` | `docker_off` | `{ name: string; force?: boolean }` | `Log` |
| `docker.volume.upload` | `docker_off` | `{ name: string; path: string; size: number }` | `{ size: number }` |
| `docker.volume.write` | `docker_off` | `{ name: string; path: string; contents: string }` | `{ size: number }` |
| `docker.volumes` | `docker_off` | `{ sizes?: boolean }` | `VolumeListItem[]` |
| `files.compose_folders` | works | `{ dir: string }` | `ComposeFolders` |
| `files.list` | works | `{ dir: string }` | `{ entries: { name: string; dir: boolean; size: number; link?: boolean }[] }` |
| `files.read` | works | `{ dir: string; paths: string[] }` | `{ files: FileContents[]; errors: FileContents[] }` |
| `files.remove` | works | `{ dir: string; path?: string }` | `Log` |
| `files.write` | works | `{ dir: string; path: string; contents: string }` | `Log` |
| `fleet.events` | `docker_off` | `{ since?: number; until?: number; limit?: number; types?: string[] }` | `DockerEvent[]` |
| `fleet.network.topology` | `docker_off` | `Record<string, never>` | `NetworkTopology[]` |
| `fleet.swarm.info` | `docker_off` | `Record<string, never>` | `SwarmInfo` |
| `fleet.swarm.leave` | `docker_off` | `{ force?: boolean }` | `Log` |
| `fleet.swarm.rotate` | `docker_off` | `{ kind: 'config' \| 'secret'; name: string; data: string }` | `Log[]` |
| `fleet.terminal.attach` | `docker_off` | `{ name: string; container: string; recreate?: 'Always' \| 'DifferentCommand' \| 'Never'; cols?: number; rows?: number }` | `TerminalInfo` |
| `fleet.volume.users` | `docker_off` | `{ name: string }` | `VolumeUser[]` |
| `git.commit` | works | `{ dir: string; git: GitSource; message: string; files: FileContents[]; remove?: string[] }` | `GitResult` |
| `git.ensure` | works | `{ dir: string; git: GitSource; reclone?: boolean; no_submodules?: boolean; on_clone?: CommandSpec; on_pull?: CommandSpec; env_file?: FileContents; redact?: string[]; skip_secret_interp?: boolean }` | `GitResult` |
| `git.ls_remote` | works | `{ git: GitSource }` | `{ branches: string[]; head?: string; heads?: Record<string, string>; tags?: Record<string, string> }` |
| `image.scan` | `docker_off` | `{ image: string }` | `ImageScanResult` |
| `keys.commit` | works | `{ public_key: string }` | `{ public_key: string }` |
| `keys.propose` | works | `{ challenge: string }` | `{ public_key: string; proof: string }` |
| `keys.retire_core` | works | `{ public_key: string }` | `{ ok: true; in_setting: boolean; trusted: number }` |
| `keys.trust_core` | works | `{ public_key: string }` | `{ ok: true }` |
| `msb.create` | works | `SandboxCreateSpec` | `Log[]` |
| `msb.exec` | works | `{ name: string; command: string; workdir?: string; timeout_s?: number; redact?: string[]; skip_secret_interp?: boolean }` | `Log & { exit_code: number }` |
| `msb.inspect` | works | `{ name: string }` | `unknown` |
| `msb.list` | works | `Record<string, never>` | `MsbList` |
| `msb.logs` | works | `{ name: string; tail: number; source?: 'app' \| 'system' \| 'all'; sessions?: boolean }` | `LogLine[]` |
| `msb.logs.follow` | works | `{ name: string; tail: number; sessions?: boolean }` | `{ ok: true }` |
| `msb.metrics` | works | `{ name: string }` | `MsbMetrics` |
| `msb.remove` | works | `{ name: string }` | `Log` |
| `msb.restart` | works | `{ name: string; command?: string; command_env?: Record<string, string>; command_own_env?: Record<string, string>; workdir?: string; redact?: string[] }` | `Log[]` |
| `msb.shell` | works | `{ name: string; shell?: string; cols?: number; rows?: number }` | `{ exit_code?: number }` |
| `msb.start` | works | `{ name: string; command?: string; command_env?: Record<string, string>; command_own_env?: Record<string, string>; workdir?: string; redact?: string[] }` | `Log[]` |
| `msb.status` | works | `{ fresh?: boolean }` | `MsbCapability` |
| `msb.stop` | works | `{ name: string; force?: boolean; timeout_s?: number }` | `Log` |
| `net.probe` | works | `ProbeSpec` | `ProbeResult` |
| `providers.list` | works | `Record<string, never>` | `{ git: { domain: string; https: boolean; accounts: { username: string }[] }[]; registries: { domain: string; accounts: { username: string }[] }[] }` |
| `secrets.list` | works | `Record<string, never>` | `string[]` |
| `swarm.config.create` | `docker_off` | `{ name: string; data: string; labels?: Record<string, string>; template_driver?: string }` | `Log` |
| `swarm.config.inspect` | `docker_off` | `{ id: string }` | `Record<string, unknown>` |
| `swarm.config.remove` | `docker_off` | `{ ids: string[] }` | `Log` |
| `swarm.configs` | `docker_off` | `Record<string, never>` | `SwarmConfigItem[]` |
| `swarm.init` | `docker_off` | `{ advertise_addr?: string }` | `Log` |
| `swarm.inspect` | `docker_off` | `Record<string, never>` | `Record<string, unknown>` |
| `swarm.join_tokens` | `docker_off` | `Record<string, never>` | `{ worker: string; manager: string; addr: string }` |
| `swarm.networks` | `docker_off` | `Record<string, never>` | `NetworkListItem[]` |
| `swarm.node.inspect` | `docker_off` | `{ id: string }` | `SwarmInspection` |
| `swarm.node.remove` | `docker_off` | `{ ids: string[]; force?: boolean }` | `Log` |
| `swarm.node.update` | `docker_off` | `{ id: string; role?: 'manager' \| 'worker'; availability?: 'active' \| 'pause' \| 'drain'; labels?: Record<string, string> }` | `Log` |
| `swarm.nodes` | `docker_off` | `Record<string, never>` | `SwarmNode[]` |
| `swarm.secret.create` | `docker_off` | `{ name: string; data: string; labels?: Record<string, string>; template_driver?: string }` | `Log` |
| `swarm.secret.inspect` | `docker_off` | `{ id: string }` | `Record<string, unknown>` |
| `swarm.secret.remove` | `docker_off` | `{ ids: string[] }` | `Log` |
| `swarm.secrets` | `docker_off` | `Record<string, never>` | `SwarmConfigItem[]` |
| `swarm.service.inspect` | `docker_off` | `{ id: string }` | `SwarmInspection` |
| `swarm.service.logs` | `docker_off` | `{ id: string; tail: number; timestamps?: boolean }` | `LogLine[]` |
| `swarm.service.logs.follow` | `docker_off` | `{ id: string; tail: number; timestamps?: boolean }` | `{ ok: true }` |
| `swarm.service.remove` | `docker_off` | `{ ids: string[] }` | `Log` |
| `swarm.services` | `docker_off` | `Record<string, never>` | `SwarmService[]` |
| `swarm.stack.inspect` | `docker_off` | `{ name: string }` | `{ services: SwarmService[]; tasks: SwarmTask[] }` |
| `swarm.stack.remove` | `docker_off` | `{ names: string[] }` | `Log` |
| `swarm.stacks` | `docker_off` | `Record<string, never>` | `SwarmStack[]` |
| `swarm.task.inspect` | `docker_off` | `{ id: string }` | `Record<string, unknown>` |
| `swarm.tasks` | `docker_off` | `{ service?: string }` | `SwarmTask[]` |
| `system.diagnostics` | works | `Record<string, never>` | `AgentDiagnostics` |
| `system.info` | works | `Record<string, never>` | `SystemInformation` |
| `system.processes` | works | `Record<string, never>` | `SystemProcess[]` |
| `system.stats` | works | `Record<string, never>` | `SystemStats` |
| `terminal.attach` | works | `{ name: string; cols?: number; rows?: number }` | `{ exit_code?: number }` |
| `terminal.create` | works | `TerminalCreateSpec` | `TerminalInfo` |
| `terminal.delete` | works | `{ name: string }` | `{ ok: true }` |
| `terminal.delete_all` | works | `Record<string, never>` | `{ deleted: number }` |
| `terminal.execute` | works | `{ name: string; command: string; init?: TerminalCreateSpec }` | `{ exit_code: number }` |
| `terminal.list` | works | `Record<string, never>` | `TerminalInfo[]` |
| `terminal.run` | works | `{ command: string }` | `{ exit_code: number }` |
| `upgrade.finish` | `docker_off` | `{ helper: string; keep?: boolean }` | `{ done: boolean; found?: boolean; log?: string; result?: { ok: boolean; rolled_back?: boolean; why?: string; version: string; at: number } }` |
| `upgrade.how` | works | `{ kind?: 'agent' \| 'core' }` | `import('./upgrade.ts').UpgradeHow` |
| `upgrade.pull` | `docker_off` | `{ image: string; kind: 'agent' \| 'core'; registry?: RegistryAuth }` | `{ id: string; version?: string; title?: string }` |
| `upgrade.start` | `docker_off` | `{ image: string; version: string; from?: string; kind: 'agent' \| 'core'; timeout_s: number }` | `{ helper: string; container: string; plan: Record<string, unknown> }` |
| `volume.backup` | `docker_off` | `{ name: string; server: { id: string; name: string }; stamp: string; destination: VolumeBackupDestination; s3?: VolumeBackupS3; stop?: boolean; rule?: string; by?: string; encrypt?: { key_id: string; public: string; file_key?: string }; run?: string }` | `{ backup?: VolumeBackup; logs: Log[]; half?: HalfVolume }` |
| `volume.backup.delete` | `docker_off` | `BackupRef` | `{ ok: true }` |
| `volume.backup.dir` | `docker_off` | `Record<string, never>` | `{ dir: string }` |
| `volume.backup.extract` | `docker_off` | `BackupRef & { sha256: string; archive_size?: number; paths: string[]; into: string; target: string; overwrite: boolean; run?: string }` | `{ logs: Log[] }` |
| `volume.backup.file` | `docker_off` | `BackupRef & { path: string }` | `{ size: number }` |
| `volume.backup.files` | `docker_off` | `BackupRef & { path: string }` | `{ entries: BackupFolderEntry[]; total: number; from: 'manifest' \| 'archive'; here?: number }` |
| `volume.backup.plan` | `docker_off` | `BackupRef & { paths: string[]; into: string; target: string }` | `{ files: number; dirs: number; links: number; bytes: number; existing: string[]; existing_count: number; links_in_the_way: string[] }` |
| `volume.backup.read` | `docker_off` | `BackupRef` | `{ size: number }` |
| `volume.outcome` | `docker_off` | `{ run: string; keep?: boolean }` | `{ found: boolean; backup?: VolumeBackup; logs?: Log[]; incomplete?: boolean; left_stopped?: boolean; new?: boolean; half?: HalfVolume; after?: boolean }` |
| `volume.restore` | `docker_off` | `BackupRef & { sha256: string; target: string; create: boolean; labels?: Record<string, string>; stop?: boolean; archive_size?: number; run?: string }` | `{ logs: Log[]; incomplete?: boolean; left_stopped?: boolean; new?: boolean }` |

<!-- methods:end -->

## A command's secrets

A secret never reaches a command as text. Core writes each `${{ secrets.NAME }}` in a command as a reference to an
environment variable (`"${VIGIL_SECRET_NAME}"`, in the form the place it stands in reads as one word: shared
`commandSecrets`, `packages/shared/src/command-secrets.ts`) and sends the values beside the command:

| Where the command is | Its values | Names for the agent's own secrets |
|---|---|---|
| a `CommandSpec` (`command.run`, `before_deploy`, `after_deploy`, `before_build`, `on_clone`, `on_pull`) | `env` | `own_env` |
| a `ComposeSpec`'s `wrapper` | `wrapper_env` | `wrapper_own_env` |
| a sandbox's `command` (`msb.create`, `msb.start`, `msb.restart`) | `command_env` | `command_own_env` |

- `env` and `wrapper_env` are set in the environment of that one process (`sh -c <command>`), over the agent's own
  environment less every `VIGIL_*`. A value is never an argument, never part of the `Log`'s `command`, and is hidden in
  the output as every value in `redact` is.
- `own_env` (variable → secret name) lists the variables Core could not fill. The agent sets each from its own
  secrets when it holds that name (`VIGIL_SECRET_<NAME>` in its environment) and leaves `env`'s entry (the reference
  as written) otherwise. Only a variable named `VIGIL_SECRET_[A-Za-z0-9_]+` is ever set from it, and the map never
  reaches a handler. With `skip_secret_interp` nothing is set.
- The agent never writes one of its own secrets into a command's text: `${{ secrets.NAME }}` left in a `command` or a
  `wrapper` stays as written. (Compose files, env files, arguments and a sandbox's environment are filled as before:
  they are data where they stand, by the rules of the `text` vectors (The golden vectors).)
- A sandbox has no process of the agent's to give an environment to: its command goes in as a 0600 script
  (`--script-path`, or staged over stdin when it is started again), and `command_env` becomes `export NAME='value'`
  lines at the script's head, each value in single quotes with every `'` in it written `'\''` (`msb.Script`). A name
  that is not `VIGIL_SECRET_[A-Za-z0-9_]+` or a value with a NUL fails the call. A command with `command_env` never
  goes on msb's command line.

## The golden vectors

`agent/testdata/vectors.json`, made by `node scripts/agent-vectors.mts` (`npm run agent:vectors`; `--check` is a CI
step). The script replaces `node:crypto`'s `randomBytes` and X25519 key generation with fixed bytes
(`module.syncBuiltinESMExports` before the shared code is imported), runs the real `dial` and `listen` over an
in-memory socket that records every message, and checks itself: the channel keys it derives must open every sealed
frame the TypeScript code sent. It holds:

- `identities`: Core's, an agent's and a stranger's key from fixed seeds: seed, PEM, public key, fingerprint;
- `scenarios`: `inbound` (Core dials; then a call, a streamed call, a failing call, `constructor`, input and cancel, an
  RPC ping), `outbound-enroll` (the agent dials with an onboarding key and enrols sealed), `outbound-plain`; each with
  the fixed randomness of both sides, both transcripts, the shared secret, both keys and every frame with its plain
  text; `refusal:*` (wrong key, unknown Core key, protocol 3, 5, missing and `"4"`, same role, an onboarding key in a
  hello, a NUL in the name, a short nonce, no version, a long version, no hello, an oversized frame, an Ed25519 key as `eph`, a
  low-order `eph`, a reflected signature): what the agent sent back and how it closed; `sealed-refusals` (replay,
  tampered, short, reordered, counter 0, a gap, the wrong direction's key, plain JSON after ready);
- the pure functions: canonical key spellings, fingerprints, a rotation proof, `plainWords`, every protocol refusal,
  `pingEvery` for sample values, close reasons, every method's answer cap, the limits, the Docker-off list and the
  full method list (the last two read from the Go agent's own `protocol` package);
- what the agent must say exactly as Core does: `text` (redaction of a secret in every form it travels in, the forms a
  value comes back in from compose and YAML, `${{ secrets.NAME }}` filled into compose files and env files with their
  refusals, the command convention), `sigv4` (one signed S3 request) and `backup` (an archive and an empty manifest in
  the encrypted backup format, made with fixed randomness, that the agent must open).

`go test ./...` in `agent/` replays them: the agent, given the same randomness and the other side's frames, writes
exactly the recorded frames (as listener and as dialer, the RPC included), redacts and fills in as Core does, signs
the same request alike and opens what Core encrypted.

## Where the agent is stricter than Core's TypeScript side

Deliberate, each tested:

- input for a call that arrives before its handler has said what to do with it is kept for it (up to 1024 inputs);
- answers and events over their caps are not sent: the call fails `too_large` on the agent's side (§6);
- a panic in a handler fails that call, never the process;
- the keys folder is made 0700 (Node's `mkdirSync` default is 0777 less the umask);
- logs are structured (`log/slog`, text by default, `VIGIL_LOG_FORMAT=json`); nothing secret is logged (no onboarding
  key, no value of a setting);
- the container list sorts names case-blind (`localeCompare` for plain names) and a container's networks by name;
- a pull whose progress stream reports an error fails (the stream's words in the Log);
- a repository path with a `.` or `..` part is refused (it named no repository).

## Design decisions

- **X25519, not FIPS-only.** The key agreement is X25519, which is not a FIPS-approved key agreement (SP 800-56A names
  the NIST curves); Ed25519 is approved (FIPS 186-5), as are HKDF-SHA256 and AES-GCM. With Go 1.27,
  `GODEBUG=fips140=on` runs the handshake and `GODEBUG=fips140=only` refuses it ("crypto/ecdh: use of X25519 is not
  allowed in FIPS 140-only mode"); Node's side would need an OpenSSL FIPS provider besides. A second key agreement is a
  second handshake to keep correct, so there is one. The path when FIPS-only is needed: a protocol 5 whose `eph` is a
  P-256 key (ECDH P-256, both libraries have it; or an X25519 + ML-KEM-768 hybrid, which also answers "record now,
  decrypt later") and nothing else changed: the transcript already signs `eph` and the protocol number, so the change
  is `ephemeral()`, `channelKeys()` and the label on each side.
- **An agent's version is said only to a Core it admitted**, in `ready`, signed (§3.3); neither its `/health` nor its
  hello says it. Core's own `/health` says Core's version: the upgrade helper reads it, and Core's pages are public to
  whoever reaches it.
- **Core → agent messages may be 64 MiB each.** Core is the side an agent trusts once it has proven its key (it may ask
  the host for anything), a single message is bounded, and everything large streams in 256 KiB pieces. Before the
  proof the limit is 64 KiB (§8).
- **The Engine API without Docker's client** (`docs/DEPENDENCIES.md › The Go agent`).
- **Port 0**: `VIGIL_PORT=abc` means "do not listen"; a port like `8461.5` stops the agent at start with words.
- **Core's own agent is a separate process**, an agent like any other, Core's key included: it retires a rotated-away
  Core key, is dialled with the new one, and is started again when it was away during the rotation. A process of
  Core's user can reach its socket; it can already read Core's data folder (the keys included).

Known limits: an agent that was away during a Core key rotation needs the new key by hand (it trusts only the old key,
and Core no longer signs with it); FIPS-only (above).

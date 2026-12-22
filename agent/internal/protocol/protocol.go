// Package protocol is what Core and an agent agree on, as packages/shared/src/protocol.ts, node/handshake.ts and
// rpc.ts say it (docs/AGENT_PROTOCOL.md): the protocol number, the transcript's label, the limits, the refusal
// words, and how large an answer to each call may be.
package protocol

import (
	"encoding/json"
	"math"
	"regexp"
	"time"

	"github.com/mako-code/vigil/agent/internal/js"
)

// Version is the one protocol spoken: any other number is refused before anything is signed.
const Version = 4

// Label starts every transcript; each direction's key has HKDF info Label + " d2l" or " l2d".
const Label = "vigil-handshake-v4"

const (
	// HandshakeFrameMax is the longest plain frame a handshake reads.
	HandshakeFrameMax = 16 * 1024
	// HandshakePayloadMax is what a socket may be sent in one message while its peer has proven nothing.
	HandshakePayloadMax = 64 * 1024
	// SocketPayloadMax is what Core may send in one message once proven (a deploy's files).
	SocketPayloadMax = 64 * 1024 * 1024
	// HandshakeStep is how long each handshake step waits for the other side's frame.
	HandshakeStep = 10 * time.Second
	// NonceBytes is the length of a hello's nonce.
	NonceBytes = 32

	MiB = 1024 * 1024
	// AnswerMax is what one answer to a call may weigh by default.
	AnswerMax = 8 * MiB
	// EventMax is what one streamed event may weigh.
	EventMax = 2 * MiB
)

// DockerOff is the error code of every Docker call on an agent with VIGIL_DOCKER=off.
const DockerOff = "docker_off"

// DockerOffMessage is that refusal's words (Core says them in the reader's language from the code).
const DockerOffMessage = "Docker is off on this agent (VIGIL_DOCKER=off): it runs sandboxes, host terminals and stats only."

var largeAnswers = []struct {
	re *regexp.Regexp
	n  int
}{
	{regexp.MustCompile(`^(compose\.(deploy|run|run_service)|build\.run|docker\.container\.run|git\.(ensure|commit)|command\.run|image\.scan|volume\.(backup|restore|outcome)|volume\.backup\.extract|msb\.)`), 32 * MiB},
	{regexp.MustCompile(`^(docker\.container\.logs|compose\.logs|swarm\.service\.logs)$`), 32 * MiB},
	{regexp.MustCompile(`^(files\.read|files\.compose_folders|compose\.files|compose\.config)$`), 16 * MiB},
}

// AnswerMaxOf is what one answer to method m may weigh (its JSON text): Core drops a larger one and fails the call.
func AnswerMaxOf(m string) int {
	for _, l := range largeAnswers {
		if l.re.MatchString(m) {
			return l.n
		}
	}
	return AnswerMax
}

// Refusal is protocolRefusal: what a side says when the other speaks another protocol, naming the side to upgrade.
// theirs is the hello's `protocol` as it came (any JSON, or nothing).
func Refusal(theirs json.RawMessage, theirRole string) string {
	n := math.NaN()
	var f any
	if len(theirs) > 0 && json.Unmarshal(theirs, &f) == nil {
		if x, ok := f.(float64); ok && x == math.Trunc(x) && !math.IsInf(x, 0) {
			n = x
		}
	}
	said := "no protocol number"
	if !math.IsNaN(n) {
		said = "protocol " + js.NumberString(n)
	}
	older := !(n > Version)
	var who string
	upgradeAgent, upgradeCore := "upgrade this agent to Core's version", "upgrade Core to this agent's version"
	if theirRole == "agent" {
		who = map[bool]string{true: upgradeAgent, false: upgradeCore}[older]
	} else {
		who = map[bool]string{true: upgradeCore, false: upgradeAgent}[older]
	}
	side := "Core"
	if theirRole == "agent" {
		side = "agent"
	}
	return "The " + side + " speaks " + said + "; this side speaks protocol " + js.NumberString(Version) + " only: " + who
}

// CloseReason is what refuse() puts in a close frame: at most 100 bytes of the words, printable ASCII, '?' for the rest.
func CloseReason(reason string) string {
	b := []byte(reason)
	if len(b) > 100 {
		b = b[:100]
	}
	out := make([]byte, len(b))
	for i, c := range b {
		if c >= 0x20 && c <= 0x7e {
			out[i] = c
		} else {
			out[i] = '?'
		}
	}
	return string(out)
}

// PingEvery is how often each side pings the other: VIGIL_PING_SECONDS, 15 by default, held to 1…300.
func PingEvery(env string) time.Duration {
	n := js.Number(env)
	s := 15.0
	if !math.IsNaN(n) && !math.IsInf(n, 0) && n > 0 {
		s = math.Min(300, math.Max(1, n))
	}
	return time.Duration(s * float64(time.Second))
}

// kept are the calls an agent without Docker still answers (docs/AGENT_PROTOCOL.md, the `docker_off` column).
var kept = map[string]bool{
	"agent.version": true, "system.info": true, "system.stats": true, "system.processes": true, "system.diagnostics": true,
	"keys.propose": true, "keys.commit": true, "keys.trust_core": true, "keys.retire_core": true,
	"secrets.list": true, "providers.list": true,
	"files.read": true, "files.compose_folders": true, "files.write": true, "files.list": true, "files.remove": true,
	"git.ensure": true, "git.commit": true, "git.ls_remote": true,
	"command.run": true, "net.probe": true,
	"terminal.list": true, "terminal.create": true, "terminal.delete": true, "terminal.delete_all": true,
	"terminal.attach": true, "terminal.execute": true, "terminal.run": true, "container.exec": true,
	"upgrade.how": true,
}

// WorksWithoutDocker says whether a call still works on an agent with Docker off.
func WorksWithoutDocker(m string) bool {
	return kept[m] || (len(m) > 4 && m[:4] == "msb.")
}

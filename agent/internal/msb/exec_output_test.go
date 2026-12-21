package msb

import (
	"strings"
	"sync"
	"testing"

	"github.com/mako-code/vigil/agent/internal/proc"
)

func TestExecOutputKeepsASecretWhole(t *testing.T) {
	t.Run("a secret cut by the flush of a long line is still hidden in a sandbox command's output", func(t *testing.T) {
		secret := "S3CR3T-VALUE-0123456789"
		var mu sync.Mutex
		var got strings.Builder
		p := &streamPump{mu: &mu, kind: "out", emit: func(e any) { got.WriteString(e.(proc.Out).Text) }, redact: []string{secret}}
		// one long line with no line break: the first piece ends inside the secret, past the 8 KiB the pump holds
		_, _ = p.Write([]byte(strings.Repeat("a", 8190) + secret[:6]))
		_, _ = p.Write([]byte(secret[6:] + strings.Repeat("b", 9000)))
		_, _ = p.Write([]byte("\n"))
		p.flush(p.carry)
		out := got.String()
		if strings.Contains(out, secret) {
			t.Fatal("the secret was streamed whole across two pieces")
		}
		if !strings.Contains(out, "«secret»") {
			t.Fatalf("the secret was not replaced")
		}
		if n := strings.Count(out, "a") + strings.Count(out, "b"); n != 8190+9000 {
			t.Errorf("output lost or repeated: %d", n)
		}
	})
}

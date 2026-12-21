package handshake

import (
	"regexp"

	"github.com/mako-code/vigil/agent/internal/js"
)

var control = regexp.MustCompile("[\u0000-\u001f\u007f-\u009f  ]+")

// PlainWords is words a peer chose made fit for a log line or an error someone reads: one line, no control
// characters, at most max characters (UTF-16 units, as the TypeScript side counts) and an ellipsis.
func PlainWords(v string, max int) string {
	t := js.Trim(control.ReplaceAllString(v, " "))
	if js.Len(t) > max {
		return js.Slice(t, max) + "…"
	}
	return t
}

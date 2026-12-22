package dockerx

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/safe"
)

// LogLine is a log line as Vigil shows it.
type LogLine struct {
	TS     *int64 `json:"ts,omitempty"`
	Stream string `json:"stream"`
	Text   string `json:"text"`
	Source string `json:"source,omitempty"`
}

// messageMax is the longest piece of a line Docker keeps as one message: a longer line is several messages, each with a
// timestamp of its own when they are asked for.
const messageMax = 16 * 1024

// livePiece is the most of one line a followed log holds back: a longer one goes on in pieces of it, so an event stays
// under what Core takes and a line that never ends is not gathered for ever.
const livePiece = 1024 * 1024

const stampMax = 40

var stampStart = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) `)

// logPart is a line of one stream that has not ended.
type logPart struct {
	text []byte
	ts   *int64
	open bool
}

// LogReader makes lines of a log as Docker sends it, in pieces of any size: a stream of frames (8-byte headers), or a
// TTY's raw output. A timestamp is read only when it was asked for, and only where Docker put it: before each message,
// also before those that go on a long line. A line that starts with a time of its own keeps it.
type LogReader struct {
	tty, stamps bool
	piece       int
	emit        func(LogLine)
	buf         []byte
	parts       [2]logPart
	// since is how much of the current message a TTY's log gave (below 0: no message begins inside this line)
	since int
}

// NewLogReader is a reader; piece is the most of one line held back (0: all of it).
func NewLogReader(tty, stamps bool, piece int, emit func(LogLine)) *LogReader {
	return &LogReader{tty: tty, stamps: stamps, piece: piece, emit: emit}
}

func (r *LogReader) out(i int) {
	p := &r.parts[i]
	t := p.text
	if len(t) > 0 && t[len(t)-1] == '\r' {
		t = t[:len(t)-1]
	}
	r.emit(LogLine{TS: p.ts, Stream: [2]string{"stdout", "stderr"}[i], Text: js.ValidUTF8(t)})
	*p = logPart{}
}

func (r *LogReader) add(i int, b []byte) {
	p := &r.parts[i]
	p.open = true
	p.text = append(p.text, b...)
	for r.piece > 0 && len(p.text) > r.piece {
		at := r.piece
		for at > r.piece-utf8.UTFMax && !utf8.RuneStart(p.text[at]) {
			at--
		}
		rest, ts := append([]byte(nil), p.text[at:]...), p.ts
		p.text = p.text[:at]
		r.emit(LogLine{TS: ts, Stream: [2]string{"stdout", "stderr"}[i], Text: js.ValidUTF8(p.text)})
		*p = logPart{text: rest, ts: ts, open: true}
	}
}

// stamp takes the timestamp off the front of a message; the first one of a line is the line's.
func (r *LogReader) stamp(i int, b []byte) []byte {
	m := stampStart.FindSubmatch(b[:min(len(b), stampMax)])
	if m == nil {
		return b
	}
	t, err := time.Parse(time.RFC3339Nano, string(m[1]))
	if err != nil {
		return b
	}
	if p := &r.parts[i]; !p.open {
		ms := t.UnixMilli()
		p.ts = &ms
	}
	return b[len(m[0]):]
}

func (r *LogReader) message(i int, b []byte) {
	if r.stamps {
		b = r.stamp(i, b)
	}
	for {
		nl := bytes.IndexByte(b, '\n')
		if nl < 0 {
			break
		}
		r.add(i, b[:nl])
		r.out(i)
		b = b[nl+1:]
	}
	if len(b) > 0 || r.parts[i].ts != nil {
		r.add(i, b)
	}
}

// Write takes the next bytes.
func (r *LogReader) Write(b []byte) (int, error) {
	r.buf = append(r.buf, b...)
	if r.tty {
		r.raw(false)
		return len(b), nil
	}
	at := 0
	for at+8 <= len(r.buf) {
		n := int(binary.BigEndian.Uint32(r.buf[at+4 : at+8]))
		if at+8+n > len(r.buf) {
			break
		}
		r.message(streamOf(r.buf[at]), r.buf[at+8:at+8+n])
		at += 8 + n
	}
	r.buf = append([]byte(nil), r.buf[at:]...)
	return len(b), nil
}

func streamOf(b byte) int {
	if b == 2 {
		return 1
	}
	return 0
}

// raw reads a TTY's output. Docker marks no message there: one begins with each line, and inside a line after every
// messageMax bytes.
func (r *LogReader) raw(end bool) {
	b := r.buf
	for len(b) > 0 {
		if r.stamps && (!r.parts[0].open || r.since == messageMax) {
			if !end && len(b) < stampMax && bytes.IndexByte(b, '\n') < 0 {
				break
			}
			rest := r.stamp(0, b)
			r.parts[0].open = true
			r.since = 0
			if len(rest) == len(b) {
				r.since = -1 << 62
			}
			if b = rest; len(b) == 0 {
				break
			}
		}
		take := len(b)
		if r.stamps && r.since >= 0 {
			take = min(take, messageMax-r.since)
		}
		nl := bytes.IndexByte(b[:take], '\n')
		if nl >= 0 {
			r.add(0, b[:nl])
			r.out(0)
			b = b[nl+1:]
			continue
		}
		r.add(0, b[:take])
		r.since += take
		b = b[take:]
	}
	r.buf = append([]byte(nil), b...)
}

// End gives what had no line end, and a frame cut short as far as it came.
func (r *LogReader) End() {
	if r.tty {
		r.raw(true)
	} else if len(r.buf) > 8 {
		r.message(streamOf(r.buf[0]), r.buf[8:])
	}
	r.buf = nil
	for i := range r.parts {
		if r.parts[i].open {
			r.out(i)
		}
	}
}

// Demux is a whole log's lines.
func Demux(buf []byte, tty, stamps bool) []LogLine {
	out := []LogLine{}
	r := NewLogReader(tty, stamps, 0, func(l LogLine) { out = append(out, l) })
	_, _ = r.Write(buf)
	r.End()
	return out
}

// Follow emits a following log stream's lines as they come, until it ends or ctx ends.
func Follow(ctx context.Context, body io.ReadCloser, tty, stamps bool, emit func(any)) {
	defer body.Close()
	stop := context.AfterFunc(ctx, func() { _ = safe.Do(func() { body.Close() }) })
	defer stop()
	r := NewLogReader(tty, stamps, livePiece, func(l LogLine) { emit(l) })
	buf := make([]byte, 64*1024)
	for {
		n, err := body.Read(buf)
		_, _ = r.Write(buf[:n])
		if err != nil {
			if ctx.Err() == nil {
				r.End()
			}
			return
		}
	}
}

// LogsQuery is the logs endpoint's query.
func LogsQuery(tail int, timestamps, follow bool, since int64) map[string]string {
	q := map[string]string{"stdout": "true", "stderr": "true", "tail": strconv.Itoa(tail), "timestamps": Bool(timestamps), "follow": Bool(follow)}
	if since > 0 {
		q["since"] = strconv.FormatInt(since/1000, 10)
	}
	return q
}

func query(m map[string]string) map[string][]string {
	q := map[string][]string{}
	for k, v := range m {
		q[k] = []string{v}
	}
	return q
}

// ContainerLogs is a container's last lines (since a time in ms, when given).
func (d *Client) ContainerLogs(ctx context.Context, name string, tail int, timestamps bool, since int64) ([]LogLine, error) {
	info, err := d.InspectContainer(ctx, name)
	if err != nil {
		return nil, err
	}
	res, err := d.Do(ctx, Req{Path: "/containers/" + Esc(name) + "/logs", Query: query(LogsQuery(tail, timestamps, false, since)), Kind: "container"})
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 512*1024*1024))
	if err != nil {
		return nil, err
	}
	return Demux(b, info.Config.Tty, timestamps), nil
}

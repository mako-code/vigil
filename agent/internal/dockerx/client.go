package dockerx

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/rpc"
)

// Client is one engine, spoken to over its HTTP API (unversioned paths: the engine's own API version, as dockerode
// does), through the socket or the tcp address DOCKER_HOST names.
type Client struct {
	http *http.Client
	base string
	// Host is DOCKER_HOST as given (or the default socket)
	Host string
}

// Connect is the engine DOCKER_HOST names (unix:///var/run/docker.sock when unset). Nothing is opened until a call.
func Connect() (*Client, error) {
	host := os.Getenv("DOCKER_HOST")
	if host == "" {
		host = "unix:///var/run/docker.sock"
	}
	tr := &http.Transport{MaxIdleConns: 8, IdleConnTimeout: 30 * time.Second, Proxy: nil, DisableCompression: true}
	c := &Client{Host: host}
	switch {
	case strings.HasPrefix(host, "unix://"):
		sock := strings.TrimPrefix(host, "unix://")
		tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sock)
		}
		c.base = "http://docker"
	case strings.HasPrefix(host, "tcp://"), strings.HasPrefix(host, "http://"):
		u, err := url.Parse(strings.Replace(host, "tcp://", "http://", 1))
		if err != nil {
			return nil, fmt.Errorf("DOCKER_HOST is not an address: %s", host)
		}
		port := u.Port()
		if port == "" {
			port = "2375"
		}
		c.base = "http://" + net.JoinHostPort(u.Hostname(), port)
	default:
		return nil, fmt.Errorf("DOCKER_HOST %s is not a unix:// or tcp:// address", host)
	}
	// the engine's answer is the answer. A redirect is never followed: Docker answers a path with dot
	// segments in it with one to the cleaned path, which would be another call than the one that was meant
	c.http = &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return c, nil
}

// Close lets the client's connections go.
func (d *Client) Close() error {
	d.http.CloseIdleConnections()
	return nil
}

// EngineError is the engine's refusal: its status and its own message (dockerode's error words around them).
type EngineError struct {
	Status  int
	Message string
	What    string
}

func (e *EngineError) Error() string {
	return fmt.Sprintf("(HTTP code %d) %s - %s ", e.Status, e.What, e.Message)
}

// Words are what the engine said (its message, or the reason when it said nothing), as a Log shows it.
func Words(err error) string {
	var e *EngineError
	if errors.As(err, &e) && e.Message != "" {
		return e.Message
	}
	if err == nil {
		return ""
	}
	return err.Error()
}

// Status is the engine's status for an error (0 for one that is not the engine's).
func Status(err error) int {
	var e *EngineError
	if errors.As(err, &e) {
		return e.Status
	}
	return 0
}

// IsNotFound says whether the engine answered 404.
func IsNotFound(err error) bool { return Status(err) == 404 }

func reason(status int, kind string) string {
	switch status {
	case 304:
		if kind == "" {
			return "not modified"
		}
		return kind
	case 400:
		return "bad parameter"
	case 401:
		return "unauthorized"
	case 403:
		return "forbidden"
	case 404:
		if kind == "" {
			return "not found"
		}
		return "no such " + kind
	case 409:
		return "conflict"
	case 500:
		return "server error"
	case 503:
		return "node is not part of a swarm"
	}
	return "unexpected"
}

// Req is one request to the engine.
type Req struct {
	Method string
	Path   string
	Query  url.Values
	// Body is sent as JSON (a []byte or io.Reader as it is)
	Body any
	// Auth goes in X-Registry-Auth
	Auth *Auth
	// Kind names what a 404 or 304 is about ("container": "no such container")
	Kind string
	// Timeout ends the request (0: only the context does)
	Timeout time.Duration
}

// Do sends a request and answers the response, its status under 300; anything else is an EngineError.
func (d *Client) Do(ctx context.Context, r Req) (*http.Response, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cancel := func() {}
	if r.Timeout > 0 {
		ctx, cancel = context.WithTimeout(ctx, r.Timeout)
	}
	u := d.base + r.Path
	if len(r.Query) > 0 {
		u += "?" + r.Query.Encode()
	}
	var body io.Reader
	ctype := ""
	switch b := r.Body.(type) {
	case nil:
	case []byte:
		body = bytes.NewReader(b)
		ctype = "application/json"
	case io.Reader:
		body = b
		ctype = "application/x-tar"
	default:
		buf, err := json.Marshal(b)
		if err != nil {
			cancel()
			return nil, err
		}
		body = bytes.NewReader(buf)
		ctype = "application/json"
	}
	method := r.Method
	if method == "" {
		method = http.MethodGet
	}
	req, err := http.NewRequestWithContext(ctx, method, u, body)
	if err != nil {
		cancel()
		return nil, err
	}
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	if r.Auth != nil {
		req.Header.Set("X-Registry-Auth", r.Auth.Header())
	}
	res, err := d.http.Do(req)
	if err != nil {
		cancel()
		if strings.HasPrefix(d.Host, "unix://") {
			return nil, fmt.Errorf("connect %s %s", errWord(err), strings.TrimPrefix(d.Host, "unix://"))
		}
		return nil, err
	}
	if res.StatusCode >= 300 {
		defer cancel()
		defer res.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(res.Body, 64*1024))
		msg := strings.TrimSpace(string(b))
		var j struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(b, &j) == nil && j.Message != "" {
			msg = j.Message
		}
		return nil, &EngineError{Status: res.StatusCode, Message: msg, What: reason(res.StatusCode, r.Kind)}
	}
	res.Body = &cancelBody{res.Body, cancel}
	return res, nil
}

func errWord(err error) string {
	s := err.Error()
	switch {
	case strings.Contains(s, "no such file"):
		return "ENOENT"
	case strings.Contains(s, "connection refused"):
		return "ECONNREFUSED"
	case strings.Contains(s, "permission denied"):
		return "EACCES"
	}
	return s
}

type cancelBody struct {
	io.ReadCloser
	cancel func()
}

func (b *cancelBody) Close() error {
	err := b.ReadCloser.Close()
	b.cancel()
	return err
}

// JSONMax is the most of a JSON answer that is read: an inspect or a list is far smaller, and an answer
// that is none of those (a stream, an export) is not read into memory to its end.
var JSONMax int64 = 128 * 1024 * 1024

// JSON sends a request and reads its JSON answer into out (nil reads and drops it).
func (d *Client) JSON(ctx context.Context, r Req, out any) error {
	res, err := d.Do(ctx, r)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if out == nil {
		_, _ = io.Copy(io.Discard, res.Body)
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, JSONMax+1))
	if err != nil {
		return err
	}
	if int64(len(b)) > JSONMax {
		return fmt.Errorf("The engine's answer to %s is larger than %d MiB: not read", r.Path, JSONMax/(1024*1024))
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	return json.Unmarshal(b, out)
}

// Raw is a GET's JSON answer as it came (what an inspect call returns to Core).
func (d *Client) Raw(ctx context.Context, path, kind string) (json.RawMessage, error) {
	var out json.RawMessage
	if err := d.JSON(ctx, Req{Path: path, Kind: kind}, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Esc is a path segment.
func Esc(s string) string { return url.PathEscape(s) }

// Q is a query from pairs.
func Q(kv ...string) url.Values {
	q := url.Values{}
	for i := 0; i+1 < len(kv); i += 2 {
		q.Set(kv[i], kv[i+1])
	}
	return q
}

// Bool is a query flag as dockerode writes it.
func Bool(b bool) string { return strconv.FormatBool(b) }

// Auth is a registry login for pulls and the distribution endpoint.
type Auth struct {
	Username      string `json:"username"`
	Password      string `json:"password"`
	ServerAddress string `json:"serveraddress"`
}

// Header is X-Registry-Auth's value: base64 in the alphabet for URLs, the only one Docker reads there (with the other
// one a password with a ~ or a ? in the wrong place was no login).
func (a *Auth) Header() string {
	b, _ := json.Marshal(a)
	return base64.URLEncoding.EncodeToString(b)
}

// RegistryAuth is a registry account as Core sends it.
type RegistryAuth struct {
	Domain   string `json:"domain,omitempty"`
	Username string `json:"username,omitempty"`
	Token    string `json:"token,omitempty"`
}

// AuthOf is the login for a registry account (none without a user).
func AuthOf(r *RegistryAuth) *Auth {
	if r == nil || r.Username == "" {
		return nil
	}
	addr := r.Domain
	if addr == "" || addr == "docker.io" {
		addr = "https://index.docker.io/v1/"
	}
	return &Auth{Username: r.Username, Password: r.Token, ServerAddress: addr}
}

// Err is an engine error as it travels: a 404 is not_found (Core answers 404).
func Err(err error) error {
	if err == nil {
		return nil
	}
	if IsNotFound(err) {
		return &rpc.Error{Message: err.Error(), Code: "not_found"}
	}
	return err
}

// Package s3 is S3 (or anything that speaks its API: MinIO, R2, B2…), path-style and signed with SigV4 by hand, for
// volume backups. Every request goes to an address the probe guard checked (the
// connection pinned to it), over https unless the settings allow plain http, and a redirect is an answer, never
// followed. A large upload goes in parts, one part in memory at a time. Errors say what S3 said, never the keys.
package s3

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/probe"
	"github.com/mako-code/vigil/agent/internal/text"
)

// Settings are VolumeBackupS3.
type Settings struct {
	Endpoint        string `json:"endpoint"`
	Bucket          string `json:"bucket"`
	Region          string `json:"region"`
	Prefix          string `json:"prefix"`
	AccessKeyID     string `json:"access_key_id"`
	SecretAccessKey string `json:"secret_access_key"`
	AllowHTTP       bool   `json:"allow_http,omitempty"`
}

func (c *Settings) region() string {
	if c.Region == "" {
		return "us-east-1"
	}
	return c.Region
}

// EndpointURL is where requests go (AWS for the region when none is set).
func (c *Settings) EndpointURL() string {
	e := c.Endpoint
	if e == "" {
		e = "https://s3." + c.region() + ".amazonaws.com"
	}
	return strings.TrimRight(e, "/")
}

// Key is an object's key under the settings' prefix.
func (c *Settings) Key(key string) string { return strings.TrimLeft(c.Prefix+key, "/") }

// Error is what S3 (or reaching it) said.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func (c *Settings) words(msg string) string {
	var secrets []string
	for _, x := range []string{c.SecretAccessKey, c.AccessKeyID} {
		if len(x) >= 4 {
			secrets = append(secrets, x)
		}
	}
	return text.Redact(msg, secrets)
}

func encRFC(s string) string {
	e := text.EncodeURIComponent(s)
	return strings.NewReplacer("!", "%21", "'", "%27", "(", "%28", ")", "%29", "*", "%2A").Replace(e)
}

func sha(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

func hm(k []byte, s string) []byte {
	m := hmac.New(sha256.New, k)
	m.Write([]byte(s))
	return m.Sum(nil)
}

var spaces = regexp.MustCompile(`\s+`)

// Sign is AWS Signature Version 4: the headers to send (host, x-amz-date, authorization and the ones given).
func Sign(method, rawURL, region, service string, headers map[string]string, body []byte, accessKey, secret string, now time.Time) map[string]string {
	u, _ := url.Parse(rawURL)
	amzDate := now.UTC().Format("20060102T150405Z")
	day := amzDate[:8]
	h := map[string]string{}
	for k, v := range headers {
		h[strings.ToLower(k)] = v
	}
	h["host"] = u.Host
	h["x-amz-date"] = amzDate
	names := make([]string, 0, len(h))
	for k := range h {
		names = append(names, k)
	}
	sort.Strings(names)
	var canonHeaders strings.Builder
	for _, n := range names {
		canonHeaders.WriteString(n + ":" + spaces.ReplaceAllString(strings.TrimSpace(h[n]), " ") + "\n")
	}
	signed := strings.Join(names, ";")
	segs := strings.Split(u.EscapedPath(), "/")
	for i, s := range segs {
		d, err := url.PathUnescape(s)
		if err != nil {
			d = s
		}
		segs[i] = encRFC(d)
	}
	path := strings.Join(segs, "/")
	if path == "" {
		path = "/"
	}
	type kv struct{ k, v string }
	var q []kv
	for k, vs := range u.Query() {
		for _, v := range vs {
			q = append(q, kv{encRFC(k), encRFC(v)})
		}
	}
	sort.Slice(q, func(i, j int) bool {
		if q[i].k == q[j].k {
			return q[i].v < q[j].v
		}
		return q[i].k < q[j].k
	})
	qs := make([]string, len(q))
	for i, x := range q {
		qs[i] = x.k + "=" + x.v
	}
	canonical := strings.Join([]string{strings.ToUpper(method), path, strings.Join(qs, "&"), canonHeaders.String(), signed, sha(body)}, "\n")
	scope := day + "/" + region + "/" + service + "/aws4_request"
	toSign := strings.Join([]string{"AWS4-HMAC-SHA256", amzDate, scope, sha([]byte(canonical))}, "\n")
	key := hm(hm(hm(hm([]byte("AWS4"+secret), day), region), service), "aws4_request")
	sig := hex.EncodeToString(hm(key, toSign))
	h["authorization"] = "AWS4-HMAC-SHA256 Credential=" + accessKey + "/" + scope + ", SignedHeaders=" + signed + ", Signature=" + sig
	return h
}

var codeRe = regexp.MustCompile(`<Code>([^<]+)</Code>`)

// Request is one signed request; its response (status under 300), or an error in words.
func (c *Settings) Request(ctx context.Context, method, key string, query map[string]string, body []byte, headers map[string]string) (*http.Response, error) {
	if c.Bucket == "" || c.AccessKeyID == "" || c.SecretAccessKey == "" {
		return nil, &Error{"S3 is not set up (a bucket and keys)"}
	}
	ep := c.EndpointURL()
	if !strings.HasPrefix(strings.ToLower(ep), "https://") && !c.AllowHTTP {
		host := ep
		if u, err := url.Parse(ep); err == nil {
			host = u.Host
		}
		return nil, &Error{"The S3 endpoint " + host + " is not https, and plain http was not allowed"}
	}
	segs := strings.Split(key, "/")
	for i, s := range segs {
		segs[i] = encRFC(s)
	}
	path := "/" + encRFC(c.Bucket) + "/" + strings.Join(segs, "/")
	var qs []string
	for k, v := range query {
		qs = append(qs, encRFC(k)+"="+encRFC(v))
	}
	sort.Strings(qs)
	raw := ep + path
	if len(qs) > 0 {
		raw += "?" + strings.Join(qs, "&")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, &Error{"The S3 endpoint is not a URL"}
	}
	target, err := probe.GuardHost(ctx, u.Hostname(), false)
	if err != nil {
		return nil, &Error{"Not sent to " + u.Host + ": " + err.Error()}
	}
	if body == nil {
		body = []byte{}
	}
	h := map[string]string{}
	for k, v := range headers {
		h[k] = v
	}
	h["x-amz-content-sha256"] = sha(body)
	signed := Sign(method, u.String(), c.region(), "s3", h, body, c.AccessKeyID, c.SecretAccessKey, time.Now())
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	tr := &http.Transport{
		Proxy:             nil,
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 30 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(target.Address, port))
		},
		ResponseHeaderTimeout: 120 * time.Second,
	}
	client := &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	for k, v := range signed {
		if k == "host" {
			continue
		}
		req.Header.Set(k, v)
	}
	if len(body) > 0 || method == "PUT" || method == "POST" {
		req.ContentLength = int64(len(body))
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, &Error{c.words("S3 could not be reached: " + err.Error())}
	}
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return res, nil
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return nil, &Error{"S3 answered with a redirect; nothing is sent on to another address"}
	}
	b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	t := string(b)
	if len(t) > 400 {
		t = t[:400]
	}
	msg := "S3 said " + strconv.Itoa(res.StatusCode)
	if m := codeRe.FindStringSubmatch(t); m != nil {
		msg += " " + m[1]
	} else if t != "" {
		msg += ": " + t
	}
	return nil, &Error{c.words(msg)}
}

// Put PUTs one object whole.
func (c *Settings) Put(ctx context.Context, key string, body []byte, contentType string) error {
	res, err := c.Request(ctx, "PUT", key, nil, body, map[string]string{"content-type": contentType})
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return res.Body.Close()
}

// Get GETs one object, as a stream.
func (c *Settings) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	res, err := c.Request(ctx, "GET", key, nil, nil, nil)
	if err != nil {
		return nil, err
	}
	return res.Body, nil
}

// Delete deletes one object.
func (c *Settings) Delete(ctx context.Context, key string) error {
	res, err := c.Request(ctx, "DELETE", key, nil, nil, nil)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return res.Body.Close()
}

const mib = 1024 * 1024

// partSize is 8 MiB, growing by 8 MiB every thousand parts (S3 takes 10 000 parts).
func partSize(n int) int { return 8 * mib * (1 + (n-1)/1000) }

var uploadIDRe = regexp.MustCompile(`<UploadId>([^<]+)</UploadId>`)
var completeErr = regexp.MustCompile(`(?s)<Error>.*?<Code>([^<]+)</Code>`)

// Upload is an upload as a writer: what is written goes up in parts (one in memory at a time), or as one PUT when it
// all fits in the first part. A failure aborts the multipart upload.
type Upload struct {
	c        *Settings
	key      string
	ctype    string
	ctx      context.Context
	buf      []byte
	uploadID string
	parts    []string
	// Sent is the bytes sent so far
	Sent int64
	err  error
}

// NewUpload is an upload of key.
func NewUpload(ctx context.Context, c *Settings, key, contentType string) *Upload {
	return &Upload{c: c, key: key, ctype: contentType, ctx: ctx}
}

func readAll(res *http.Response) (string, error) {
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, mib+1))
	if len(b) > mib {
		return "", &Error{"S3 answered with more than expected"}
	}
	return string(b), err
}

func (u *Upload) flush(final bool) error {
	for {
		need := partSize(len(u.parts) + 1)
		if !(len(u.buf) >= need || (final && len(u.buf) > 0)) {
			return nil
		}
		k := min(need, len(u.buf))
		part := u.buf[:k]
		if u.uploadID == "" {
			res, err := u.c.Request(u.ctx, "POST", u.key, map[string]string{"uploads": ""}, nil, map[string]string{"content-type": u.ctype})
			if err != nil {
				return err
			}
			t, err := readAll(res)
			if err != nil {
				return err
			}
			if m := uploadIDRe.FindStringSubmatch(t); m != nil {
				u.uploadID = m[1]
			}
			if u.uploadID == "" {
				return &Error{"S3 did not start the multipart upload"}
			}
		}
		res, err := u.c.Request(u.ctx, "PUT", u.key, map[string]string{"partNumber": strconv.Itoa(len(u.parts) + 1), "uploadId": u.uploadID}, part, nil)
		if err != nil {
			return err
		}
		_, _ = io.Copy(io.Discard, res.Body)
		res.Body.Close()
		etag := res.Header.Get("etag")
		if etag == "" {
			return &Error{"S3 did not answer a part with its ETag"}
		}
		u.parts = append(u.parts, etag)
		u.Sent += int64(len(part))
		u.buf = append([]byte(nil), u.buf[k:]...)
		if !final {
			return nil
		}
	}
}

func (u *Upload) Write(p []byte) (int, error) {
	if u.err != nil {
		return 0, u.err
	}
	u.buf = append(u.buf, p...)
	if len(u.buf) < partSize(len(u.parts)+1) {
		return len(p), nil
	}
	if err := u.flush(false); err != nil {
		u.err = err
		u.Abort()
		return 0, err
	}
	return len(p), nil
}

// Close finishes the upload.
func (u *Upload) Close() error {
	if u.err != nil {
		return u.err
	}
	err := func() error {
		if u.uploadID == "" {
			if err := u.c.Put(u.ctx, u.key, u.buf, u.ctype); err != nil {
				return err
			}
			u.Sent = int64(len(u.buf))
			u.buf = nil
			return nil
		}
		if err := u.flush(true); err != nil {
			return err
		}
		var xml strings.Builder
		xml.WriteString("<CompleteMultipartUpload>")
		for i, e := range u.parts {
			xml.WriteString(fmt.Sprintf("<Part><PartNumber>%d</PartNumber><ETag>%s</ETag></Part>", i+1, strings.NewReplacer("<", "", ">", "", "&", "").Replace(e)))
		}
		xml.WriteString("</CompleteMultipartUpload>")
		res, err := u.c.Request(u.ctx, "POST", u.key, map[string]string{"uploadId": u.uploadID}, []byte(xml.String()), map[string]string{"content-type": "application/xml"})
		if err != nil {
			return err
		}
		t, err := readAll(res)
		if err != nil {
			return err
		}
		if m := completeErr.FindStringSubmatch(t); m != nil {
			return &Error{"S3 said " + m[1] + " when the upload was completed"}
		}
		return nil
	}()
	if err != nil {
		u.err = err
		u.Abort()
	}
	return err
}

// Abort stops a multipart upload (its parts are dropped by S3).
func (u *Upload) Abort() {
	if u.uploadID == "" {
		return
	}
	id := u.uploadID
	u.uploadID = ""
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		if res, err := u.c.Request(ctx, "DELETE", u.key, map[string]string{"uploadId": id}, nil, nil); err == nil {
			res.Body.Close()
		}
	}()
}

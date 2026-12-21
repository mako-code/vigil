package s3

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// SigV4 as Core signs it (packages/shared/src/node/sigv4.ts): the same headers for the same request.
func TestSignAsCore(t *testing.T) {
	b, err := os.ReadFile("../../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Sigv4 struct {
			Request struct {
				Method, URL, Region, Service, Body, AccessKeyID, SecretAccessKey, Date string
				Headers                                                                map[string]string
			} `json:"request"`
			Headers map[string]string `json:"headers"`
		} `json:"sigv4"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	r := v.Sigv4.Request
	now, _ := time.Parse(time.RFC3339, r.Date)
	got := Sign(r.Method, r.URL, r.Region, r.Service, r.Headers, []byte(r.Body), r.AccessKeyID, r.SecretAccessKey, now)
	for k, want := range v.Sigv4.Headers {
		if got[k] != want {
			t.Errorf("%s:\n got %q\nwant %q", k, got[k], want)
		}
	}
}

func TestRefusals(t *testing.T) {
	c := &Settings{Bucket: "b", AccessKeyID: "AKID", SecretAccessKey: "secret-value", Endpoint: "http://s3.example.com"}
	if _, err := c.Request(t.Context(), "GET", "k", nil, nil, nil); err == nil || !strings.Contains(err.Error(), "is not https, and plain http was not allowed") {
		t.Errorf("plain http: %v", err)
	}
	c = &Settings{Bucket: "b", AccessKeyID: "AKID", SecretAccessKey: "secret-value", Endpoint: "https://169.254.169.254"}
	if _, err := c.Request(t.Context(), "GET", "k", nil, nil, nil); err == nil || !strings.Contains(err.Error(), "Not sent to 169.254.169.254: a link-local address") {
		t.Errorf("metadata: %v", err)
	}
	if _, err := (&Settings{}).Request(t.Context(), "GET", "k", nil, nil, nil); err == nil || !strings.Contains(err.Error(), "S3 is not set up") {
		t.Errorf("unset: %v", err)
	}
	if (&Settings{Prefix: "/a/"}).Key("b") != "a/b" || partSize(1) != 8*mib || partSize(1001) != 16*mib {
		t.Error("keys and parts")
	}
}

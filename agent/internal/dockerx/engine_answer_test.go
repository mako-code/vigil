package dockerx

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTheEnginesAnswerIsTheAnswer(t *testing.T) {
	var moved bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/a":
			http.Redirect(w, r, "/b", http.StatusMovedPermanently)
		case "/b":
			moved = true
			_, _ = w.Write([]byte(`{}`))
		case "/big":
			_, _ = w.Write([]byte(`"` + strings.Repeat("x", 4096) + `"`))
		}
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := Connect()
	if err != nil {
		t.Fatal(err)
	}
	t.Run("a redirect from the engine is an error, never followed", func(t *testing.T) {
		var out any
		err := d.JSON(context.Background(), Req{Path: "/a"}, &out)
		if err == nil || Status(err) != 301 || moved {
			t.Fatalf("followed: err=%v moved=%v", err, moved)
		}
	})
	t.Run("a JSON answer larger than the cap is not read into memory", func(t *testing.T) {
		was := JSONMax
		JSONMax = 1024
		defer func() { JSONMax = was }()
		var out any
		if err := d.JSON(context.Background(), Req{Path: "/big"}, &out); err == nil || !strings.Contains(err.Error(), "larger than") {
			t.Fatalf("read: %v", err)
		}
		JSONMax = was
		if err := d.JSON(context.Background(), Req{Path: "/big"}, &out); err != nil {
			t.Fatal(err)
		}
	})
}

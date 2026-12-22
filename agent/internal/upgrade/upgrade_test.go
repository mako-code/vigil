package upgrade

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/self"
)

const D = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// an upgrade names its image by digest, never by a tag.
func TestImageRefusal(t *testing.T) {
	for _, ok := range []string{"ghcr.io/mako-code/vigil-agent@" + D, "localhost:5000/vigil-core@" + D} {
		if ImageRefusal(ok) != "" {
			t.Error(ok)
		}
	}
	for _, bad := range []string{"ghcr.io/mako-code/vigil-agent:1.2.3", "vigil-agent:latest", "vigil-agent", "vigil-agent@sha256:" + strings.Repeat("ab", 31), "vigil-agent@" + D + " --privileged", "@" + D, ""} {
		if !strings.Contains(ImageRefusal(bad), "by digest") {
			t.Error(bad)
		}
	}
}

// The helper starts only the image that was pulled, for this kind, at the version asked for.
func TestStartRefusal(t *testing.T) {
	img := "ghcr.io/mako-code/vigil-agent@" + D
	s := func(title, v string) *Says { return &Says{Title: title, Version: v} }
	if StartRefusal(img, s("vigil-agent", "1.2.3"), "agent", "1.2.3") != "" || StartRefusal(img, s("vigil-core", "1.2.3"), "core", "1.2.3") != "" {
		t.Fatal("allowed")
	}
	for want, got := range map[string]string{
		"not on this host":          StartRefusal(img, nil, "agent", "1.2.3"),
		"not the vigil-agent image": StartRefusal(img, s("vigil-core", "1.2.3"), "agent", "1.2.3"),
		"not the vigil-core image (its title label says nothing)": StartRefusal(img, s("", "1.2.3"), "core", "1.2.3"),
		"says it is version 1.2.2, not 1.2.3":                     StartRefusal(img, s("vigil-agent", "1.2.2"), "agent", "1.2.3"),
		"says it is no version":                                   StartRefusal(img, s("vigil-agent", ""), "agent", "1.2.3"),
		"not the version asked for":                               StartRefusal(img, s("vigil-agent", "1.2.3"), "agent", ""),
	} {
		if !strings.Contains(got, want) {
			t.Errorf("%q: %q", want, got)
		}
	}
	if x := ImageSays(map[string]any{"Env": []any{"PATH=/x", "VIGIL_VERSION=0.9.2"}, "Labels": map[string]any{"org.opencontainers.image.title": "vigil-agent"}}); x.Version != "0.9.2" || x.Title != "vigil-agent" {
		t.Error(x)
	}
}

const id = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"

func old() (*ContainerInspect, map[string]any) {
	img := map[string]any{
		"Env": []any{"PATH=/usr/local/bin:/usr/bin", "VIGIL_VERSION=0.9.1"}, "Cmd": []any{"vigil-agent"}, "Entrypoint": []any{"/usr/bin/tini", "--"},
		"WorkingDir": "/", "Labels": map[string]any{"org.opencontainers.image.title": "vigil-agent"}, "ExposedPorts": map[string]any{"8461/tcp": map[string]any{}},
	}
	raw := `{"Id":"` + id + `","Name":"/vigil-agent","Image":"sha256:old",
	"Config":{"Hostname":"` + id[:12] + `","Env":["PATH=/usr/local/bin:/usr/bin","VIGIL_VERSION=0.9.1","VIGIL_TRUST_FIRST_CORE=1","VIGIL_SECRET_DB=x"],"Cmd":["vigil-agent"],"Entrypoint":["/usr/bin/tini","--"],"WorkingDir":"/",
	 "Labels":{"org.opencontainers.image.title":"vigil-agent","com.example.team":"ops"},"ExposedPorts":{"8461/tcp":{},"9000/tcp":{}}},
	"HostConfig":{"Binds":["/var/run/docker.sock:/var/run/docker.sock","/proc:/host/proc:ro"],"RestartPolicy":{"Name":"unless-stopped"},"NetworkMode":"edge"},
	"Mounts":[{"Type":"bind","Source":"/var/run/docker.sock","Destination":"/var/run/docker.sock"},{"Type":"bind","Source":"/proc","Destination":"/host/proc","RW":false},{"Type":"volume","Name":"5f1e0anonymous","Destination":"/etc/vigil","RW":true}],
	"NetworkSettings":{"Networks":{"edge":{"Aliases":["agent","` + id[:12] + `"],"IPAMConfig":{"IPv4Address":"10.9.0.5"}},"monitoring":{"Aliases":null,"IPAMConfig":null}}}}`
	var c ContainerInspect
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		panic(err)
	}
	return &c, img
}

func TestRecreateSpec(t *testing.T) {
	c, img := old()
	s := RecreateSpec(c, img, "ghcr.io/mako-code/vigil-agent@sha256:new")
	b := s.Body
	if s.Name != "vigil-agent" || b["Image"] != "ghcr.io/mako-code/vigil-agent@sha256:new" {
		t.Fatal(s)
	}
	if !reflect.DeepEqual(b["Env"], []string{"VIGIL_TRUST_FIRST_CORE=1", "VIGIL_SECRET_DB=x"}) || !reflect.DeepEqual(b["Labels"], map[string]string{"com.example.team": "ops"}) {
		t.Fatalf("%v %v", b["Env"], b["Labels"])
	}
	for _, k := range []string{"Cmd", "Entrypoint", "WorkingDir", "Healthcheck", "Hostname"} {
		if _, ok := b[k]; ok {
			t.Errorf("%s carried over", k)
		}
	}
	if !reflect.DeepEqual(b["ExposedPorts"], map[string]any{"9000/tcp": map[string]any{}}) {
		t.Error(b["ExposedPorts"])
	}
	host := b["HostConfig"].(map[string]any)
	if !reflect.DeepEqual(host["Binds"], []string{"/var/run/docker.sock:/var/run/docker.sock", "/proc:/host/proc:ro", "5f1e0anonymous:/etc/vigil"}) {
		t.Error(host["Binds"])
	}
	ep := b["NetworkingConfig"].(map[string]any)["EndpointsConfig"].(map[string]any)["edge"].(map[string]any)
	if !reflect.DeepEqual(ep["Aliases"], []string{"agent"}) || len(s.Connect) != 1 || s.Connect[0].Network != "monitoring" || len(s.Connect[0].Config) != 0 {
		t.Fatalf("%v %v", ep, s.Connect)
	}
	c.Config["Hostname"], c.Config["User"], c.Config["Cmd"] = "edge-agent", "1000", []any{"vigil-agent", "--x"}
	s = RecreateSpec(c, img, "img")
	if s.Body["Hostname"] != "edge-agent" || s.Body["User"] != "1000" || s.Body["Cmd"] == nil {
		t.Fatal(s.Body)
	}
	c, img = old()
	c.HostConfig["NetworkMode"] = "host"
	if s := RecreateSpec(c, img, "img"); s.Body["NetworkingConfig"] != nil || len(s.Connect) != 0 {
		t.Fatal("host networking")
	}
	c, _ = old()
	if bare := RecreateSpec(c, nil, "img"); len(bare.Body["Env"].([]string)) != 4 {
		t.Fatal("without its image")
	}
}

func TestHelperBindsAndResult(t *testing.T) {
	c, _ := old()
	if !reflect.DeepEqual(HelperBinds(c, "agent", ""), []string{"/var/run/docker.sock:/var/run/docker.sock"}) {
		t.Fatal(HelperBinds(c, "agent", ""))
	}
	c.Mounts = append(c.Mounts, Mount{Type: "volume", Name: "vigil-data", Destination: "/var/lib/vigil"})
	if !reflect.DeepEqual(HelperBinds(c, "core", "/var/lib/vigil"), []string{"/var/run/docker.sock:/var/run/docker.sock", "vigil-data:/var/lib/vigil"}) {
		t.Fatal("core")
	}
	r := ReadResult("2026-11-23T10:00:00Z Upgrading\n" + ResultMark + `{"ok":false,"rolled_back":true,"why":"x","version":"0.9.3","at":1}`)
	if r == nil || r.OK || !*r.RolledBack || r.Why != "x" || r.Version != "0.9.3" {
		t.Fatal(r)
	}
	if ReadResult("nothing") != nil {
		t.Fatal("none")
	}
	if !AgentConnected.MatchString(`time=x level=INFO msg="Connected to Core at wss://v as edge"`) {
		t.Fatal("the Go agent's line")
	}
}

// An agent started with --rm is never swapped: Docker removes it when it stops, and there is nothing to roll back to.
func TestNoSwapOfAContainerThatRemovesItself(t *testing.T) {
	var made bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		made = made || r.Method == http.MethodPost
		if strings.HasPrefix(r.URL.Path, "/images/") {
			_, _ = w.Write([]byte(`{"Id":"sha256:x","Config":{"Env":["VIGIL_VERSION=1.2.3"],"Labels":{"org.opencontainers.image.title":"vigil-agent"}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"Id":"` + id + `","Name":"/agent-1","HostConfig":{"AutoRemove":true}}`))
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := dockerx.Connect()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Start(context.Background(), d, "r/vigil-agent@"+D, "1.2.3", "1.2.2", "agent", 60, self.Marks{ID: id}); err == nil || !strings.Contains(err.Error(), "agent-1 was started with --rm") || made {
		t.Fatalf("%v, made something: %v", err, made)
	}
}

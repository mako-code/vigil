package config

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func envOf(m map[string]string) Env {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestDefaultsAndSettings(t *testing.T) {
	c, err := Read(envOf(map[string]string{"VIGIL_ROOT_DIR": "/tmp/r", "VIGIL_CORE_PUBLIC_KEYS": " a ,b\n,", "VIGIL_DISABLE_TERMINALS": "Yes"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != 8461 || c.PortSet || c.Bind != "0.0.0.0" || c.KeysDir != "/tmp/r/keys" || !c.Docker || c.PullPolicy != "always" || !c.DisableTerminals {
		t.Errorf("%+v", c)
	}
	if strings.Join(c.CorePublicKeys, "|") != "a|b" {
		t.Errorf("keys %v", c.CorePublicKeys)
	}
	if !c.MayListen() {
		t.Error("an agent with nothing to dial listens")
	}
	c, _ = Read(envOf(map[string]string{"VIGIL_CORE_ADDRESS": "wss://x"}))
	if c.MayListen() {
		t.Error("an outbound agent listens without VIGIL_PORT")
	}
	c, _ = Read(envOf(map[string]string{"VIGIL_PORT": "0", "VIGIL_DOCKER": "OFF"}))
	if c.Port != 0 || c.MayListen() || c.Docker {
		t.Errorf("%+v", c)
	}
}

func TestRefusedSettings(t *testing.T) {
	dir := t.TempDir()
	big := filepath.Join(dir, "big")
	_ = os.WriteFile(big, make([]byte, 1<<20+1), 0o600)
	for env, want := range map[string]string{
		"VIGIL_DOCKER=maybe":      `VIGIL_DOCKER is "maybe"`,
		"VIGIL_PULL_POLICY=never": `VIGIL_PULL_POLICY is "never"`,
		"VIGIL_PORT=8120.5":       `VIGIL_PORT is "8120.5"`,
		"VIGIL_PORT=70000":        `VIGIL_PORT is "70000"`,
		"VIGIL_ONBOARDING_KEY_FILE=" + filepath.Join(dir, "none"): "which cannot be read (ENOENT)",
		"VIGIL_ONBOARDING_KEY_FILE=" + big:                        "larger than 1 MiB",
		"VIGIL_ONBOARDING_KEY_FILE=" + dir:                        "not a plain file",
	} {
		k, v, _ := strings.Cut(env, "=")
		_, err := Read(envOf(map[string]string{k: v}))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", env, err)
		}
	}
	_, err := Read(envOf(map[string]string{"VIGIL_ONBOARDING_KEY": "s3cret", "VIGIL_ONBOARDING_KEY_FILE": big}))
	if err == nil || !strings.Contains(err.Error(), "both set") || strings.Contains(err.Error(), "s3cret") {
		t.Errorf("both: %v", err)
	}
	f := filepath.Join(dir, "key")
	_ = os.WriteFile(f, []byte(" ok_1.s3cret \n"), 0o600)
	c, err := Read(envOf(map[string]string{"VIGIL_ONBOARDING_KEY_FILE": f}))
	if err != nil || c.OnboardingKey != "ok_1.s3cret" {
		t.Errorf("from a file: %v %q", err, c.OnboardingKey)
	}
}

// What the agent pulls and runs by itself is named by its content: a tag can be moved, on Docker Hub or on a mirror.
func TestDefaultImagesArePinnedByDigest(t *testing.T) {
	c, err := Read(envOf(map[string]string{}))
	if err != nil {
		t.Fatal(err)
	}
	pinned := regexp.MustCompile(`^[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$`)
	for name, image := range map[string]string{"VIGIL_HELPER_IMAGE": c.HelperImage, "VIGIL_SCANNER_IMAGE": c.ScannerImage} {
		if !pinned.MatchString(image) {
			t.Errorf("%s defaults to %q, which is not pinned by digest", name, image)
		}
	}
	c, _ = Read(envOf(map[string]string{"VIGIL_HELPER_IMAGE": "mirror.example/busybox:1"}))
	if c.HelperImage != "mirror.example/busybox:1" {
		t.Errorf("a helper image someone set is %q", c.HelperImage)
	}
}

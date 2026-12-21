// Package config is the agent's settings, from its environment variables (VIGIL_*; docs/site/scripts/env.mjs lists
// them): a secret one also from the file VIGIL_<NAME>_FILE names.
package config

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/version"
)

// Config is what the agent was told. Every setting is read here, also those only some calls use (terminals, paths,
// the scanner, sandboxes, backups, pulls), so a wrong one stops the agent at start.
type Config struct {
	// Port is where it listens for Core (inbound); 0 does not.
	Port int
	// PortSet: VIGIL_PORT was given (an agent that dials Core listens only when it is).
	PortSet bool
	Bind    string
	// CoreAddress is where it dials Core (outbound), e.g. wss://vigil.example.com.
	CoreAddress   string
	ConnectAs     string
	OnboardingKey string
	// CorePublicKeys are the Core keys this agent trusts; none trusts the first Core and pins it.
	CorePublicKeys []string
	// TrustFirstCore (VIGIL_TRUST_FIRST_CORE) lets an agent with no Core key listen beyond loopback, or dial a plain
	// ws:// address beyond this host, and pin whoever is first.
	TrustFirstCore bool
	RootDir        string
	KeysDir        string

	DefaultTerminalCommand    string
	DisableTerminals          bool
	DisableContainerTerminals bool
	AllowedPaths              []string
	IgnoreMounts              []string
	ProcDir                   string
	StatsIntervalMs           float64
	ScannerImage              string
	ScannerCacheVolume        string
	MsbBin                    string
	MsbHypervisor             string
	VolumeBackupDir           string
	PullPolicy                string
	// Docker: the agent drives a Docker engine (VIGIL_DOCKER, on by default).
	Docker bool
	// PingSeconds is VIGIL_PING_SECONDS as given.
	PingSeconds string
	Version     string
	// Socket is a unix socket to listen on in place of a TCP port (VIGIL_SOCKET; Core's own agent): 0600, this user's
	Socket string
	// ExitWithStdin stops the agent when its stdin closes (VIGIL_EXIT_WITH_STDIN: Core's own agent ends with Core)
	ExitWithStdin bool
	// HelperImage is the image volume helpers run (VIGIL_HELPER_IMAGE, busybox:1.37 by digest)
	HelperImage string
	// Secrets are this host's own secrets (VIGIL_SECRET_<NAME> or its _FILE): ${{ secrets.NAME }} filled in here, never sent to Core
	Secrets map[string]string
	// GitProviders and ImageRegistries are the agent's own accounts (JSON, or from their _FILE)
	GitProviders    string
	ImageRegistries string
}

// DefaultPort is where an agent listens for Core when VIGIL_PORT is not set.
const DefaultPort = 8461

// Env is where settings come from (os.LookupEnv, or a map in tests).
type Env func(string) (string, bool)

var listSplit = regexp.MustCompile(`[,\n]`)

func list(v string) []string {
	var out []string
	for _, s := range listSplit.Split(v, -1) {
		if t := js.Trim(s); t != "" {
			out = append(out, t)
		}
	}
	return out
}

var truthy = regexp.MustCompile(`(?i)^(1|true|yes|on)$`)

// DockerSetting reads VIGIL_DOCKER: on (unset or empty) or off; anything else stops the agent with the reason.
func DockerSetting(v string) (bool, error) {
	switch strings.ToLower(js.Trim(v)) {
	case "", "on", "true", "1", "yes":
		return true, nil
	case "off", "false", "0", "no":
		return false, nil
	}
	return false, fmt.Errorf("VIGIL_DOCKER is %q: it is on (drive this host's Docker, the default) or off (no Docker: sandboxes, host terminals and stats only)", v)
}

// PullPolicy reads VIGIL_PULL_POLICY: always (unset or empty) or missing.
func PullPolicy(v string) (string, error) {
	switch strings.ToLower(js.Trim(v)) {
	case "", "always":
		return "always", nil
	case "missing":
		return "missing", nil
	}
	return "", fmt.Errorf("VIGIL_PULL_POLICY is %q: it is always (pull on every deploy) or missing (pull only an image this host does not have)", v)
}

const maxSecretFile = 1024 * 1024

// envOrFile is name from the environment, or from the file name_FILE names (trimmed). Both set is an error naming the
// variable; a file that cannot be read is an error naming the file. No value is ever in an error.
func envOrFile(env Env, name string) (string, error) {
	file, fileSet := env(name + "_FILE")
	v, _ := env(name)
	if !fileSet || file == "" {
		return v, nil
	}
	if v != "" {
		return "", fmt.Errorf("%s and %s_FILE are both set: set only one of them", name, name)
	}
	st, err := os.Stat(file)
	if err != nil {
		return "", fmt.Errorf("%s_FILE names %s, which cannot be read (%s)", name, file, errCode(err))
	}
	if !st.Mode().IsRegular() {
		return "", fmt.Errorf("%s_FILE names %s, which cannot be read (not a plain file)", name, file)
	}
	if st.Size() > maxSecretFile {
		return "", fmt.Errorf("%s_FILE names %s, which is larger than 1 MiB: it is not a secret", name, file)
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", fmt.Errorf("%s_FILE names %s, which cannot be read (%s)", name, file, errCode(err))
	}
	return js.Trim(string(b)), nil
}

func errCode(err error) string {
	switch {
	case errors.Is(err, os.ErrNotExist):
		return "ENOENT"
	case errors.Is(err, os.ErrPermission):
		return "EACCES"
	}
	return "unreadable"
}

// Read is the agent's settings from env.
func Read(env Env) (*Config, error) {
	if env == nil {
		env = os.LookupEnv
	}
	get := func(k string) (string, bool) { return env("VIGIL_" + k) }
	or := func(k, d string) string {
		if v, ok := get(k); ok {
			return v
		}
		return d
	}
	orNonEmpty := func(k, d string) string {
		if v, _ := get(k); v != "" {
			return v
		}
		return d
	}
	c := &Config{}
	portText, portSet := get("PORT")
	c.PortSet = portSet
	port := float64(DefaultPort)
	if portSet {
		port = js.Number(portText)
	}
	if math.IsNaN(port) || port <= 0 {
		c.Port = 0
	} else if port != math.Trunc(port) || port > 65535 {
		return nil, fmt.Errorf("VIGIL_PORT is %q: a port is a whole number from 1 to 65535 (0 does not listen)", portText)
	} else {
		c.Port = int(port)
	}
	c.Bind = or("BIND", "0.0.0.0")
	c.CoreAddress = or("CORE_ADDRESS", "")
	c.ConnectAs = or("CONNECT_AS", "")
	k, err := envOrFile(env, "VIGIL_ONBOARDING_KEY")
	if err != nil {
		return nil, err
	}
	c.OnboardingKey = k
	c.CorePublicKeys = list(or("CORE_PUBLIC_KEYS", ""))
	tf, _ := get("TRUST_FIRST_CORE")
	c.TrustFirstCore = regexp.MustCompile(`(?i)^(1|true|yes)$`).MatchString(tf)
	root, rootSet := get("ROOT_DIR")
	if !rootSet {
		if os.Getuid() == 0 {
			root = "/etc/vigil"
		} else {
			home, _ := os.UserHomeDir()
			root = filepath.Join(home, ".vigil")
		}
	}
	if c.RootDir, err = filepath.Abs(root); err != nil {
		return nil, err
	}
	c.KeysDir = or("KEYS_DIR", filepath.Join(c.RootDir, "keys"))
	shell := "bash"
	if runtime.GOOS == "darwin" {
		shell = "zsh"
	}
	c.DefaultTerminalCommand = or("DEFAULT_TERMINAL_COMMAND", shell)
	dt, _ := get("DISABLE_TERMINALS")
	c.DisableTerminals = truthy.MatchString(dt)
	dct, _ := get("DISABLE_CONTAINER_TERMINALS")
	c.DisableContainerTerminals = truthy.MatchString(dct)
	c.AllowedPaths = list(or("ALLOWED_PATHS", ""))
	c.IgnoreMounts = list(or("IGNORE_MOUNTS", ""))
	c.ProcDir = or("PROC_DIR", "/proc")
	c.StatsIntervalMs = js.Number(or("STATS_INTERVAL_MS", "5000"))
	c.ScannerImage = orNonEmpty("SCANNER_IMAGE", "aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36")
	c.ScannerCacheVolume = orNonEmpty("SCANNER_CACHE_VOLUME", "vigil-trivy-cache")
	c.MsbBin = or("MSB_BIN", "")
	c.MsbHypervisor = or("MSB_HYPERVISOR", "")
	c.VolumeBackupDir = or("VOLUME_BACKUP_DIR", "")
	pp, _ := get("PULL_POLICY")
	if c.PullPolicy, err = PullPolicy(pp); err != nil {
		return nil, err
	}
	d, _ := get("DOCKER")
	if c.Docker, err = DockerSetting(d); err != nil {
		return nil, err
	}
	c.PingSeconds, _ = get("PING_SECONDS")
	c.Socket, _ = get("SOCKET")
	ews, _ := get("EXIT_WITH_STDIN")
	c.ExitWithStdin = truthy.MatchString(ews)
	c.HelperImage = orNonEmpty("HELPER_IMAGE", "busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec")
	if c.Secrets, err = secrets(env); err != nil {
		return nil, err
	}
	if c.GitProviders, err = envOrFile(env, "VIGIL_GIT_PROVIDERS"); err != nil {
		return nil, err
	}
	if c.ImageRegistries, err = envOrFile(env, "VIGIL_IMAGE_REGISTRIES"); err != nil {
		return nil, err
	}
	vv, _ := get("VERSION")
	c.Version = version.Running(vv)
	return c, nil
}

var secretName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]*$`)

// Names lists the environment's names (os.Environ, or a test's map).
var Names = func() []string {
	var out []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		out = append(out, k)
	}
	return out
}

// secrets are VIGIL_SECRET_NAME=value, or VIGIL_SECRET_NAME_FILE naming a file that holds it.
func secrets(env Env) (map[string]string, error) {
	out := map[string]string{}
	const prefix = "VIGIL_SECRET_"
	for _, k := range Names() {
		if !strings.HasPrefix(k, prefix) {
			continue
		}
		v, ok := env(k)
		if !ok || v == "" {
			continue
		}
		fromFile := strings.HasSuffix(k, "_FILE") && len(k) > len(prefix)+5
		base := k
		if fromFile {
			base = k[:len(k)-5]
		}
		name := base[len(prefix):]
		if !secretName.MatchString(name) {
			continue
		}
		if !fromFile {
			if f, ok := env(k + "_FILE"); ok && f != "" {
				continue
			}
		}
		value := v
		if fromFile {
			var err error
			if value, err = envOrFile(env, base); err != nil {
				return nil, err
			}
		}
		if value != "" {
			out[name] = value
		}
	}
	return out, nil
}

// Loopback says whether the bind address is this host only.
func (c *Config) Loopback() bool {
	if c.Socket != "" {
		return true
	}
	switch c.Bind {
	case "127.0.0.1", "::1", "localhost":
		return true
	}
	return false
}

// MayListen says whether the agent listens: on its socket, or a port is set and either VIGIL_PORT was given or there is
// no Core to dial.
func (c *Config) MayListen() bool {
	return c.Socket != "" || (c.Port > 0 && (c.PortSet || c.CoreAddress == ""))
}

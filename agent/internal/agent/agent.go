// Package agent is the agent as a whole: its identity (and a key it proposed), the Core keys it trusts, its engine,
// its stats, and the table of every call it answers (docs/AGENT_PROTOCOL.md § 12). With Docker off every Docker call is
// refused with docker_off; the host's own secrets are filled in on the way in and hidden on the way out.
package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"syscall"
	"time"

	"github.com/mako-code/vigil/agent/internal/config"
	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/msb"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/stats"
	"github.com/mako-code/vigil/agent/internal/terminals"
	"github.com/mako-code/vigil/agent/internal/trust"
	"github.com/mako-code/vigil/agent/internal/volumes"
)

const (
	identityFile = "agent.pem"
	pendingFile  = "agent.pending.pem"
)

// Agent is one agent.
type Agent struct {
	Config *config.Config
	Trust  *trust.Store
	log    *slog.Logger
	engine *dockerx.Client
	stats  stats.Sampler
	// Guard is where calls may read and write on the host
	Guard     *paths.Guard
	Terminals *terminals.Terminals
	Msb       *msb.Host
	volumes   *volumes.Volumes

	gitAccounts      []Provider
	registryAccounts []Provider
	handlersOnce     sync.Once
	handlers         rpc.Handlers
	running          running

	mu       sync.RWMutex
	identity *keys.Identity
	pending  *keys.Identity
}

// New loads (or makes) the agent's key and reads the Core keys it trusts.
func New(c *config.Config, log *slog.Logger) (*Agent, error) {
	id, err := keys.LoadOrCreate(c.KeysDir, identityFile)
	if err != nil {
		return nil, err
	}
	a := &Agent{Config: c, log: log, identity: id, Trust: trust.Load(c.KeysDir, c.CorePublicKeys)}
	// a key proposed before a restart is kept; an unreadable one is no proposal
	if b, err := os.ReadFile(filepath.Join(c.KeysDir, pendingFile)); err == nil {
		if p, err := keys.ParsePEM(b); err == nil {
			a.pending = p
		}
	}
	if c.Docker {
		if a.engine, err = dockerx.Connect(); err != nil {
			return nil, err
		}
	}
	// no call reads, writes, clones into or removes the keys folder
	paths.Protect(c.KeysDir)
	a.Guard = &paths.Guard{Root: c.RootDir, Keys: c.KeysDir, Allowed: c.AllowedPaths}
	a.volumes = volumes.New(a.engine, c.HelperImage, a.backupDir(), c.RootDir)
	mark := sha256.Sum256([]byte(id.Pub))
	a.volumes.Owner = hex.EncodeToString(mark[:8])
	a.Msb = &msb.Host{Bin: c.MsbBin, Hypervisor: c.MsbHypervisor}
	a.Terminals = terminals.New(terminals.Settings{DefaultCommand: c.DefaultTerminalCommand, DisableTerminals: c.DisableTerminals, DisableContainerTerminals: c.DisableContainerTerminals, Docker: c.Docker, Msb: func() string { return msb.Find(c.MsbBin) }})
	a.gitAccounts = ParseProviders(c.GitProviders, "github.com", "VIGIL_GIT_PROVIDERS", log)
	a.registryAccounts = ParseProviders(c.ImageRegistries, "docker.io", "VIGIL_IMAGE_REGISTRIES", log)
	// scratch checks a stopped agent left behind (their files were interpolated)
	_ = os.RemoveAll(filepath.Join(c.RootDir, ".cache", "validate"))
	SweepTemp(c.RootDir, c.VolumeBackupDir, 24*time.Hour, time.Now())
	volumes.SweepParts(a.backupDir(), time.Now())
	return a, nil
}

// TempNames are what a run keeps on disk only while it runs, holding secrets.
var TempNames = regexp.MustCompile(`^vigil-(docker|env|secrets|msb)-[A-Za-z0-9]{6,}$`)

// SweepTemp removes what an agent killed mid-run left (this user's, older than a day): registry logins, environments,
// build secrets, a sandbox's environment, an S3 backup being restored. Links are never followed.
func SweepTemp(root, backupDir string, olderThan time.Duration, now time.Time) []string {
	var gone []string
	sweep := func(dir string, match func(string) bool) {
		names, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range names {
			if !match(e.Name()) {
				continue
			}
			p := filepath.Join(dir, e.Name())
			st, err := os.Lstat(p)
			if err != nil || st.Mode()&os.ModeSymlink != 0 || now.Sub(st.ModTime()) < olderThan {
				continue
			}
			if sys, ok := st.Sys().(*syscall.Stat_t); ok && int(sys.Uid) != os.Getuid() {
				continue
			}
			if os.RemoveAll(p) == nil {
				gone = append(gone, p)
			}
		}
	}
	sweep(os.TempDir(), TempNames.MatchString)
	if backupDir == "" {
		backupDir = filepath.Join(root, "volume-backups")
	}
	sweep(filepath.Join(backupDir, ".restore"), func(string) bool { return true })
	return gone
}

// Identity is the key the agent proves itself with now.
func (a *Agent) Identity() *keys.Identity {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.identity
}

// StartLeft starts again what a backup or a restore of an agent that was killed left stopped. Call it before Handlers
// is served.
func (a *Agent) StartLeft(ctx context.Context) {
	if a.engine != nil {
		a.volumes.StartLeft(ctx, a.log)
	}
}

// Wait waits (at most within) for the calls still running: one whose connection ended has things to put right first,
// such as the containers a backup stopped. It says whether all of them ended.
func (a *Agent) Wait(within time.Duration) bool { return a.running.wait(within) }

// Close ends the terminals and lets the engine's connections go.
func (a *Agent) Close() {
	if a.Terminals != nil {
		a.Terminals.DeleteAll()
	}
	if a.engine != nil {
		_ = a.engine.Close()
	}
}

func params[T any](c *rpc.Call) (T, error) {
	var p T
	if err := json.Unmarshal(c.Params, &p); err != nil {
		return p, &rpc.Error{Message: "The call's parameters are not what " + c.Method + " takes: " + err.Error()}
	}
	return p, nil
}

type versionResult struct {
	Version  string `json:"version"`
	Protocol int    `json:"protocol"`
}

// ProposeKey makes a new key, kept beside the one in use (saved as agent.pending.pem), and answers it with its
// signature over Core's challenge.
func (a *Agent) ProposeKey(challenge string) (map[string]string, error) {
	if n := js.Len(challenge); n < 16 || n > 512 {
		return nil, errors.New("A key rotation needs Core's challenge")
	}
	p, err := keys.Generate(nil)
	if err != nil {
		return nil, err
	}
	if err := keys.Save(a.Config.KeysDir, pendingFile, p); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.pending = p
	a.mu.Unlock()
	return map[string]string{"public_key": p.Pub, "proof": keys.SignRotation(p, challenge)}, nil
}

// CommitKey switches to the proposed key once Core pinned it.
func (a *Agent) CommitKey(pub string) (map[string]string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.pending == nil || a.pending.Pub != js.Trim(pub) {
		return nil, errors.New("No key like that was proposed: the agent keeps its key")
	}
	if err := keys.Save(a.Config.KeysDir, identityFile, a.pending); err != nil {
		return nil, err
	}
	a.identity, a.pending = a.pending, nil
	_ = os.Remove(filepath.Join(a.Config.KeysDir, pendingFile))
	return map[string]string{"public_key": a.identity.Pub}, nil
}

// Handlers is the table of calls this agent answers (one table for every connection: a volume's lock, a running
// scan and the sessions are the agent's, whichever Core connection asks).
func (a *Agent) Handlers() rpc.Handlers {
	a.handlersOnce.Do(func() { a.handlers = a.build() })
	return a.handlers
}

func (a *Agent) build() rpc.Handlers {
	c := a.Config
	h := rpc.Handlers{
		"agent.version": func(*rpc.Call) (any, error) { return versionResult{c.Version, protocol.Version}, nil },
		"system.info": func(call *rpc.Call) (any, error) {
			info := stats.HostInfo(c.ProcDir)
			info.TerminalsDisabled, info.ContainerTerminalsDisabled, info.Docker = c.DisableTerminals, c.DisableContainerTerminals, c.Docker
			// Docker off: no engine to ask, no docker CLI to run
			if a.engine != nil {
				v := a.engine.Versions(call.Ctx)
				info.DockerVersion, info.ComposeVersion = v.Version, v.Compose
			}
			return info, nil
		},
		"system.stats": func(*rpc.Call) (any, error) {
			return a.stats.Sample(stats.Settings{ProcDir: c.ProcDir, IgnoreMounts: c.IgnoreMounts}), nil
		},
		"docker.containers": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				All *bool `json:"all"`
			}](call)
			if err != nil {
				return nil, err
			}
			all := p.All == nil || *p.All
			return a.engine.Containers(call.Ctx, all)
		},
		"keys.propose": func(call *rpc.Call) (any, error) {
			var p struct {
				Challenge any `json:"challenge"`
			}
			_ = json.Unmarshal(call.Params, &p)
			s, ok := p.Challenge.(string)
			if !ok {
				return nil, errors.New("A key rotation needs Core's challenge")
			}
			return a.ProposeKey(s)
		},
		"keys.commit": func(call *rpc.Call) (any, error) {
			var p struct {
				PublicKey any `json:"public_key"`
			}
			_ = json.Unmarshal(call.Params, &p)
			s, _ := p.PublicKey.(string)
			return a.CommitKey(s)
		},
		"keys.trust_core": func(call *rpc.Call) (any, error) {
			var p struct {
				PublicKey any `json:"public_key"`
			}
			_ = json.Unmarshal(call.Params, &p)
			s, _ := p.PublicKey.(string)
			if err := a.Trust.Trust(s); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		// after a rotation Core asks every agent to forget its old key
		"keys.retire_core": func(call *rpc.Call) (any, error) {
			var p struct {
				PublicKey any `json:"public_key"`
			}
			_ = json.Unmarshal(call.Params, &p)
			s, _ := p.PublicKey.(string)
			inSetting, n, err := a.Trust.Retire(s)
			if err != nil {
				return nil, err
			}
			k := keys.CoreKey(s)
			note := ""
			if inSetting {
				note = " (VIGIL_CORE_PUBLIC_KEYS still names it: take it out there)"
			}
			a.log.Info("Core retired its key " + keys.Fingerprint(k) + ": no longer trusted" + note)
			return struct {
				OK        bool `json:"ok"`
				InSetting bool `json:"in_setting"`
				Trusted   int  `json:"trusted"`
			}{true, inSetting, n}, nil
		},
	}
	// the agent's own git and registry accounts fill the tokens Core did not send; a run's logs are kept under what
	// one answer may carry
	fitted := a.withProviders(merge(a.baseHandlers(), a.moreHandlers()))
	engineOwn := map[string]bool{"docker.compose.projects": true, "system.diagnostics": true, "image.scan": true}
	for m, fn := range fitted {
		if engineOwn[m] {
			h[m] = fn
			continue
		}
		h[m] = func(call *rpc.Call) (any, error) {
			r, err := fn(call)
			if err != nil {
				return nil, err
			}
			return fitLogs(r), nil
		}
	}
	if !c.Docker {
		// Docker off: every call that needs Docker is refused before anything reaches for the engine
		off := func(*rpc.Call) (any, error) {
			return nil, &rpc.Error{Message: protocol.DockerOffMessage, Code: protocol.DockerOff}
		}
		for m := range h {
			if !protocol.WorksWithoutDocker(m) {
				h[m] = off
			}
		}
	}
	h = a.withSecrets(h)
	for m, fn := range h {
		h[m] = a.running.counted(fn)
	}
	return h
}

func merge(hs ...rpc.Handlers) rpc.Handlers {
	out := rpc.Handlers{}
	for _, h := range hs {
		for k, v := range h {
			out[k] = v
		}
	}
	return out
}

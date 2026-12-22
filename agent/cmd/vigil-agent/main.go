// vigil-agent listens for Core (inbound, port 8461) and/or dials Core (outbound, VIGIL_CORE_ADDRESS), proving itself
// with its Ed25519 key over protocol 4 (docs/AGENT_PROTOCOL.md). Outbound reconnects with backoff, so a host behind
// NAT stays managed. Settings are VIGIL_*; logs go to stdout, one line each, never a secret.
//
//	vigil-agent                 the agent
//	vigil-agent upgrade-helper  the helper an upgrade starts from the old image (VIGIL_UPGRADE_PLAN)
//	vigil-agent version         its version
//	vigil-agent health          exits 0 when the agent on VIGIL_PORT answers /health (the image's health check)
package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/mako-code/vigil/agent/internal/agent"
	"github.com/mako-code/vigil/agent/internal/config"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/msb"
	"github.com/mako-code/vigil/agent/internal/server"
	"github.com/mako-code/vigil/agent/internal/upgrade"
	"github.com/mako-code/vigil/agent/internal/version"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "upgrade-helper":
			os.Exit(upgrade.Helper())
		case "health":
			os.Exit(health())
		case "version", "--version":
			fmt.Println(version.Running(os.Getenv("VIGIL_VERSION")))
			os.Exit(0)
		default:
			fmt.Fprintf(os.Stderr, "vigil-agent takes no arguments but upgrade-helper, health and version (got %q)\n", os.Args[1])
			os.Exit(2)
		}
	}
	os.Exit(run())
}

func logger() *slog.Logger {
	o := &slog.HandlerOptions{Level: slog.LevelInfo}
	if strings.EqualFold(os.Getenv("VIGIL_LOG_FORMAT"), "json") {
		return slog.New(slog.NewJSONHandler(os.Stdout, o))
	}
	return slog.New(slog.NewTextHandler(os.Stdout, o))
}

// stopWithin is how long the calls still running have to end when the agent is told to stop.
const stopWithin = 15 * time.Second

func run() int {
	log := logger()
	// msb's own store (each sandbox's environment, the terminals' transcripts) is this user's alone
	msb.SecureHome()
	cfg, err := config.Read(nil)
	if err != nil {
		// a *_FILE that cannot be read, a setting given both ways, a value that is not one
		fmt.Fprintf(os.Stderr, "The agent did not start: %s\n", err)
		return 1
	}
	a, err := agent.New(cfg, log)
	if err != nil {
		fmt.Fprintf(os.Stderr, "The agent did not start: %s\n", err)
		return 1
	}
	defer a.Close()
	if len(cfg.Secrets) > 0 {
		names := make([]string, 0, len(cfg.Secrets))
		for n := range cfg.Secrets {
			names = append(names, n)
		}
		sort.Strings(names)
		log.Info("Agent secrets: " + strings.Join(names, ", "))
	}
	id := a.Identity()
	log.Info("Vigil agent " + cfg.Version + ". Public key " + id.Pub)
	log.Info("Fingerprint " + keys.Fingerprint(id.Pub) + ". Root " + cfg.RootDir)
	if !cfg.Docker {
		log.Info("Docker is off (VIGIL_DOCKER=off): no engine is reached; Docker calls are refused")
	}
	// every Core key this agent trusts, said at start
	for _, line := range a.Trust.Report() {
		log.Info(line)
	}

	trusted := len(a.Trust.Trusted()) > 0
	// the same rule for dialling as for listening
	if cfg.CoreAddress != "" && server.DialsPlain(cfg.CoreAddress) && !trusted && !cfg.TrustFirstCore {
		log.Error("Refusing to dial " + cfg.CoreAddress + ": no Core key is pinned and the address is not wss://, so anyone between here and")
		log.Error("there could answer as Core. Set VIGIL_CORE_PUBLIC_KEYS to Core's key (Settings → Core in Vigil), use a wss:// address,")
		log.Error("or VIGIL_TRUST_FIRST_CORE=1 to trust the first Core that answers.")
		return 1
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	// when Core dies the log it reads goes with it: a line written then fails, in place of ending the agent before the
	// running calls put things right (Notify, not Ignore: a child would inherit that)
	signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
	if cfg.ExitWithStdin {
		// Core's own agent ends with Core: its stdin is a pipe Core holds, closed when Core goes (however it goes)
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}
	a.StartLeft(ctx)
	srv := server.New(a, log)
	// the connections go first: that cancels every running call, and each then has until the end of stopWithin to put
	// right what it changed
	settle := func() {
		end := time.Now().Add(stopWithin)
		srv.Wait(3 * time.Second)
		if !a.Wait(time.Until(end)) {
			log.Warn(fmt.Sprintf("Calls were still running %d s after the agent was told to stop: stopping without them", int(stopWithin.Seconds())))
		}
	}
	var wg sync.WaitGroup
	failed := make(chan error, 1)
	listening := false
	if cfg.MayListen() && !trusted && !cfg.Loopback() && !cfg.TrustFirstCore {
		log.Error("Refusing to listen: no Core key is pinned. Set VIGIL_CORE_PUBLIC_KEYS to Core's key (Settings → Core in Vigil),")
		log.Error("or VIGIL_TRUST_FIRST_CORE=1 to trust the first Core that connects.")
		if cfg.CoreAddress == "" {
			return 1
		}
	} else if cfg.MayListen() {
		listening = true
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := srv.Listen(ctx); err != nil {
				failed <- err
			}
		}()
	}
	if cfg.CoreAddress != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			srv.Dial(ctx)
		}()
	}
	if !listening && cfg.CoreAddress == "" {
		log.Error("Nothing to do: set VIGIL_PORT to listen for Core, or VIGIL_CORE_ADDRESS to dial it.")
		return 1
	}
	select {
	case <-ctx.Done():
		log.Info("Stopping")
	case err := <-failed:
		log.Error("The agent cannot listen: " + err.Error())
		stop()
		settle()
		return 1
	}
	settle()
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(4 * time.Second):
	}
	return 0
}

// health is the image's health check: the listener answers /health. An agent that only dials Core (VIGIL_PORT=0) has
// no listener to ask, and is healthy while it runs.
func health() int {
	cfg, err := config.Read(nil)
	if err != nil {
		return 1
	}
	if cfg.Port == 0 {
		return 0
	}
	c := &http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://127.0.0.1:" + strconv.Itoa(cfg.Port) + "/health")
	if err != nil {
		return 1
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

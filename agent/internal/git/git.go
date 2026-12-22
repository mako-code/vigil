// Package git is the checkouts of apps, builds, repos and syncs. A token goes in
// through GIT_CONFIG_* (an Authorization header for the one remote): never in argv, .git/config, a URL or a log.
package git

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// Transports are what git may use here (GIT_ALLOW_PROTOCOL): over the network, to a host.
const Transports = "https:http:ssh:git"

// Source is a GitSource as Core sends it.
type Source struct {
	Provider string `json:"provider,omitempty"`
	Repo     string `json:"repo"`
	Branch   string `json:"branch,omitempty"`
	Tag      string `json:"tag,omitempty"`
	Commit   string `json:"commit,omitempty"`
	HTTPS    *bool  `json:"https,omitempty"`
	Username string `json:"username,omitempty"`
	Token    string `json:"token,omitempty"`
	Reclone  bool   `json:"reclone,omitempty"`
}

// Command is a CommandSpec. Env is set for that one process: a secret the command names is there, under the variable
// Core wrote in the reference's place, never text in Command. OwnEnv names the variables this agent fills from its own
// secrets (the middleware does, into Env).
type Command struct {
	Command   string            `json:"command"`
	Cwd       string            `json:"cwd,omitempty"`
	Env       map[string]string `json:"env,omitempty"`
	OwnEnv    map[string]string `json:"own_env,omitempty"`
	ShellMode bool              `json:"shell_mode,omitempty"`
	Stage     string            `json:"stage,omitempty"`
}

// File is a FileContents.
type File struct {
	Path     string `json:"path"`
	Contents string `json:"contents"`
}

// Result is a GitResult.
type Result struct {
	Logs    []proc.Log `json:"logs"`
	Path    string     `json:"path"`
	Hash    string     `json:"hash,omitempty"`
	Message string     `json:"message,omitempty"`
}

var fullAddress = regexp.MustCompile(`^(https?|ssh|git)://`)
var scpLike = regexp.MustCompile(`^git@([^:/]+):`)
var repoPath = regexp.MustCompile(`^[\w.-]+(/[\w.-]+)+$`)
var oddChars = regexp.MustCompile(`[\\\s]`)

// RemoteURL is the address git is given: a full one only on the source's own host.
func RemoteURL(g Source) (string, error) {
	host := g.Provider
	if host == "" {
		host = "github.com"
	}
	repo := strings.Trim(g.Repo, "/")
	repo = strings.TrimSuffix(repo, ".git")
	if fullAddress.MatchString(g.Repo) || strings.HasPrefix(g.Repo, "git@") {
		urlHost := ""
		if !oddChars.MatchString(g.Repo) {
			if u, err := url.Parse(scpLike.ReplaceAllString(g.Repo, "ssh://$1/")); err == nil && u.Host != "" {
				urlHost = u.Host
			}
		}
		if urlHost == "" || !strings.EqualFold(urlHost, host) {
			who := "The source"
			if g.Token != "" {
				who = "The account's token"
			}
			at := urlHost
			if at == "" {
				at = "another host"
			}
			return "", fmt.Errorf("%s is for %s; the repository address is at %s", who, host, at)
		}
		return g.Repo, nil
	}
	if !repoPath.MatchString(repo) || hasDotPart(repo) {
		return "", fmt.Errorf("%s is not a repository path", g.Repo)
	}
	scheme := "https"
	if g.HTTPS != nil && !*g.HTTPS {
		scheme = "http"
	}
	return scheme + "://" + host + "/" + repo + ".git", nil
}

// hasDotPart: a repository path has no "." or ".." part (the Go agent is stricter here than the TypeScript one was:
// such a path named no repository, and git would read it as a path on the host)
func hasDotPart(p string) bool {
	for _, x := range strings.Split(p, "/") {
		if x == "." || x == ".." {
			return true
		}
	}
	return false
}

// Env hands git the token for this one remote only, and turns off the host's credential helpers.
func Env(g Source) (map[string]string, error) {
	env := map[string]string{
		"GIT_TERMINAL_PROMPT": "0",
		"GIT_ASKPASS":         "echo",
		"LC_ALL":              "C", // refGone reads git's words
		"GIT_CONFIG_COUNT":    "1",
		"GIT_CONFIG_KEY_0":    "credential.helper",
		"GIT_CONFIG_VALUE_0":  "",
		"GIT_ALLOW_PROTOCOL":  Transports,
	}
	if g.Token != "" {
		user := g.Username
		if user == "" {
			user = "oauth2"
		}
		basic := base64.StdEncoding.EncodeToString([]byte(user + ":" + g.Token))
		u, err := RemoteURL(g)
		if err != nil {
			return nil, err
		}
		origin, err := url.Parse(u)
		if err != nil {
			return nil, err
		}
		env["GIT_CONFIG_COUNT"] = "2"
		env["GIT_CONFIG_KEY_1"] = "http." + origin.Scheme + "://" + origin.Host + "/.extraHeader"
		env["GIT_CONFIG_VALUE_1"] = "Authorization: Basic " + basic
	}
	return env, nil
}

var locksMu sync.Mutex
var locks = map[string]*sync.Mutex{}

// WithDirLock runs fn with one git operation per checkout at a time.
func WithDirLock[T any](dir string, fn func() T) T {
	locksMu.Lock()
	l := locks[dir]
	if l == nil {
		l = &sync.Mutex{}
		locks[dir] = l
	}
	locksMu.Unlock()
	l.Lock()
	defer l.Unlock()
	return fn()
}

// Ensure is what git.ensure is asked.
type Ensure struct {
	Dir     string
	Git     Source
	Reclone bool
	// NoSubmodules leaves submodules out: their addresses are the repository's own, checked by nobody
	NoSubmodules bool
	OnClone      *Command
	OnPull       *Command
	EnvFile      *File
	Redact       []string
	Emit         proc.Emit
	Ctx          context.Context
}

var ref = regexp.MustCompile(`^[\w./+@-]{1,200}$`)
var hexCommit = regexp.MustCompile(`^[0-9a-fA-F]{4,64}$`)
var wholeCommit = regexp.MustCompile(`(?i)^([0-9a-f]{40}|[0-9a-f]{64})$`)

// refGone is git's words for a branch or tag the host does not have (a host that does not answer says something else)
var refGone = regexp.MustCompile(`(?i)couldn't find remote ref|remote branch .+ not found`)

func isRef(s string) bool { return ref.MatchString(s) && !strings.HasPrefix(s, "-") }

// CheckRefs refuses a branch, tag or commit that is not a plain name.
func CheckRefs(g Source) error {
	if g.Branch != "" && !isRef(g.Branch) {
		return fmt.Errorf("%s is not a branch name", g.Branch)
	}
	if g.Tag != "" && (!isRef(g.Tag) || strings.Contains(g.Tag, "..")) {
		return fmt.Errorf("%s is not a tag name", g.Tag)
	}
	if g.Commit != "" && !hexCommit.MatchString(g.Commit) && !isRef(g.Commit) {
		return fmt.Errorf("%s is not a commit", g.Commit)
	}
	return nil
}

// EnsureRepo clones the repo into dir (or pulls it when already there), checks out the branch, tag or commit, and
// reports the head. A refusal is an error; a git step that failed is in the logs.
func EnsureRepo(o Ensure) (Result, error) {
	return WithDirLock(o.Dir, func() resultErr { r, err := ensureNow(o); return resultErr{r, err} }).unpack()
}

type resultErr struct {
	r   Result
	err error
}

func (x resultErr) unpack() (Result, error) { return x.r, x.err }

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func ensureNow(o Ensure) (Result, error) {
	if err := CheckRefs(o.Git); err != nil {
		return Result{}, err
	}
	g := o.Git
	logs := []proc.Log{}
	redact := append([]string{}, o.Redact...)
	if g.Token != "" {
		redact = append(redact, g.Token)
	}
	env, err := Env(g)
	if err != nil {
		return Result{}, err
	}
	u, err := RemoteURL(g)
	if err != nil {
		return Result{}, err
	}
	ctx := o.Ctx
	if ctx == nil {
		ctx = context.Background()
	}
	run := func(stage, cwd string, args ...string) proc.Log {
		if o.NoSubmodules {
			// a checkout an earlier agent made holds them already, and a fetch would follow those by itself
			args = append([]string{"-c", "fetch.recurseSubmodules=false", "-c", "submodule.recurse=false"}, args...)
		}
		return proc.Run("git", args, proc.Options{Stage: stage, Cwd: cwd, Env: env, Emit: o.Emit, Ctx: ctx, Redact: redact})
	}
	for _, lock := range []string{"index.lock", "shallow.lock", "HEAD.lock"} {
		p := filepath.Join(o.Dir, ".git", lock)
		if st, err := os.Stat(p); err == nil && time.Since(st.ModTime()) > 10*time.Minute {
			_ = os.Remove(p)
		}
	}
	// a fetch leaves submodules alone: they are brought up to date by themselves below, from where the checkout says
	// they are now, and one that moved would fail the fetch of the repository itself
	fresh := o.Reclone || !exists(filepath.Join(o.Dir, ".git"))
	if !fresh {
		cur := proc.Run("git", []string{"remote", "get-url", "origin"}, proc.Options{Stage: "Origin", Cwd: o.Dir, Ctx: ctx})
		if !cur.Success || strings.TrimSpace(cur.Stdout) != u {
			fresh = true
			logs = append(logs, proc.Note("Clone repo", "The repository changed since the last clone: cloning it again", true))
		}
	}
	done := func() (Result, error) { return Result{Logs: logs, Path: o.Dir}, nil }
	// submodules brings them to what the checkout names; false when a step failed. A repository with none has no step.
	submodules := func(more ...string) bool {
		if o.NoSubmodules || !exists(filepath.Join(o.Dir, ".gitmodules")) {
			return true
		}
		// a submodule keeps the address it was first cloned from: the checkout may name another one now
		if s := run("Submodules", o.Dir, "submodule", "sync", "--recursive"); !s.Success {
			logs = append(logs, s)
			return false
		}
		l := run("Submodules", o.Dir, append([]string{"submodule", "update", "--init", "--recursive"}, more...)...)
		logs = append(logs, l)
		return l.Success
	}
	// byCommit goes on without the branch or tag once the host no longer has it (merged and deleted since) and the whole
	// commit is known: it is in the checkout already, or asked for by its own name. False when it is not to be had either.
	byCommit := func(failed proc.Log, name string) bool {
		if !wholeCommit.MatchString(g.Commit) || !refGone.MatchString(failed.Stderr+failed.Stdout) {
			return false
		}
		if !exists(filepath.Join(o.Dir, ".git")) {
			if err := os.MkdirAll(o.Dir, 0o755); err != nil {
				return false
			}
			for _, a := range [][]string{{"init", "-q"}, {"remote", "add", "origin", u}} {
				if !run("Clone repo", o.Dir, a...).Success {
					return false
				}
			}
		}
		have := proc.Run("git", []string{"cat-file", "-e", g.Commit + "^{commit}"}, proc.Options{Stage: "Commit", Cwd: o.Dir, Ctx: ctx})
		if !have.Success && !run("Fetch "+g.Commit[:8], o.Dir, "fetch", "--no-recurse-submodules", "--depth", "1", "origin", g.Commit).Success {
			return false
		}
		logs = append(logs, proc.Tell(o.Emit, proc.Note("Fetch "+name, name+" is no longer in the repository: its commit "+g.Commit[:8]+" is checked out by itself", true)))
		return true
	}
	switch {
	case fresh && g.Tag != "":
		_ = os.RemoveAll(o.Dir)
		if err := os.MkdirAll(o.Dir, 0o755); err != nil {
			return Result{}, err
		}
		steps := []struct {
			stage string
			args  []string
		}{
			{"Clone repo at " + g.Tag, []string{"init", "-q"}},
			{"Clone repo at " + g.Tag, []string{"remote", "add", "origin", u}},
			{"Fetch " + g.Tag, []string{"fetch", "--no-recurse-submodules", "--depth", "1", "--force", "origin", "+refs/tags/" + g.Tag + ":refs/tags/" + g.Tag}},
			{"Check out " + g.Tag, []string{"checkout", "--force", "--detach", "refs/tags/" + g.Tag}},
		}
		for _, s := range steps {
			l := run(s.stage, o.Dir, s.args...)
			quiet := s.args[0] == "init" || s.args[0] == "remote"
			if !l.Success && s.args[0] == "fetch" && byCommit(l, g.Tag) {
				break
			}
			if !quiet || !l.Success {
				logs = append(logs, l)
			}
			if !l.Success {
				return done()
			}
		}
		if g.Commit == "" && !submodules("--depth", "1") {
			return done()
		}
	case fresh:
		_ = os.RemoveAll(o.Dir)
		if err := os.MkdirAll(filepath.Dir(o.Dir), 0o755); err != nil {
			return Result{}, err
		}
		depth := "1"
		if g.Commit != "" {
			depth = "50"
		}
		branch := g.Branch
		if branch == "" {
			branch = "main"
		}
		args := []string{"clone", "--depth", depth, "--branch", branch, "--single-branch"}
		if !o.NoSubmodules {
			args = append(args, "--recurse-submodules")
		}
		l := run("Clone repo", "", append(args, u, o.Dir)...)
		if !l.Success && byCommit(l, branch) {
			break
		}
		logs = append(logs, l)
		if !l.Success {
			return done()
		}
	case g.Tag != "":
		f := run("Fetch "+g.Tag, o.Dir, "fetch", "--no-recurse-submodules", "--depth", "50", "--force", "origin", "+refs/tags/"+g.Tag+":refs/tags/"+g.Tag)
		if !f.Success && byCommit(f, g.Tag) {
			break
		}
		logs = append(logs, f)
		if !f.Success {
			return done()
		}
		co := run("Check out "+g.Tag, o.Dir, "checkout", "--force", "--detach", "refs/tags/"+g.Tag)
		logs = append(logs, co)
		if !co.Success {
			return done()
		}
		if g.Commit == "" && !submodules() {
			return done()
		}
	default:
		branch := g.Branch
		if branch == "" {
			branch = "main"
		}
		f := run("Fetch", o.Dir, "fetch", "--no-recurse-submodules", "--depth", "50", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
		if !f.Success && byCommit(f, branch) {
			break
		}
		logs = append(logs, f)
		if !f.Success {
			return done()
		}
		r := run("Pull", o.Dir, "checkout", "--force", "-B", branch, "origin/"+branch)
		logs = append(logs, r)
		if !r.Success {
			return done()
		}
		if g.Commit == "" && !submodules() {
			return done()
		}
	}
	if g.Commit != "" {
		short := g.Commit
		if len(short) > 8 {
			short = short[:8]
		}
		co := run("Check out "+short, o.Dir, "checkout", "--force", "--detach", g.Commit)
		if !co.Success && wholeCommit.MatchString(g.Commit) {
			f := run("Fetch "+short, o.Dir, "fetch", "--no-recurse-submodules", "--depth", "1", "origin", g.Commit)
			if f.Success {
				co = run("Check out "+short, o.Dir, "checkout", "--force", "--detach", g.Commit)
			} else {
				logs = append(logs, f)
			}
		}
		logs = append(logs, co)
		if !co.Success {
			return done()
		}
		// that commit's submodules, not the branch head's
		if !submodules() {
			return done()
		}
	}
	hash, message := HeadInfo(ctx, o.Dir)
	res := Result{Logs: logs, Path: o.Dir, Hash: hash, Message: message}
	if o.EnvFile != nil {
		p, err := paths.Inside(o.Dir, o.EnvFile.Path)
		if err == nil {
			err = writePrivate(p, o.EnvFile.Contents)
		}
		if err != nil {
			res.Logs = append(res.Logs, proc.Note("Write environment", err.Error(), false))
			return res, nil
		}
		res.Logs = append(res.Logs, proc.Note("Write environment", "Wrote "+o.EnvFile.Path, true))
	}
	after := o.OnPull
	stage := "On pull"
	if fresh {
		after, stage = o.OnClone, "On clone"
	}
	if after != nil && strings.TrimSpace(after.Command) != "" {
		cwd := o.Dir
		if after.Cwd != "" {
			p, err := paths.Inside(o.Dir, after.Cwd)
			if err != nil {
				return Result{}, err
			}
			cwd = p
		}
		res.Logs = append(res.Logs, proc.RunShell(after.Command, after.ShellMode, proc.Options{Stage: stage, Cwd: cwd, Env: after.Env, Emit: o.Emit, Ctx: ctx, Redact: redact}))
	}
	return res, nil
}

func writePrivate(p, contents string) error {
	if err := os.WriteFile(p, []byte(contents), 0o600); err != nil {
		return err
	}
	return os.Chmod(p, 0o600)
}

// HeadInfo is the checkout's head commit and its subject.
func HeadInfo(ctx context.Context, dir string) (string, string) {
	l := proc.Run("git", []string{"log", "-1", "--format=%H%n%s"}, proc.Options{Stage: "head", Cwd: dir, Ctx: ctx})
	if !l.Success {
		return "", ""
	}
	parts := strings.Split(strings.TrimSpace(l.Stdout), "\n")
	hash := parts[0]
	if len(hash) > 40 {
		hash = hash[:40]
	}
	return hash, strings.TrimSpace(strings.Join(parts[1:], " "))
}

// CommitFiles writes files into the checkout, commits them and pushes to the branch.
func CommitFiles(ctx context.Context, dir string, g Source, message string, files []File, remove []string, emit proc.Emit) (Result, error) {
	return WithDirLock(dir, func() resultErr {
		r, err := commitNow(ctx, dir, g, message, files, remove, emit)
		return resultErr{r, err}
	}).unpack()
}

func commitNow(ctx context.Context, dir string, g Source, message string, files []File, remove []string, emit proc.Emit) (Result, error) {
	ensured, err := ensureNow(Ensure{Dir: dir, Git: g, Emit: emit, Ctx: ctx})
	if err != nil {
		return Result{}, err
	}
	logs := ensured.Logs
	for _, l := range logs {
		if !l.Success {
			return ensured, nil
		}
	}
	for _, f := range files {
		p, err := paths.Inside(dir, f.Path)
		if err != nil {
			return Result{}, err
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return Result{}, err
		}
		if err := os.WriteFile(p, []byte(f.Contents), 0o644); err != nil {
			return Result{}, err
		}
	}
	env, err := Env(g)
	if err != nil {
		return Result{}, err
	}
	env["GIT_AUTHOR_NAME"], env["GIT_AUTHOR_EMAIL"], env["GIT_COMMITTER_NAME"], env["GIT_COMMITTER_EMAIL"] = "Vigil", "vigil@localhost", "Vigil", "vigil@localhost"
	var redact []string
	if g.Token != "" {
		redact = []string{g.Token}
	}
	run := func(stage string, args ...string) proc.Log {
		return proc.Run("git", args, proc.Options{Stage: stage, Cwd: dir, Env: env, Emit: emit, Ctx: ctx, Redact: redact})
	}
	if len(files) > 0 {
		args := []string{"add", "--"}
		for _, f := range files {
			args = append(args, f.Path)
		}
		logs = append(logs, run("Stage files", args...))
	}
	var gone []string
	for _, p := range remove {
		full, err := paths.Inside(dir, p)
		if err != nil {
			return Result{}, err
		}
		if exists(full) {
			gone = append(gone, p)
		}
	}
	if len(gone) > 0 {
		logs = append(logs, run("Remove files", append([]string{"rm", "-q", "--"}, gone...)...))
	}
	c := run("Commit", "commit", "-m", message)
	if !c.Success && strings.Contains(c.Stdout+c.Stderr, "nothing to commit") {
		c.Success, c.Stdout = true, "Nothing to commit: the files already say this."
		logs = append(logs, c)
		h, m := HeadInfo(ctx, dir)
		return Result{Logs: logs, Path: dir, Hash: h, Message: m}, nil
	}
	logs = append(logs, c)
	if !c.Success {
		return Result{Logs: logs, Path: dir}, nil
	}
	branch := g.Branch
	if branch == "" {
		branch = "main"
	}
	logs = append(logs, run("Push", "push", "origin", "HEAD:"+branch))
	h, m := HeadInfo(ctx, dir)
	return Result{Logs: logs, Path: dir, Hash: h, Message: m}, nil
}

var symref = regexp.MustCompile(`^ref: refs/heads/(\S+)\s+HEAD`)
var refLine = regexp.MustCompile(`^([0-9a-f]{40,64})\trefs/(heads|tags)/(.+)$`)

// Remote is what ls-remote says of a repository: its branches, the one HEAD points at, and each branch's and tag's
// commit (a tag's peeled: the commit an annotated tag names, not the tag object).
type Remote struct {
	Branches []string
	Head     string
	Heads    map[string]string
	Tags     map[string]string
}

// ParseLsRemote reads `git ls-remote --symref` output. Pure: tested.
func ParseLsRemote(out string) Remote {
	r := Remote{Branches: []string{}, Heads: map[string]string{}, Tags: map[string]string{}}
	peeled := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if m := symref.FindStringSubmatch(line); m != nil {
			r.Head = m[1]
			continue
		}
		m := refLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		hash, kind, name := m[1], m[2], m[3]
		if kind == "heads" {
			r.Branches = append(r.Branches, name)
			r.Heads[name] = hash
			continue
		}
		if strings.HasSuffix(name, "^{}") {
			name = strings.TrimSuffix(name, "^{}")
			r.Tags[name] = hash
			peeled[name] = true
		} else if !peeled[name] {
			r.Tags[name] = hash
		}
	}
	return r
}

// LsRemote is the remote's branches, the one HEAD points at, and each branch's and tag's commit.
func LsRemote(ctx context.Context, g Source) (Remote, error) {
	u, err := RemoteURL(g)
	if err != nil {
		return Remote{}, err
	}
	env, err := Env(g)
	if err != nil {
		return Remote{}, err
	}
	var redact []string
	if g.Token != "" {
		redact = []string{g.Token}
	}
	l := proc.Run("git", []string{"ls-remote", "--symref", u}, proc.Options{Stage: "ls-remote", Env: env, Redact: redact, Ctx: ctx})
	if !l.Success {
		msg := strings.TrimSpace(l.Stderr)
		if msg == "" {
			msg = "git ls-remote failed"
		}
		return Remote{}, errors.New(msg)
	}
	return ParseLsRemote(l.Stdout), nil
}

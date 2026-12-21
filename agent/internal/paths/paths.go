// Package paths is where a call may read and write on the host: a relative
// folder lives under the agent's root, an absolute one must be under VIGIL_ALLOWED_PATHS when that is set, a file stays
// inside its folder with its links followed, and no call ever reads, writes, clones into or removes the agent's keys
// folder, nor removes the root or a folder that holds it.
package paths

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Guard is one agent's root, keys folder and allowed paths.
type Guard struct {
	Root    string
	Keys    string
	Allowed []string
}

var ownMu sync.Mutex
var own = map[string]bool{}

func quote(s string) string { return `"` + s + `"` }

// realOf is a path with every link in it followed, for the part that exists (the rest added as written); a link to
// nothing is refused.
func realOf(p string) (string, error) {
	probe := filepath.Clean(p)
	if !filepath.IsAbs(probe) {
		abs, err := filepath.Abs(probe)
		if err != nil {
			return "", err
		}
		probe = abs
	}
	var rest []string
	for {
		if _, err := os.Lstat(probe); err == nil {
			r, err := filepath.EvalSymlinks(probe)
			if err != nil {
				return "", fmt.Errorf("%s is a link to nothing", quote(p))
			}
			return filepath.Join(append([]string{r}, rest...)...), nil
		}
		up := filepath.Dir(probe)
		if up == probe {
			return filepath.Clean(p), nil
		}
		rest = append([]string{filepath.Base(probe)}, rest...)
		probe = up
	}
}

func realOrSelf(p string) string {
	if r, err := realOf(p); err == nil {
		return r
	}
	abs, _ := filepath.Abs(p)
	return abs
}

// Protect marks a folder no call reads, writes, clones into or removes (an agent's keys folder).
func Protect(dir string) {
	ownMu.Lock()
	defer ownMu.Unlock()
	abs, _ := filepath.Abs(dir)
	own[abs] = true
	own[realOrSelf(dir)] = true
}

func ownDirs() []string {
	ownMu.Lock()
	defer ownMu.Unlock()
	out := make([]string, 0, len(own))
	for d := range own {
		out = append(out, d)
	}
	return out
}

// Within says whether p is base or inside it.
func Within(p, base string) bool {
	if p == base {
		return true
	}
	if !strings.HasSuffix(base, "/") {
		base += "/"
	}
	return strings.HasPrefix(p, base)
}

// RefuseOwn fails for a path that is an agent's keys folder or inside it (as written, or with its links followed).
func RefuseOwn(p string) error {
	real := realOrSelf(p)
	for _, d := range ownDirs() {
		if Within(p, d) || Within(real, d) {
			return fmt.Errorf("%s is the agent's keys folder: no call reads or writes there", quote(p))
		}
	}
	return nil
}

// Dir resolves a folder a call names: relative ones under the root, absolute ones only where allowed.
func (g *Guard) Dir(dir string) (string, error) {
	if dir == "" {
		return "", errors.New("No directory given")
	}
	var p string
	if !filepath.IsAbs(dir) {
		p = filepath.Join(g.Root, dir)
		if !Within(p, g.Root) {
			return "", fmt.Errorf("%s leaves the agent's root", quote(dir))
		}
	} else {
		p = filepath.Clean(dir)
		if len(g.Allowed) > 0 {
			ok := false
			for _, a := range g.Allowed {
				a, _ = filepath.Abs(a)
				if Within(p, a) {
					ok = true
					break
				}
			}
			if !ok {
				return "", fmt.Errorf("%s is not under an allowed path (VIGIL_ALLOWED_PATHS)", quote(p))
			}
		}
	}
	if err := RefuseOwn(p); err != nil {
		return "", err
	}
	return p, nil
}

// OwnedDir is a folder a call may empty or remove whole: never the root, a folder that holds it, or one that holds the
// keys.
func (g *Guard) OwnedDir(dir string) (string, error) {
	p, err := g.Dir(dir)
	if err != nil {
		return "", err
	}
	return g.Owned(p, dir)
}

// Owned is OwnedDir's check for a path already resolved.
func (g *Guard) Owned(p, said string) (string, error) {
	if said == "" {
		said = p
	}
	real := realOrSelf(p)
	holds := func(x string) bool { return Within(x, p) || Within(realOrSelf(x), real) }
	if holds(g.Root) {
		return "", fmt.Errorf("%s is the agent's root (or holds it): give the checkout a folder of its own", quote(said))
	}
	if holds(g.Keys) {
		return "", fmt.Errorf("%s holds the agent's keys folder: give the checkout a folder of its own", quote(said))
	}
	for _, d := range ownDirs() {
		if holds(d) {
			return "", fmt.Errorf("%s holds the agent's keys folder: give the checkout a folder of its own", quote(said))
		}
	}
	return p, nil
}

// Inside resolves a file inside a folder without leaving it, as written and with its links followed.
func Inside(base, rel string) (string, error) {
	var p string
	if filepath.IsAbs(rel) {
		p = filepath.Clean(rel)
	} else {
		p = filepath.Join(base, rel)
	}
	if !Within(p, base) {
		return "", fmt.Errorf("%s leaves its directory", quote(rel))
	}
	realBase, err := realOf(base)
	if err != nil {
		return "", err
	}
	real, err := realOf(p)
	if err != nil {
		return "", err
	}
	if !Within(real, realBase) {
		return "", fmt.Errorf("%s leaves its directory through a link", quote(rel))
	}
	if err := RefuseOwn(p); err != nil {
		return "", err
	}
	return p, nil
}

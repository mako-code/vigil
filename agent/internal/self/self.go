// Package self tells which container this agent runs in, when it runs in one on the Docker it drives, so the servers
// page can say which container is Vigil itself. First found wins: VIGIL_SELF_CONTAINER, the container id in
// /proc/self/mountinfo, in /proc/self/cgroup, then a 12-hex hostname.
package self

import (
	"os"
	"regexp"
	"strings"
	"sync"
)

// Marks are what the agent knows of its own container.
type Marks struct {
	// ID is a full container id (64 hex).
	ID string
	// Short is a 12-hex hostname that may be an id's start.
	Short string
	// Said is what VIGIL_SELF_CONTAINER says: a name or an id (or its start).
	Said string
}

var mountFiles = map[string]bool{"/etc/hostname": true, "/etc/hosts": true, "/etc/resolv.conf": true}
var mountID = regexp.MustCompile(`/(?:overlay-)?containers/([0-9a-f]{64})/`)
var cgroupID = regexp.MustCompile(`(?m)(?:/docker/|docker-|libpod-)([0-9a-f]{64})(?:\.scope)?(?:/|$)`)
var shortID = regexp.MustCompile(`^[0-9a-f]{12}$`)
var idStart = regexp.MustCompile(`^[0-9a-f]{12,64}$`)

// IDFromMountinfo is the root of the mount on /etc/hostname, /etc/hosts or /etc/resolv.conf.
func IDFromMountinfo(text string) string {
	for _, line := range strings.Split(text, "\n") {
		f := strings.Split(line, " ")
		if len(f) < 5 || !mountFiles[f[4]] {
			continue
		}
		if m := mountID.FindStringSubmatch(f[3]); m != nil {
			return m[1]
		}
	}
	return ""
}

// IDFromCgroup is the container id in a /proc/self/cgroup.
func IDFromCgroup(text string) string {
	if m := cgroupID.FindStringSubmatch(text); m != nil {
		return m[1]
	}
	return ""
}

// Read works the marks out (env, a file reader and the hostname given, for tests).
func Read(env func(string) string, read func(string) string, host string) Marks {
	if said := strings.TrimPrefix(strings.TrimSpace(env("VIGIL_SELF_CONTAINER")), "/"); said != "" {
		return Marks{Said: said}
	}
	if id := IDFromMountinfo(read("/proc/self/mountinfo")); id != "" {
		return Marks{ID: id}
	}
	if id := IDFromCgroup(read("/proc/self/cgroup")); id != "" {
		return Marks{ID: id}
	}
	if shortID.MatchString(host) {
		return Marks{Short: host}
	}
	return Marks{}
}

// Is says whether a container is the one the marks name.
func (m Marks) Is(id, name string) bool {
	switch {
	case m.Said != "":
		return name == m.Said || (idStart.MatchString(m.Said) && strings.HasPrefix(id, m.Said))
	case m.ID != "":
		return id == m.ID
	case m.Short != "":
		return strings.HasPrefix(id, m.Short)
	}
	return false
}

var once sync.Once
var mine Marks

// Set says which container this is, in place of what Mine reads (tests).
func Set(m Marks) {
	once.Do(func() {})
	mine = m
}

// Mine is this process's marks, read once.
func Mine() Marks {
	once.Do(func() {
		host, _ := os.Hostname()
		mine = Read(os.Getenv, func(f string) string {
			b, err := os.ReadFile(f)
			if err != nil {
				return ""
			}
			return string(b)
		}, host)
	})
	return mine
}

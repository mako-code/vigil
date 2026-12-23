package stats

import (
	"os"
	"strconv"
	"strings"
)

// mount is a line of a mountinfo: a file system (dev, the kernel's own number for it) at a place.
type mount struct{ dev, at, fs, source string }

var octalEscapes = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)

func mountinfo(path string) ([]mount, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var out []mount
	for _, l := range strings.Split(string(b), "\n") {
		// 36 35 98:0 /root /mount options [optional …] - fstype source options
		place, what, ok := strings.Cut(l, " - ")
		f, g := strings.Split(place, " "), strings.Split(what, " ")
		if !ok || len(f) < 5 || len(g) < 2 {
			continue
		}
		out = append(out, mount{dev: f[2], at: octalEscapes.Replace(f[4]), fs: g[0], source: octalEscapes.Replace(g[1])})
	}
	return out, nil
}

func inside(p, dir string) bool {
	return p == dir || dir == "/" || strings.HasPrefix(p, dir+"/")
}

// pathOn is a path of these mounts that is on the file system dev: the one at the place it is asked for, or any other. A
// mount another one was put over later is not reached.
func pathOn(mounts []mount, dev, at string) string {
	found := ""
	for i, m := range mounts {
		if m.dev != dev {
			continue
		}
		hidden := false
		for _, later := range mounts[i+1:] {
			if inside(m.at, later.at) {
				hidden = true
				break
			}
		}
		if hidden {
			continue
		}
		if m.at == at {
			return at
		}
		if found == "" {
			found = m.at
		}
	}
	return found
}

// shown is a mount point as text a list can hold.
func shown(at string) string {
	if strings.ContainsAny(at, "\n\t") {
		return strconv.Quote(at)
	}
	return at
}

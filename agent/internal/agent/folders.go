package agent

// files.compose_folders: the compose folders of a folder on this server, for the importer (Settings › Import › Compose
// folders): each subfolder that holds a compose file, its compose file and env files, and the env files shared by
// every folder (Dockge's global.env, Arcane's .env.global). Read only, within the path guards (the folder as `g.Dir`
// takes it, every file `paths.Inside` it, the keys folder never), regular files only, and bounded: at most
// FoldersMax folders looked at, a compose file up to ComposeMax, an env file up to EnvMax, everything up to
// FoldersTotal as it is sent (the rest is said as truncated, never cut mid-file). Every file is opened through the
// folder itself (os.Root): a link swapped in after a check leads nowhere outside it.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

// The bounds of one files.compose_folders answer.
const (
	FoldersMax   = 500
	ComposeMax   = 1 << 20
	EnvMax       = 256 << 10
	FoldersTotal = 12 << 20
	// DirEntriesMax is how many names of the folder itself are listed.
	DirEntriesMax = 20000
)

// ComposeNames are the compose files a folder may hold, in the order compose itself looks for them.
var ComposeNames = []string{"compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"}

// FolderEnvNames are the env files read beside a compose file: compose's own, Arcane's layers, Portainer's.
var FolderEnvNames = []string{".env", ".env.git", "project.env", "stack.env"}

// SharedEnvNames are the env files at the top of the folder that every project in it reads.
var SharedEnvNames = []string{"global.env", ".env.global"}

type composeFolder struct {
	Name        string         `json:"name"`
	ComposeFile string         `json:"compose_file"`
	Files       []fileContents `json:"files"`
	Errors      []fileContents `json:"errors"`
}

type composeFolders struct {
	Dir       string          `json:"dir"`
	Folders   []composeFolder `json:"folders"`
	Shared    []fileContents  `json:"shared"`
	Errors    []fileContents  `json:"errors"`
	Truncated bool            `json:"truncated"`
	Skipped   int             `json:"skipped"`
}

// sentLen is how long a text is in the answer as it is sent (a control character is six bytes there, so
// what fits on disk may not fit the call).
func sentLen(text string) int {
	b, err := json.Marshal(text)
	if err != nil {
		return len(text) * 6
	}
	return len(b)
}

// readBounded reads a regular file of the folder `sub` of dir up to max bytes; ok false when it is not there.
//
// the file is opened through `root` (dir, opened once: os.Root follows no link out of it, whatever is
// swapped in between a check and the open), without waiting on what is no file (a FIFO), and it is the opened file
// that is asked whether it is a regular file and how long it is, never its path a second time.
func readBounded(root *os.Root, dir, sub, name string, max int64) (string, bool, error) {
	base := filepath.Join(dir, sub)
	if _, err := paths.Inside(base, name); err != nil {
		return "", true, err
	}
	f, err := root.OpenFile(filepath.Join(sub, name), os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", false, nil
		}
		if strings.Contains(err.Error(), "escapes") {
			return "", true, fmt.Errorf("%q leaves its directory through a link", name)
		}
		return "", true, errors.New(fileError(err))
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", true, errors.New(fileError(err))
	}
	if !st.Mode().IsRegular() {
		return "", true, errors.New("not a regular file")
	}
	if st.Size() > max {
		return "", true, fmt.Errorf("larger than %d KiB", max>>10)
	}
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return "", true, err
	}
	if int64(len(b)) > max {
		return "", true, fmt.Errorf("larger than %d KiB", max>>10)
	}
	return js.ValidUTF8(b), true, nil
}

// ComposeFoldersOf reads the compose folders under dir (already resolved by the guard).
func ComposeFoldersOf(dir string) (*composeFolders, error) {
	st, err := os.Stat(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("%q does not exist on this server", dir)
		}
		return nil, errors.New(fileError(err))
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("%q is not a folder", dir)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, errors.New(fileError(err))
	}
	defer root.Close()
	out := &composeFolders{Dir: dir, Folders: []composeFolder{}, Shared: []fileContents{}, Errors: []fileContents{}}
	total := 0
	// counted as it is sent
	room := func(text string) bool {
		n := sentLen(text)
		if total+n > FoldersTotal {
			out.Truncated = true
			return false
		}
		total += n
		return true
	}
	for _, name := range SharedEnvNames {
		text, there, err := readBounded(root, dir, ".", name, EnvMax)
		if !there {
			continue
		}
		if err != nil {
			out.Errors = append(out.Errors, fileContents{name, err.Error()})
		} else if room(text) {
			out.Shared = append(out.Shared, fileContents{name, text})
		}
	}
	// one folder: the folder itself (a single project), then each subfolder
	read := func(rel string) bool {
		base, err := paths.Inside(dir, rel)
		if err != nil {
			return false
		}
		if st, err := os.Stat(base); err != nil || !st.IsDir() {
			return false
		}
		f := composeFolder{Name: rel, Files: []fileContents{}, Errors: []fileContents{}}
		for _, c := range ComposeNames {
			text, there, err := readBounded(root, dir, rel, c, ComposeMax)
			if !there {
				continue
			}
			f.ComposeFile = c
			if err != nil {
				f.Errors = append(f.Errors, fileContents{c, err.Error()})
			} else if room(text) {
				f.Files = append(f.Files, fileContents{c, text})
			} else {
				return true
			}
			break
		}
		if f.ComposeFile == "" {
			return false
		}
		for _, e := range FolderEnvNames {
			text, there, err := readBounded(root, dir, rel, e, EnvMax)
			if !there {
				continue
			}
			if err != nil {
				f.Errors = append(f.Errors, fileContents{e, err.Error()})
			} else if room(text) {
				f.Files = append(f.Files, fileContents{e, text})
			}
		}
		out.Folders = append(out.Folders, f)
		return true
	}
	read(".")
	// at most DirEntriesMax names of the folder are looked at (a folder of millions is not read into memory)
	d, err := root.Open(".")
	if err != nil {
		return nil, errors.New(fileError(err))
	}
	entries, err := d.ReadDir(DirEntriesMax)
	d.Close()
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, errors.New(fileError(err))
	}
	if len(entries) == DirEntriesMax {
		out.Truncated = true
	}
	names := []string{}
	for _, e := range entries {
		if e.IsDir() || e.Type()&os.ModeSymlink != 0 {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for i, n := range names {
		if i >= FoldersMax {
			out.Truncated = true
			break
		}
		if out.Truncated {
			break
		}
		if !read(n) {
			out.Skipped++
		}
	}
	return out, nil
}

func (a *Agent) folderHandlers() rpc.Handlers {
	g := a.Guard
	return rpc.Handlers{
		"files.compose_folders": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir string `json:"dir"`
			}](call)
			if err != nil {
				return nil, err
			}
			if !filepath.IsAbs(p.Dir) {
				return nil, errors.New("Give the folder as an absolute path (/opt/stacks)")
			}
			dir, err := g.Dir(p.Dir)
			if err != nil {
				return nil, err
			}
			return ComposeFoldersOf(dir)
		},
	}
}

package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestComposeFoldersReadsEachProjectAndTheSharedEnv(t *testing.T) {
	root := t.TempDir()
	stacks := filepath.Join(root, "stacks")
	write(t, filepath.Join(stacks, "global.env"), "TZ=Europe/Berlin\n")
	write(t, filepath.Join(stacks, "web", "compose.yaml"), "services: {web: {image: nginx}}\n")
	write(t, filepath.Join(stacks, "web", ".env"), "DB_PASSWORD=x\n")
	write(t, filepath.Join(stacks, "old", "docker-compose.yml"), "services: {}\n")
	write(t, filepath.Join(stacks, "old", "project.env"), "A=1\n")
	write(t, filepath.Join(stacks, "notes", "README.md"), "no compose here\n")
	write(t, filepath.Join(stacks, "big", "compose.yaml"), strings.Repeat("x", ComposeMax+1))
	// a link out of the folder is not followed
	outside := filepath.Join(root, "outside")
	write(t, filepath.Join(outside, "compose.yaml"), "services: {secret: {image: x}}\n")
	if err := os.Symlink(outside, filepath.Join(stacks, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "compose.yaml"), filepath.Join(stacks, "web", "docker-compose.yaml")); err != nil {
		t.Fatal(err)
	}
	a := newAgent(t, nil)
	h := a.Handlers()
	r, err := call(t, h, "files.compose_folders", map[string]any{"dir": stacks})
	if err != nil {
		t.Fatal(err)
	}
	got := r.(*composeFolders)
	names := []string{}
	for _, f := range got.Folders {
		names = append(names, f.Name+":"+f.ComposeFile)
	}
	if strings.Join(names, ",") != "big:compose.yaml,old:docker-compose.yml,web:compose.yaml" {
		t.Fatalf("folders %v", names)
	}
	if len(got.Folders[0].Files) != 0 || !strings.Contains(got.Folders[0].Errors[0].Contents, "larger than") {
		t.Fatalf("big: %+v", got.Folders[0])
	}
	web := got.Folders[2]
	if len(web.Files) != 2 || web.Files[1].Path != ".env" || web.Files[1].Contents != "DB_PASSWORD=x\n" {
		t.Fatalf("web: %+v", web)
	}
	if len(got.Shared) != 1 || got.Shared[0].Path != "global.env" {
		t.Fatalf("shared: %+v", got.Shared)
	}
	if got.Skipped != 2 {
		t.Fatalf("skipped %d (notes and the link out)", got.Skipped)
	}
	for _, f := range got.Folders {
		for _, x := range f.Files {
			if strings.Contains(x.Contents, "secret") {
				t.Fatal("read through a link out of the folder")
			}
		}
	}
}

func TestComposeFoldersStaysInTheGuard(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "ok", "a", "compose.yaml"), "services: {}\n")
	write(t, filepath.Join(root, "no", "a", "compose.yaml"), "services: {}\n")
	a := newAgent(t, map[string]string{"VIGIL_ALLOWED_PATHS": filepath.Join(root, "ok")})
	h := a.Handlers()
	if _, err := call(t, h, "files.compose_folders", map[string]any{"dir": filepath.Join(root, "ok")}); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, h, "files.compose_folders", map[string]any{"dir": filepath.Join(root, "no")}); err == nil || !strings.Contains(err.Error(), "allowed path") {
		t.Fatalf("outside the allowed paths: %v", err)
	}
	if _, err := call(t, h, "files.compose_folders", map[string]any{"dir": "relative"}); err == nil {
		t.Fatal("a relative folder")
	}
	if _, err := call(t, h, "files.compose_folders", map[string]any{"dir": a.Config.RootDir + "/keys"}); err == nil {
		t.Fatal("the keys folder")
	}
	if _, err := call(t, h, "files.compose_folders", map[string]any{"dir": filepath.Join(root, "ok", "missing")}); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Fatalf("missing: %v", err)
	}
}

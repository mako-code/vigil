package volumes

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// docker puts a docker of the test's own first on the PATH: a script, with a folder of its own as $D.
func docker(t *testing.T, script string) string {
	t.Helper()
	bin, dir := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte("#!/bin/sh\nD="+dir+"\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	return dir
}

// A cancelled helper leaves no container behind, also when Docker had not made it yet.
func TestACancelledHelperLeavesNoContainer(t *testing.T) {
	dir := docker(t, `case $1 in
run) sleep 0.4; touch $D/box; while [ -e $D/box ]; do sleep 0.05; done; exit 137;;
rm) rm -f $D/box;;
esac`)
	ctx, cancel := context.WithCancel(context.Background())
	h, err := spawn(ctx, []string{"run", "--rm", "--name", "box"}, false)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	h.wait()
	time.Sleep(600 * time.Millisecond)
	if _, err := os.Stat(filepath.Join(dir, "box")); err == nil {
		t.Error("the container is still there")
	}
}

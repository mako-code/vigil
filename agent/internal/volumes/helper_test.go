package volumes

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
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

// A file that becomes shorter while a live volume is copied ends tar: the copy is made once more.
func TestAFileCutShortWhileItIsCopied(t *testing.T) {
	docker(t, `n=$(cat $D/n 2>/dev/null || echo 0); echo $((n+1)) > $D/n
if [ $n -lt ${CUTS:-1} ]; then head -c 1000 /dev/zero; echo 'tar: short read' >&2; exit 1; fi
head -c 1024 /dev/zero`)
	v := on(t, &engine{})
	part := filepath.Join(t.TempDir(), "x.part")
	open := func() (io.WriteCloser, error) { return os.Create(part) }
	L := NewSteps(func(any) {})
	if _, err := v.copyOut(context.Background(), "data", true, nil, nil, open, L); err != errCut {
		t.Fatalf("%v", err)
	}
	if c, err := v.copyOut(context.Background(), "data", true, nil, nil, open, L); err != nil || c.check.Entries != 0 {
		t.Fatalf("%v", err)
	}
	t.Setenv("CUTS", "9")
	// with nothing that writes to it, it is a fault of the disk, and said as it is
	if _, err := v.copyOut(context.Background(), "data", false, nil, nil, open, L); err == nil || !strings.Contains(err.Error(), "tar stopped (1): tar: short read") {
		t.Fatalf("%v", err)
	}
}

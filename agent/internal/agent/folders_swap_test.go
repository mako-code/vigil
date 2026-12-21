package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// a file of a folder is checked and opened in one step. Someone who writes in one stack's folder (and
// nowhere else) swaps its .env for a link to a file outside while the folders are read: the check saw a file, the open
// followed the link.
func TestAFileSwappedForALinkIsNeverReadOutsideTheFolder(t *testing.T) {
	root := t.TempDir()
	stacks := filepath.Join(root, "stacks")
	outside := filepath.Join(root, "outside")
	write(t, filepath.Join(outside, "shadow"), "ROOT_HASH=FAKE-outside-the-folder\n")
	for _, n := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
		write(t, filepath.Join(stacks, n, "compose.yaml"), "services: {}\n")
		write(t, filepath.Join(stacks, n, ".env"), "OK=1\n")
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		// what the folder's owner does: the file, then a link out, over and over (a rename is one step)
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			for _, n := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
				tmp := filepath.Join(stacks, n, ".swap")
				_ = os.Remove(tmp)
				if i%2 == 0 {
					_ = os.Symlink(filepath.Join(outside, "shadow"), tmp)
				} else {
					_ = os.WriteFile(tmp, []byte("OK=1\n"), 0o644)
				}
				_ = os.Rename(tmp, filepath.Join(stacks, n, ".env"))
			}
		}
	}()
	leaked := false
	until := time.Now().Add(2 * time.Second)
	for time.Now().Before(until) && !leaked {
		got, err := ComposeFoldersOf(stacks)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range got.Folders {
			for _, x := range f.Files {
				if strings.Contains(x.Contents, "FAKE-outside-the-folder") {
					leaked = true
				}
			}
		}
	}
	close(stop)
	wg.Wait()
	if leaked {
		t.Fatal("a file outside the folder was read through a link swapped in after the check")
	}
}

// what is no file is never opened (a FIFO would hold the call for good).
func TestAFifoIsNotOpened(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "a", "compose.yaml"), "services: {}\n")
	if err := mkfifo(filepath.Join(root, "a", ".env")); err != nil {
		t.Skip(err)
	}
	done := make(chan *composeFolders, 1)
	go func() {
		got, _ := ComposeFoldersOf(root)
		done <- got
	}()
	select {
	case got := <-done:
		if len(got.Folders) != 1 || len(got.Folders[0].Errors) != 1 || !strings.Contains(got.Folders[0].Errors[0].Contents, "not a regular file") {
			t.Fatalf("%+v", got.Folders)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the read waits on a FIFO")
	}
}

// the answer is bounded as it is sent. Three compose files of control characters are 3 MiB on disk and
// 18 MiB as JSON: over what Core takes for the call (16 MiB), so one folder's owner made the whole folder unreadable.
func TestTheAnswerIsBoundedAsItIsSent(t *testing.T) {
	root := t.TempDir()
	for _, n := range []string{"a", "b", "c"} {
		write(t, filepath.Join(root, n, "compose.yaml"), strings.Repeat("\x01", ComposeMax))
	}
	write(t, filepath.Join(root, "z", "compose.yaml"), "services: {}\n")
	got, err := ComposeFoldersOf(root)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if len(b) > FoldersTotal+(1<<20) {
		t.Fatalf("the answer is %d MiB as it is sent (the bound is %d MiB)", len(b)>>20, FoldersTotal>>20)
	}
	if !got.Truncated {
		t.Fatal("what did not fit is said")
	}
}

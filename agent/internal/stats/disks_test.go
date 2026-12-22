package stats

import (
	"os"
	"path/filepath"
	"testing"
)

func files(t *testing.T, dir string, list map[string]string) {
	t.Helper()
	for p, text := range list {
		p = filepath.Join(dir, p)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// An agent in a container never gives a host's disk another disk's numbers: it tells those it has too, whatever place
// they have in it, and names the others.
func TestDisksOfTheHostAreTheHosts(t *testing.T) {
	dir := t.TempDir()
	shared := filepath.Join(dir, "hosts")
	files(t, dir, map[string]string{
		"hosts": "",
		"proc/1/mountinfo": `20 1 8:1 / / rw - ext4 /dev/sda1 rw
21 20 7:0 / /home rw shared:2 - ext4 /dev/loop0 rw
22 20 7:1 / /my\040data rw - xfs /dev/loop1 rw
23 20 7:1 /x /again rw - xfs /dev/loop1 rw
24 20 7:2 / /boot rw - ext4 /dev/sda2 rw
25 20 0:30 / /tmp rw - tmpfs tmpfs rw
26 20 7:3 / /hidden rw - ext4 /dev/loop3 rw
`,
		// /home is a folder of the container's own root; 7:3 was at a place something else is at now
		"self": `1 0 0:99 / / rw - overlay overlay rw
2 1 8:1 /docker/containers/x/hosts ` + shared + ` rw - ext4 /dev/sda1 rw
3 1 7:3 / ` + dir + `/a/b rw - ext4 /dev/loop3 rw
4 1 0:98 / ` + dir + `/a rw - tmpfs tmpfs rw
`,
	})
	got, unseen := hostDisks(Settings{ProcDir: filepath.Join(dir, "proc"), IgnoreMounts: []string{"/boot"}}, filepath.Join(dir, "self"))
	if len(got) != 1 || got[0].Mount != "/" || got[0].FileSystem != "ext4" || got[0].TotalGB <= 0 {
		t.Errorf("%+v", got)
	}
	if len(unseen) != 3 || unseen[0] != "/home" || unseen[1] != "/my data" || unseen[2] != "/hidden" {
		t.Errorf("%q", unseen)
	}
}

// <proc>/net is the network of whoever reads it: in a container, the container's.
func TestTheNetworkIsTheHosts(t *testing.T) {
	dir := t.TempDir()
	head := "Inter-|   Receive\n face |bytes\n"
	files(t, dir, map[string]string{
		"net/dev":   head + "  eth0: 5 0 0 0 0 0 0 0 6 0 0 0 0 0 0 0\n",
		"1/net/dev": head + "    lo: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n  eth0: 846305941 0 0 0 0 0 0 0 77 0 0 0 0 0 0 0\n  eno2: 3 0 0 0 0 0 0 0 4 0 0 0 0 0 0 0\n",
	})
	if _, _, net, order := ioCounters(dir); len(order) != 2 || net["eth0"] != [2]float64{846305941, 77} {
		t.Errorf("%v %v", order, net)
	}
	if err := os.RemoveAll(filepath.Join(dir, "1")); err != nil {
		t.Fatal(err)
	}
	if _, _, net, _ := ioCounters(dir); net["eth0"] != [2]float64{5, 6} {
		t.Errorf("%v", net)
	}
}

// VIGIL_IGNORE_MOUNTS=/ leaves out the root's disk, not every disk of the server.
func TestIgnoringTheRootLeavesTheOtherDisks(t *testing.T) {
	dir := t.TempDir()
	info := `20 1 8:1 / / rw - ext4 /dev/sda1 rw
21 20 8:2 / ` + dir + ` rw - ext4 /dev/sdb1 rw
`
	files(t, dir, map[string]string{"proc/1/mountinfo": info, "self": info})
	got, unseen := hostDisks(Settings{ProcDir: filepath.Join(dir, "proc"), IgnoreMounts: []string{"/"}}, filepath.Join(dir, "self"))
	if len(got) != 1 || got[0].Mount != dir || len(unseen) != 0 {
		t.Errorf("%+v %q", got, unseen)
	}
	if got, _ = hostDisks(Settings{ProcDir: filepath.Join(dir, "proc"), IgnoreMounts: []string{dir}}, filepath.Join(dir, "self")); len(got) != 1 || got[0].Mount != "/" {
		t.Errorf("%+v", got)
	}
}

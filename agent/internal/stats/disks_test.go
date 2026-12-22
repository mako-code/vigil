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

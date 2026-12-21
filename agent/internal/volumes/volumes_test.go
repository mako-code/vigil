package volumes

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPathsAndIDs(t *testing.T) {
	for _, bad := range []string{"../x", "a/../b", "a//b", "./a", "a\nb", "a\x00b", strings.Repeat("x", 256)} {
		if _, err := Path(bad, false); err == nil {
			t.Error(bad)
		}
	}
	if p, _ := Path("/a/b/", false); p != "a/b" {
		t.Fatal(p)
	}
	if p, err := Path("", true); err != nil || p != "" {
		t.Fatal("top")
	}
	if d, v, s, ok := ParseID("s3:data/20261125T120000Z-abcd"); !ok || d != "s3" || v != "data" || s != "20261125T120000Z-abcd" {
		t.Fatal("id")
	}
	for _, bad := range []string{"local:../x/20261125T120000Z-abcd", "ftp:x/20261125T120000Z-abcd", "local:x/2026"} {
		if _, _, _, ok := ParseID(bad); ok {
			t.Error(bad)
		}
	}
	if StampTime("20261125T120000Z-abcd") != 1795608000000 {
		t.Fatal(StampTime("20261125T120000Z-abcd"))
	}
}

func TestPicksAndFolders(t *testing.T) {
	rows := []FileRow{{"a", "d", 0}, {"a/x.txt", "f", 3}, {"a/b/c/d.txt", "f", 9}, {"z.txt", "f", 1}, {"a/l", "l", 0}}
	top := FolderOf(rows, "")
	if len(top) != 2 || top[0].Name != "a" || top[0].Kind != "dir" || *top[0].Count != 2 || top[1].Name != "z.txt" || top[1].Count != nil {
		t.Fatalf("%+v", top)
	}
	in := FolderOf(rows, "a")
	if len(in) != 3 || in[0].Name != "b" || in[1].Kind != "link" || in[2].Name != "x.txt" {
		t.Fatalf("%+v", in)
	}
	if p, _ := CleanPicks([]string{"/a/b/", "a", "z.txt", "z.txt"}); strings.Join(p, ",") != "a,z.txt" {
		t.Fatal(p)
	}
	for _, bad := range [][]string{{"../x"}, {"a/../b"}, {"a//b"}, {}} {
		if _, err := CleanPicks(bad); err == nil {
			t.Error(bad)
		}
	}
	b, _ := json.Marshal([]FileRow{{"a b", "f", 3}})
	var back []FileRow
	if json.Unmarshal(b, &back) != nil || string(b) != `[["a b","f",3]]` || back[0] != (FileRow{"a b", "f", 3}) {
		t.Fatal(string(b))
	}
	// a name with a line break is not one the helper scripts take
	if OneLine("a\nb") || OneLine("a\rb") || !OneLine("a b") {
		t.Fatal("one line")
	}
}

// Helpers run with no network, no capabilities beyond their job, a read-only root, and only the named volume.
func TestHelperArgs(t *testing.T) {
	a, _ := HelperArgs("busybox:1.37", "data", "h1", false, false, nil, []string{"tar", "-c"})
	s := strings.Join(a, " ")
	for _, want := range []string{"--network none", "--log-driver none", "--cap-drop ALL", "--cap-add DAC_READ_SEARCH", "--security-opt no-new-privileges", "--read-only", "--mount type=volume,src=data,dst=/v,readonly", "busybox:1.37 tar -c"} {
		if !strings.Contains(s, want) {
			t.Errorf("%s: %s", want, s)
		}
	}
	w, _ := HelperArgs("busybox:1.37", "data", "h1", true, true, nil, nil)
	if !strings.Contains(strings.Join(w, " "), "-i --network none") || strings.Contains(strings.Join(w, " "), "readonly") || !strings.Contains(strings.Join(w, " "), "CHOWN") {
		t.Fatal(w)
	}
	for _, bad := range []string{"/etc", "../x", "-v", "a b"} {
		if _, err := HelperArgs("busybox:1.37", bad, "h", false, false, nil, nil); err == nil {
			t.Error(bad)
		}
	}
}

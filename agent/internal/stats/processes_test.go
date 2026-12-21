package stats

import (
	"reflect"
	"strings"
	"testing"
)

func TestParsePs(t *testing.T) {
	for in, want := range map[string]float64{"05": 0, "01:05": 65, "02:01:05": 7265, "3-02:01:05": 3*86400 + 7265} {
		if got := ParseEtime(in); got != want {
			t.Fatalf("ParseEtime(%q) = %v, want %v", in, got, want)
		}
	}
	now := 1_800_000_000_000.0
	stats := strings.Join([]string{
		"    1 root               0.4   8144 01-10:39:07 /sbin/launchd",
		"  365 root               1.5  20480       00:42 /System/Library/CoreServices/Software Update.app/Contents/Resources/suhelperd --flag value",
		"  777 _www               0.0      0       01:00 (kworker)",
		"garbage line",
		"",
	}, "\n")
	comms := strings.Join([]string{"    1 /sbin/launchd", "  365 /System/Library/CoreServices/Software Update.app/Contents/Resources/suhelperd", "  777 (kworker)", ""}, "\n")
	ps := ParsePs(stats, comms, now)
	var pids []int
	for _, p := range ps {
		pids = append(pids, p.PID)
	}
	if !reflect.DeepEqual(pids, []int{365, 1, 777}) {
		t.Fatalf("sorted by memory, largest first: %v", pids)
	}
	su := ps[0]
	exe := "/System/Library/CoreServices/Software Update.app/Contents/Resources/suhelperd"
	if su.User != "root" || su.Name != "suhelperd" || su.Exe != exe || !reflect.DeepEqual(su.Cmd, []string{exe, "--flag", "value"}) {
		t.Fatalf("an executable path with spaces is kept whole: %+v", su)
	}
	if su.CPUPerc != 1.5 || su.MemMB != 20 || su.StartTime != now-42_000 {
		t.Fatalf("cpu, memory, start: %+v", su)
	}
	if ps[1].StartTime != now-(86400+10*3600+39*60+7)*1000 {
		t.Fatalf("launchd start: %v", ps[1].StartTime)
	}
}

func FuzzParsePs(f *testing.F) {
	f.Add("    1 root 0.4 8144 01-10:39:07 /sbin/launchd\n", "    1 /sbin/launchd\n")
	f.Add("x\n\n  2 a b c d e\n", "  2 \n")
	f.Fuzz(func(t *testing.T, stats, comms string) {
		_ = ParsePs(stats, comms, 1)
		_ = ParseEtime(stats)
	})
}

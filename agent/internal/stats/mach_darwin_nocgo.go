//go:build darwin && !cgo

package stats

import (
	"os/exec"
	"regexp"
	"strconv"
)

// osCPU needs the Mach host statistics (cgo): a build without cgo reports no CPU use on macOS.
func osCPU() []cpuSample { return nil }

var pageSize = regexp.MustCompile(`page size of (\d+) bytes`)

// platformMem reads vm_stat (as mach_darwin_cgo.go counts it).
func platformMem() map[string]float64 {
	out, err := exec.Command("vm_stat").Output()
	if err != nil {
		return nil
	}
	page := 16384.0
	if m := pageSize.FindSubmatch(out); m != nil {
		page, _ = strconv.ParseFloat(string(m[1]), 64)
	}
	n := func(k string) float64 {
		m := regexp.MustCompile(k + `:\s+(\d+)`).FindSubmatch(out)
		if m == nil {
			return 0
		}
		v, _ := strconv.ParseFloat(string(m[1]), 64)
		return v * page
	}
	total := totalMem()
	free := n("Pages free")
	avail := free + n("Pages inactive") + n("Pages speculative") + n("Pages purgeable")
	if avail > total {
		avail = total
	}
	return map[string]float64{"MemTotal": total, "MemFree": free, "MemAvailable": avail, "Cached": n("File-backed pages"), "Buffers": 0, "SReclaimable": 0, "Shmem": 0, "SwapTotal": 0, "SwapFree": 0}
}

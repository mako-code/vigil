package stats

import (
	"encoding/binary"
	"time"

	"golang.org/x/sys/unix"
)

func totalMem() float64 {
	n, err := unix.SysctlUint64("hw.memsize")
	if err != nil {
		return 0
	}
	return float64(n)
}

func freeMem() float64 {
	if m := platformMem(); m != nil {
		return m["MemFree"]
	}
	return 0
}

func platformUptime() float64 {
	tv, err := unix.SysctlTimeval("kern.boottime")
	if err != nil {
		return 0
	}
	return time.Since(time.Unix(tv.Unix())).Truncate(time.Second).Seconds()
}

// platformLoad is vm.loadavg: struct loadavg { fixpt_t ldavg[3]; long fscale; }.
func platformLoad() [3]float64 {
	b, err := unix.SysctlRaw("vm.loadavg")
	if err != nil || len(b) < 24 {
		return [3]float64{}
	}
	scale := float64(binary.LittleEndian.Uint64(b[16:24]))
	if scale == 0 {
		return [3]float64{}
	}
	return [3]float64{float64(binary.LittleEndian.Uint32(b[0:4])) / scale, float64(binary.LittleEndian.Uint32(b[4:8])) / scale, float64(binary.LittleEndian.Uint32(b[8:12])) / scale}
}

func uname() (string, string) {
	r, _ := unix.Sysctl("kern.osrelease")
	return "Darwin", r
}

func cpus() (int, string) {
	n, _ := unix.SysctlUint32("hw.ncpu")
	brand, _ := unix.Sysctl("machdep.cpu.brand_string")
	return int(n), brand
}

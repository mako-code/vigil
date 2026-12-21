package stats

import (
	"os"
	"strings"
	"syscall"
)

func osCPU() []cpuSample { return readCPU("/proc") }

func platformMem() map[string]float64 { return nil }

func sysinfo() *syscall.Sysinfo_t {
	var s syscall.Sysinfo_t
	if syscall.Sysinfo(&s) != nil {
		return nil
	}
	return &s
}

func totalMem() float64 {
	if s := sysinfo(); s != nil {
		return float64(s.Totalram) * float64(s.Unit)
	}
	return 0
}

func freeMem() float64 {
	if m := meminfo("/proc"); m != nil {
		if v, ok := m["MemAvailable"]; ok {
			return v
		}
	}
	if s := sysinfo(); s != nil {
		return float64(s.Freeram) * float64(s.Unit)
	}
	return 0
}

func platformUptime() float64 {
	if s := sysinfo(); s != nil {
		return float64(s.Uptime)
	}
	return 0
}

func platformLoad() [3]float64 {
	if s := sysinfo(); s != nil {
		return [3]float64{float64(s.Loads[0]) / 65536, float64(s.Loads[1]) / 65536, float64(s.Loads[2]) / 65536}
	}
	return [3]float64{}
}

func uname() (string, string) {
	var u syscall.Utsname
	if syscall.Uname(&u) != nil {
		return "Linux", ""
	}
	s := func(b [65]int8) string {
		out := make([]byte, 0, 65)
		for _, c := range b {
			if c == 0 {
				break
			}
			out = append(out, byte(c))
		}
		return string(out)
	}
	return "Linux", s(u.Release)
}

func cpus() (int, string) {
	n := len(readCPU("/proc"))
	if n > 0 {
		n-- // the first line is the total
	}
	brand := ""
	if b, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			k, v, ok := strings.Cut(l, ":")
			if ok && strings.TrimSpace(k) == "model name" {
				brand = strings.TrimSpace(v)
				break
			}
		}
	}
	return n, brand
}

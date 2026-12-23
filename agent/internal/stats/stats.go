// Package stats is a host's stats and facts as Core reads them (ServerStats, SystemInformation): CPU
// from /proc/stat deltas (total and per core), load, memory (used, cache, ZFS ARC, swap), disks per mount (statfs),
// disk and network throughput. From a host /proc when one is mounted (VIGIL_PROC_DIR); on macOS from sysctl and the
// Mach host statistics.
package stats

import (
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const gb = 1024 * 1024 * 1024

// Disk is DiskUsage.
type Disk struct {
	Mount      string  `json:"mount"`
	FileSystem string  `json:"file_system"`
	UsedGB     float64 `json:"used_gb"`
	TotalGB    float64 `json:"total_gb"`
}

// Net is NetworkUsage.
type Net struct {
	Name       string  `json:"name"`
	IngressBps float64 `json:"ingress_bps"`
	EgressBps  float64 `json:"egress_bps"`
}

// Load is SystemLoadAverage.
type Load struct {
	One     float64 `json:"one"`
	Five    float64 `json:"five"`
	Fifteen float64 `json:"fifteen"`
}

// Stats is SystemStats.
type Stats struct {
	TS               int64     `json:"ts"`
	CPUPerc          float64   `json:"cpu_perc"`
	CPUCores         []float64 `json:"cpu_cores"`
	LoadAverage      Load      `json:"load_average"`
	MemTotalGB       float64   `json:"mem_total_gb"`
	MemUsedGB        float64   `json:"mem_used_gb"`
	MemFreeGB        float64   `json:"mem_free_gb"`
	MemBuffCacheGB   float64   `json:"mem_buff_cache_gb"`
	MemZfsArcGB      float64   `json:"mem_zfs_arc_gb"`
	SwapTotalGB      float64   `json:"swap_total_gb"`
	SwapUsedGB       float64   `json:"swap_used_gb"`
	Disks            []Disk    `json:"disks"`
	DisksUnseen      []string  `json:"disks_unseen,omitempty"`
	DiskReadBps      float64   `json:"disk_read_bps"`
	DiskWriteBps     float64   `json:"disk_write_bps"`
	Network          []Net     `json:"network"`
	NetworkIngressBp float64   `json:"network_ingress_bps"`
	NetworkEgressBps float64   `json:"network_egress_bps"`
	Uptime           float64   `json:"uptime"`
}

// Settings are the parts of the agent's config stats read.
type Settings struct {
	ProcDir      string
	IgnoreMounts []string
}

type cpuSample struct{ idle, total float64 }
type ioSample struct {
	t           time.Time
	read, write float64
	net         map[string][2]float64
}

// Sampler keeps the last sample, so the next one has deltas (one per agent).
type Sampler struct {
	mu     sync.Mutex
	lastCP []cpuSample
	lastIO *ioSample
}

func readCPU(proc string) []cpuSample {
	b, err := os.ReadFile(filepath.Join(proc, "stat"))
	if err != nil {
		return nil
	}
	var out []cpuSample
	re := regexp.MustCompile(`^cpu\d*\s`)
	for _, l := range strings.Split(string(b), "\n") {
		if !re.MatchString(l) {
			continue
		}
		f := strings.Fields(l)[1:]
		v := make([]float64, len(f))
		total := 0.0
		for i, x := range f {
			v[i], _ = strconv.ParseFloat(x, 64)
			total += v[i]
		}
		idle := 0.0
		if len(v) > 3 {
			idle = v[3]
		}
		if len(v) > 4 {
			idle += v[4]
		}
		out = append(out, cpuSample{idle: idle, total: total})
	}
	return out
}

var memLine = regexp.MustCompile(`^(\w+(?:\(\w+\))?):\s+(\d+)`)

func meminfo(proc string) map[string]float64 {
	b, err := os.ReadFile(filepath.Join(proc, "meminfo"))
	if err != nil {
		return nil
	}
	r := map[string]float64{}
	for _, l := range strings.Split(string(b), "\n") {
		if m := memLine.FindStringSubmatch(l); m != nil {
			n, _ := strconv.ParseFloat(m[2], 64)
			r[m[1]] = n * 1024
		}
	}
	return r
}

var arcLine = regexp.MustCompile(`(?m)^size\s+\d+\s+(\d+)`)

func zfsArc(proc string) float64 {
	b, err := os.ReadFile(filepath.Join(proc, "spl/kstat/zfs/arcstats"))
	if err != nil {
		return 0
	}
	if m := arcLine.FindSubmatch(b); m != nil {
		n, _ := strconv.ParseFloat(string(m[1]), 64)
		return n
	}
	return 0
}

var skipFS = regexp.MustCompile(`^(proc|sysfs|devtmpfs|devpts|tmpfs|cgroup2?|overlay|squashfs|nsfs|mqueue|debugfs|tracefs|securityfs|pstore|bpf|autofs|configfs|fusectl|binfmt_misc|hugetlbfs|ramfs|rpc_pipefs|nfsd|efivarfs|shm|fuse\.lxcfs)$`)
var skipSys = regexp.MustCompile(`^/(etc|proc|sys|dev|run)/`)
var skipOwn = regexp.MustCompile(`^/(proc|sys|dev|etc)(/|$)`)
var skipFiles = regexp.MustCompile(`/(hostname|hosts|resolv\.conf)$`)

func statfs(p string) (blocks, bfree, bsize float64, ok bool) {
	var s syscall.Statfs_t
	if syscall.Statfs(p, &s) != nil {
		return 0, 0, 0, false
	}
	return float64(s.Blocks), float64(s.Bfree), float64(s.Bsize), true
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// hostDisks are the host's file systems, each at the first place it is mounted at, and the places of those that cannot be
// told. In a container the host's mount points are paths of the container, on other disks: a file system is asked only
// where the container has it too. Docker gives every container /etc/hosts from the disk it keeps its data on.
func hostDisks(s Settings, self string) (out []Disk, unseen []string) {
	host, err := mountinfo(filepath.Join(s.ProcDir, "1/mountinfo"))
	own, oerr := mountinfo(self)
	if err != nil {
		host, err = own, oerr
	}
	if err != nil {
		if b, f, bs, ok := statfs("/"); ok {
			out = append(out, Disk{Mount: "/", FileSystem: "apfs", UsedGB: (b - f) * bs / gb, TotalGB: b * bs / gb})
		}
		return out, nil
	}
	seen := map[string]bool{}
	for _, m := range host {
		if skipFS.MatchString(m.fs) || !strings.HasPrefix(m.source, "/") || seen[m.dev] {
			continue
		}
		ignored := false
		for _, i := range s.IgnoreMounts {
			// `/` is the root's disk alone, not every disk below it
			ignored = ignored || m.at == i || strings.HasPrefix(m.at, i+"/")
		}
		if ignored || skipSys.MatchString(m.at) || skipFiles.MatchString(m.at) {
			continue
		}
		seen[m.dev] = true
		p := pathOn(own, m.dev, m.at)
		if p == "" {
			unseen = append(unseen, shown(m.at))
			continue
		}
		blocks, bfree, bsize, ok := statfs(p)
		if !ok || blocks*bsize <= 0 {
			continue
		}
		out = append(out, Disk{Mount: shown(m.at), FileSystem: m.fs, UsedGB: (blocks - bfree) * bsize / gb, TotalGB: blocks * bsize / gb})
	}
	return out, unseen
}

func disks(s Settings) ([]Disk, []string) {
	found, unseen := hostDisks(s, "/proc/self/mountinfo")
	if len(found) > 0 {
		return found, unseen
	}
	// in a container without the host's root mounted: what this container can see of the host's disks
	own := []Disk{}
	seen := map[float64]bool{}
	add := func(mount, fs string) {
		blocks, bfree, bsize, ok := statfs(mount)
		if !ok {
			return
		}
		total := blocks * bsize
		k := blocks*7 + bfree
		if total <= 0 || seen[k] {
			return
		}
		seen[k] = true
		own = append(own, Disk{Mount: mount, FileSystem: fs, UsedGB: (blocks - bfree) * bsize / gb, TotalGB: total / gb})
	}
	add("/", "overlay")
	if b, err := os.ReadFile("/proc/mounts"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Split(l, " ")
			if len(f) < 3 {
				continue
			}
			if f[1] == "" || !strings.HasPrefix(f[0], "/") || skipFS.MatchString(f[2]) || skipOwn.MatchString(f[1]) || skipFiles.MatchString(f[1]) {
				continue
			}
			add(f[1], f[2])
		}
	}
	return own, unseen
}

var blockDev = regexp.MustCompile(`^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$`)

func ioCounters(proc string) (read, write float64, net map[string][2]float64, order []string) {
	net = map[string][2]float64{}
	if b, err := os.ReadFile(filepath.Join(proc, "diskstats")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			p := strings.Fields(l)
			if len(p) < 14 || !blockDev.MatchString(p[2]) {
				continue
			}
			r, _ := strconv.ParseFloat(p[5], 64)
			w, _ := strconv.ParseFloat(p[9], 64)
			read += r * 512
			write += w * 512
		}
	}
	// <proc>/net is a link to the reader's own network: a container's agent finds the host's under the host's first process
	dev, err := os.ReadFile(filepath.Join(proc, "1/net/dev"))
	if err != nil || proc == "/proc" {
		dev, err = os.ReadFile(filepath.Join(proc, "net/dev"))
	}
	if b := dev; err == nil {
		lines := strings.Split(string(b), "\n")
		if len(lines) > 2 {
			lines = lines[2:]
		} else {
			lines = nil
		}
		for _, l := range lines {
			name, rest, ok := strings.Cut(l, ":")
			if !ok {
				continue
			}
			n := strings.TrimSpace(name)
			if n == "lo" || strings.HasPrefix(n, "veth") || strings.HasPrefix(n, "br-") || n == "docker0" || n == "docker_gwbridge" {
				continue
			}
			v := strings.Fields(rest)
			if len(v) < 9 {
				continue
			}
			rx, _ := strconv.ParseFloat(v[0], 64)
			tx, _ := strconv.ParseFloat(v[8], 64)
			if _, dup := net[n]; !dup {
				order = append(order, n)
			}
			net[n] = [2]float64{rx, tx}
		}
	}
	return
}

// finite keeps JSON writable: what JavaScript would have written as null (NaN, Infinity) is 0.
func finite(f float64) float64 {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	return f
}

func pct(a cpuSample, b *cpuSample) float64 {
	if b == nil {
		return 0
	}
	dt := a.total - b.total
	if dt <= 0 {
		return 0
	}
	return math.Max(0, math.Min(100, (1-(a.idle-b.idle)/dt)*100))
}

// Sample is system.stats.
func (s *Sampler) Sample(set Settings) Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	proc := set.ProcDir
	cpu := readCPU(proc)
	if cpu == nil {
		cpu = osCPU()
	}
	prev := s.lastCP
	s.lastCP = cpu
	at := func(i int) *cpuSample {
		if i < len(prev) {
			return &prev[i]
		}
		return nil
	}
	cores := []float64{}
	if len(cpu) > 1 {
		for i, c := range cpu[1:] {
			cores = append(cores, pct(c, at(i+1)))
		}
	}
	all := 0.0
	if len(cpu) > 0 {
		all = pct(cpu[0], at(0))
	}
	mi := meminfo(proc)
	if mi == nil {
		mi = platformMem()
	}
	total, free := totalMem(), freeMem()
	if v, ok := mi["MemTotal"]; ok {
		total = v
	}
	if v, ok := mi["MemFree"]; ok {
		free = v
	}
	cache := 0.0
	if mi != nil {
		cache = mi["Buffers"] + mi["Cached"] + mi["SReclaimable"] - mi["Shmem"]
	}
	arc := 0.0
	if mi != nil && runtime.GOOS != "darwin" {
		arc = zfsArc(proc)
	}
	available := free
	if v, ok := mi["MemAvailable"]; ok {
		available = v
	}
	used := math.Max(0, total-available-arc)
	read, write, nets, order := ioCounters(proc)
	now := time.Now()
	dt := 0.0
	if s.lastIO != nil {
		dt = now.Sub(s.lastIO.t).Seconds()
	}
	network := []Net{}
	in, out := 0.0, 0.0
	for _, name := range order {
		v := nets[name]
		n := Net{Name: name}
		if s.lastIO != nil && dt > 0 {
			if p, ok := s.lastIO.net[name]; ok {
				n.IngressBps = math.Max(0, (v[0]-p[0])/dt)
				n.EgressBps = math.Max(0, (v[1]-p[1])/dt)
			}
		}
		in += n.IngressBps
		out += n.EgressBps
		network = append(network, n)
	}
	dr, dw := 0.0, 0.0
	if s.lastIO != nil && dt > 0 {
		dr = math.Max(0, (read-s.lastIO.read)/dt)
		dw = math.Max(0, (write-s.lastIO.write)/dt)
	}
	s.lastIO = &ioSample{t: now, read: read, write: write, net: nets}
	uptime := platformUptime()
	if b, err := os.ReadFile(filepath.Join(proc, "uptime")); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			uptime, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	load := platformLoad()
	if b, err := os.ReadFile(filepath.Join(proc, "loadavg")); err == nil {
		f := strings.Fields(string(b))
		for i := 0; i < 3 && i < len(f); i++ {
			load[i], _ = strconv.ParseFloat(f[i], 64)
		}
	}
	found, unseen := disks(set)
	return Stats{
		TS: now.UnixMilli(), CPUPerc: finite(all), CPUCores: cores,
		LoadAverage: Load{finite(load[0]), finite(load[1]), finite(load[2])},
		MemTotalGB:  finite(total / gb), MemUsedGB: finite(used / gb), MemFreeGB: finite(free / gb),
		MemBuffCacheGB: finite(math.Max(0, cache) / gb), MemZfsArcGB: finite(arc / gb),
		SwapTotalGB: finite(mi["SwapTotal"] / gb), SwapUsedGB: finite((mi["SwapTotal"] - mi["SwapFree"]) / gb),
		Disks: found, DisksUnseen: unseen, DiskReadBps: dr, DiskWriteBps: dw, Network: network,
		NetworkIngressBp: in, NetworkEgressBps: out, Uptime: finite(uptime),
	}
}

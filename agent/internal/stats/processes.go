package stats

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Process is a SystemProcess.
type Process struct {
	PID         int      `json:"pid"`
	User        string   `json:"user,omitempty"`
	Name        string   `json:"name"`
	Exe         string   `json:"exe"`
	Cmd         []string `json:"cmd"`
	StartTime   float64  `json:"start_time"`
	CPUPerc     float64  `json:"cpu_perc"`
	MemMB       float64  `json:"mem_mb"`
	DiskReadKB  float64  `json:"disk_read_kb"`
	DiskWriteKB float64  `json:"disk_write_kb"`
}

var etimeRe = regexp.MustCompile(`^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$`)

// ParseEtime is ps's elapsed time ([[dd-]hh:]mm:ss) in seconds.
func ParseEtime(s string) float64 {
	m := etimeRe.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return 0
	}
	n := func(x string) float64 { f, _ := strconv.ParseFloat(x, 64); return f }
	return n(m[1])*86400 + n(m[2])*3600 + n(m[3])*60 + n(m[4])
}

var commRe = regexp.MustCompile(`^\s*(\d+)\s+(.*\S)\s*$`)
var psRe = regexp.MustCompile(`^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*\S)\s*$`)
var ws = regexp.MustCompile(`\s+`)

// ParsePs reads `ps -A -o pid=,user=,pcpu=,rss=,etime=,args=` and `ps -A -o pid=,comm=` (a host without /proc).
func ParsePs(statsOut, comms string, now float64) []Process {
	exe := map[int]string{}
	for _, l := range strings.Split(comms, "\n") {
		if m := commRe.FindStringSubmatch(l); m != nil {
			pid, _ := strconv.Atoi(m[1])
			exe[pid] = m[2]
		}
	}
	out := []Process{}
	for _, l := range strings.Split(statsOut, "\n") {
		m := psRe.FindStringSubmatch(l)
		if m == nil {
			continue
		}
		pid, _ := strconv.Atoi(m[1])
		args := m[6]
		path, ok := exe[pid]
		if !ok {
			path = ws.Split(args, -1)[0]
		}
		rest := ""
		if strings.HasPrefix(args, path) {
			rest = strings.TrimSpace(args[len(path):])
		} else {
			rest = strings.Join(ws.Split(args, -1)[1:], " ")
		}
		name := path[strings.LastIndexByte(path, '/')+1:]
		if name == "" {
			name = path
		}
		cmd := []string{path}
		if rest != "" {
			cmd = append(cmd, ws.Split(rest, -1)...)
		}
		cpu, _ := strconv.ParseFloat(m[3], 64)
		rss, _ := strconv.ParseFloat(m[4], 64)
		out = append(out, Process{PID: pid, User: m[2], Name: name, Exe: path, Cmd: cmd, StartTime: now - ParseEtime(m[5])*1000, CPUPerc: cpu, MemMB: rss / 1024})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].MemMB > out[j].MemMB })
	return out
}

func psProcesses() ([]Process, error) {
	run := func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "ps", args...)
		cmd.Env = append(os.Environ(), "LC_ALL=C")
		b, err := cmd.Output()
		return string(b), err
	}
	st, err := run("-A", "-ww", "-o", "pid=,user=,pcpu=,rss=,etime=,args=")
	if err == nil {
		var comms string
		if comms, err = run("-A", "-ww", "-o", "pid=,comm="); err == nil {
			return ParsePs(st, comms, float64(time.Now().UnixMilli())), nil
		}
	}
	return nil, fmt.Errorf("Listing processes is not supported on this host: it has no /proc and ps failed (%s)", strings.SplitN(err.Error(), "\n", 2)[0])
}

var digits = regexp.MustCompile(`^\d+$`)
var btimeRe = regexp.MustCompile(`(?m)^btime (\d+)`)

// Processes are the host's processes from /proc (Linux), or from `ps` on a host without /proc (macOS).
func Processes(procDir string) ([]Process, error) {
	now := float64(time.Now().UnixMilli()) / 1000
	boot := now - platformUptime()
	if b, err := os.ReadFile(filepath.Join(procDir, "stat")); err == nil {
		if m := btimeRe.FindSubmatch(b); m != nil {
			boot, _ = strconv.ParseFloat(string(m[1]), 64)
		}
	}
	entries, _ := os.ReadDir(procDir)
	var dirs []string
	for _, e := range entries {
		if digits.MatchString(e.Name()) {
			dirs = append(dirs, e.Name())
		}
	}
	if len(dirs) == 0 {
		if runtime.GOOS == "linux" {
			return nil, errors.New("Listing processes needs the host's /proc, and " + procDir + " cannot be read. Mount it (-v /proc:/host/proc:ro) and set VIGIL_PROC_DIR.")
		}
		return psProcesses()
	}
	out := []Process{}
	for _, pid := range dirs {
		stat, err := os.ReadFile(filepath.Join(procDir, pid, "stat"))
		if err != nil {
			continue
		}
		s := string(stat)
		open, close := strings.IndexByte(s, '('), strings.LastIndexByte(s, ')')
		if open < 0 || close < open || close+2 > len(s) {
			continue
		}
		name := s[open+1 : close]
		f := strings.Split(s[close+2:], " ")
		if len(f) < 22 {
			continue
		}
		num := func(x string) float64 { v, _ := strconv.ParseFloat(x, 64); return v }
		utime, stime := num(f[11]), num(f[12])
		start := boot + num(f[19])/100
		rss := num(f[21]) * 4096
		raw, _ := os.ReadFile(filepath.Join(procDir, pid, "cmdline"))
		cmd := []string{}
		for _, x := range strings.Split(string(raw), "\x00") {
			if x != "" {
				cmd = append(cmd, x)
			}
		}
		exe := name
		if len(cmd) > 0 {
			exe = cmd[0]
		}
		elapsed := max(1, now-start)
		n, _ := strconv.Atoi(pid)
		out = append(out, Process{PID: n, Name: name, Exe: exe, Cmd: cmd, StartTime: start * 1000, CPUPerc: (utime + stime) / 100 / elapsed * 100, MemMB: rss / 1048576})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].MemMB > out[j].MemMB })
	return out, nil
}

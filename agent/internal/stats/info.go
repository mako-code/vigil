package stats

import (
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// Info is SystemInformation.
type Info struct {
	Name                       string  `json:"name,omitempty"`
	OS                         string  `json:"os,omitempty"`
	Kernel                     string  `json:"kernel,omitempty"`
	CoreCount                  int     `json:"core_count"`
	LogicalCoreCount           int     `json:"logical_core_count"`
	HostName                   string  `json:"host_name,omitempty"`
	CPUBrand                   string  `json:"cpu_brand,omitempty"`
	TerminalsDisabled          bool    `json:"terminals_disabled"`
	ContainerTerminalsDisabled bool    `json:"container_terminals_disabled"`
	Docker                     bool    `json:"docker"`
	DockerVersion              string  `json:"docker_version,omitempty"`
	ComposeVersion             string  `json:"compose_version,omitempty"`
	Arch                       string  `json:"arch,omitempty"`
	TotalMemGB                 float64 `json:"total_mem_gb"`
}

var pretty = regexp.MustCompile(`(?m)^PRETTY_NAME="?([^"\n]+)"?`)

// nodeArch is os.arch()'s name for GOARCH.
func nodeArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x64"
	case "386":
		return "ia32"
	case "ppc64le":
		return "ppc64"
	case "mips64le":
		return "mips64el"
	case "mipsle":
		return "mipsel"
	}
	return runtime.GOARCH
}

// HostInfo is system.info without the engine's versions (the caller adds those).
func HostInfo(procDir string) Info {
	osType, release := uname()
	info := Info{OS: strings.TrimSpace(osType + " " + release), Kernel: release, Arch: nodeArch(), TotalMemGB: finite(totalMem() / gb)}
	rel := "/etc/os-release"
	if exists("/host/etc/os-release") {
		rel = "/host/etc/os-release"
	}
	if b, err := os.ReadFile(rel); err == nil {
		if m := pretty.FindSubmatch(b); m != nil {
			info.OS = string(m[1])
		}
	}
	host, _ := os.Hostname()
	if b, err := os.ReadFile(filepath.Join(procDir, "sys/kernel/hostname")); err == nil {
		if h := strings.TrimSpace(string(b)); h != "" {
			host = h
		}
	}
	info.Name, info.HostName = host, host
	n, brand := cpus()
	info.LogicalCoreCount = n
	info.CoreCount = n
	if n > 0 {
		info.CoreCount = int(math.Max(1, math.Round(float64(n)/2)))
	}
	info.CPUBrand = brand
	return info
}

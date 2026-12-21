// Package dockerx is the Docker Engine API (spoken over net/http, client.go) and the shapes Vigil shows: containers,
// images, networks, volumes, logs (demultiplexed), stats (CPU worked out from the deltas), pulls and their progress.
package dockerx

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/self"
)

// Port is one of a container's published or exposed ports.
type Port struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort uint16 `json:"private_port"`
	PublicPort  uint16 `json:"public_port,omitempty"`
	Type        string `json:"type"`
}

// Container is ContainerListItem (packages/shared/src/docker.ts).
type Container struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Image    string            `json:"image"`
	ImageID  string            `json:"image_id"`
	State    string            `json:"state"`
	Status   string            `json:"status"`
	Health   string            `json:"health"`
	Created  int64             `json:"created"`
	Ports    []Port            `json:"ports"`
	Networks []string          `json:"networks"`
	Volumes  []string          `json:"volumes"`
	Labels   map[string]string `json:"labels"`
	Project  string            `json:"project,omitempty"`
	Service  string            `json:"service,omitempty"`
	Self     bool              `json:"self,omitempty"`
}

// Mount is a container's mount as the list says it.
type Mount struct {
	Type        string `json:"Type"`
	Name        string `json:"Name"`
	Source      string `json:"Source"`
	Destination string `json:"Destination"`
	RW          bool   `json:"RW"`
}

// RawContainer is one row of GET /containers/json.
type RawContainer struct {
	ID      string   `json:"Id"`
	Names   []string `json:"Names"`
	Image   string   `json:"Image"`
	ImageID string   `json:"ImageID"`
	State   string   `json:"State"`
	Status  string   `json:"Status"`
	Created int64    `json:"Created"`
	Ports   []struct {
		IP          string `json:"IP"`
		PrivatePort uint16 `json:"PrivatePort"`
		PublicPort  uint16 `json:"PublicPort"`
		Type        string `json:"Type"`
	} `json:"Ports"`
	Labels          map[string]string `json:"Labels"`
	NetworkSettings *struct {
		Networks map[string]json.RawMessage `json:"Networks"`
	} `json:"NetworkSettings"`
	Mounts []Mount `json:"Mounts"`
}

// Name is the container's first name without its slash.
func (c RawContainer) Name() string {
	if len(c.Names) > 0 {
		return strings.TrimPrefix(c.Names[0], "/")
	}
	return ""
}

// NetworkNames are the networks it is on.
func (c RawContainer) NetworkNames() []string {
	out := []string{}
	if c.NetworkSettings != nil {
		for n := range c.NetworkSettings.Networks {
			out = append(out, n)
		}
	}
	sort.Strings(out)
	return out
}

// List is GET /containers/json (filters as Docker takes them, JSON).
func (d *Client) List(ctx context.Context, all bool, filters map[string][]string) ([]RawContainer, error) {
	q := Q("all", Bool(all))
	if len(filters) > 0 {
		b, _ := json.Marshal(filters)
		q.Set("filters", string(b))
	}
	var out []RawContainer
	err := d.JSON(ctx, Req{Path: "/containers/json", Query: q}, &out)
	return out, err
}

var healthy = regexp.MustCompile(`\(healthy\)`)
var unhealthy = regexp.MustCompile(`\(unhealthy\)`)
var starting = regexp.MustCompile(`health: starting`)

// MapContainer is a list row as Vigil shows it.
func MapContainer(c RawContainer) Container {
	labels := c.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	health := "none"
	switch {
	case healthy.MatchString(c.Status):
		health = "healthy"
	case unhealthy.MatchString(c.Status):
		health = "unhealthy"
	case starting.MatchString(c.Status):
		health = "starting"
	}
	state := c.State
	if state == "" {
		state = "unknown"
	}
	ports := make([]Port, 0, len(c.Ports))
	for _, p := range c.Ports {
		ports = append(ports, Port{IP: p.IP, PrivatePort: p.PrivatePort, PublicPort: p.PublicPort, Type: p.Type})
	}
	volumes := make([]string, 0, len(c.Mounts))
	for _, m := range c.Mounts {
		if m.Type == "volume" && m.Name != "" {
			volumes = append(volumes, m.Name)
		} else {
			volumes = append(volumes, m.Source)
		}
	}
	return Container{
		ID: c.ID, Name: c.Name(), Image: c.Image, ImageID: c.ImageID, State: state, Status: c.Status, Health: health,
		Created: c.Created * 1000, Ports: ports, Networks: c.NetworkNames(), Volumes: volumes, Labels: labels,
		Project: labels["com.docker.compose.project"], Service: labels["com.docker.compose.service"],
	}
}

// Containers lists the engine's containers, by name; the one this agent runs in says so.
func (d *Client) Containers(ctx context.Context, all bool) ([]Container, error) {
	res, err := d.List(ctx, all, nil)
	if err != nil {
		return nil, Err(err)
	}
	me := self.Mine()
	out := make([]Container, 0, len(res))
	for _, c := range res {
		x := MapContainer(c)
		x.Self = me.Is(x.ID, x.Name)
		out = append(out, x)
	}
	sort.SliceStable(out, func(i, j int) bool { return LocaleLess(out[i].Name, out[j].Name) })
	return out, nil
}

// LocaleLess is near enough to localeCompare for names: letters case-blind first, then as written.
func LocaleLess(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la != lb {
		return la < lb
	}
	return a < b
}

// Image is ImageListItem.
type Image struct {
	ID       string   `json:"id"`
	Tags     []string `json:"tags"`
	Digests  []string `json:"digests"`
	Size     int64    `json:"size"`
	Created  int64    `json:"created"`
	InUse    int      `json:"in_use"`
	Dangling bool     `json:"dangling"`
}

// Images lists the images, newest first, with how many containers use each.
func (d *Client) Images(ctx context.Context) ([]Image, error) {
	var raw []struct {
		ID          string   `json:"Id"`
		RepoTags    []string `json:"RepoTags"`
		RepoDigests []string `json:"RepoDigests"`
		Size        int64    `json:"Size"`
		Created     int64    `json:"Created"`
	}
	if err := d.JSON(ctx, Req{Path: "/images/json", Query: Q("all", "false")}, &raw); err != nil {
		return nil, err
	}
	cs, err := d.List(ctx, true, nil)
	if err != nil {
		return nil, err
	}
	use := map[string]int{}
	for _, c := range cs {
		use[c.ImageID]++
	}
	out := make([]Image, 0, len(raw))
	for _, i := range raw {
		tags := []string{}
		for _, t := range i.RepoTags {
			if t != "<none>:<none>" {
				tags = append(tags, t)
			}
		}
		digests := []string{}
		for _, t := range i.RepoDigests {
			if !strings.HasPrefix(t, "<none>") {
				digests = append(digests, t)
			}
		}
		out = append(out, Image{ID: i.ID, Tags: tags, Digests: digests, Size: i.Size, Created: i.Created * 1000, InUse: use[i.ID], Dangling: len(tags) == 0})
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].Created > out[b].Created })
	return out, nil
}

// Network is NetworkListItem.
type Network struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Driver      string   `json:"driver"`
	Scope       string   `json:"scope"`
	Internal    bool     `json:"internal"`
	Attachable  bool     `json:"attachable"`
	IPAMSubnets []string `json:"ipam_subnets"`
	Containers  int      `json:"containers"`
	InUse       bool     `json:"in_use"`
	Created     int64    `json:"created"`
}

// RawNetwork is one network as the engine lists it.
type RawNetwork struct {
	ID         string            `json:"Id"`
	Name       string            `json:"Name"`
	Driver     string            `json:"Driver"`
	Scope      string            `json:"Scope"`
	Internal   bool              `json:"Internal"`
	Attachable bool              `json:"Attachable"`
	Ingress    bool              `json:"Ingress"`
	Created    string            `json:"Created"`
	Labels     map[string]string `json:"Labels"`
	IPAM       *struct {
		Config []struct {
			Subnet  string `json:"Subnet"`
			Gateway string `json:"Gateway"`
		} `json:"Config"`
	} `json:"IPAM"`
	Containers map[string]struct {
		Name        string `json:"Name"`
		IPv4Address string `json:"IPv4Address"`
		IPv6Address string `json:"IPv6Address"`
		MacAddress  string `json:"MacAddress"`
	} `json:"Containers"`
}

// Subnets are its IPAM subnets.
func (n RawNetwork) Subnets() []string {
	out := []string{}
	if n.IPAM != nil {
		for _, c := range n.IPAM.Config {
			if c.Subnet != "" {
				out = append(out, c.Subnet)
			}
		}
	}
	return out
}

// DateMs is Date.parse of an engine time (0 when it is none).
func DateMs(s string) int64 {
	if s == "" {
		return 0
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// RawNetworks is GET /networks (filters as Docker takes them).
func (d *Client) RawNetworks(ctx context.Context, filters map[string][]string) ([]RawNetwork, error) {
	q := Q()
	if len(filters) > 0 {
		b, _ := json.Marshal(filters)
		q.Set("filters", string(b))
	}
	var out []RawNetwork
	err := d.JSON(ctx, Req{Path: "/networks", Query: q}, &out)
	return out, err
}

// Networks lists the networks with how many containers each has.
func (d *Client) Networks(ctx context.Context) ([]Network, error) {
	nets, err := d.RawNetworks(ctx, nil)
	if err != nil {
		return nil, err
	}
	cs, err := d.List(ctx, true, nil)
	if err != nil {
		return nil, err
	}
	count := map[string]int{}
	for _, c := range cs {
		for _, n := range c.NetworkNames() {
			count[n]++
		}
	}
	out := make([]Network, 0, len(nets))
	for _, n := range nets {
		builtin := n.Name == "bridge" || n.Name == "host" || n.Name == "none"
		out = append(out, Network{ID: n.ID, Name: n.Name, Driver: n.Driver, Scope: n.Scope, Internal: n.Internal, Attachable: n.Attachable, IPAMSubnets: n.Subnets(), Containers: count[n.Name], InUse: count[n.Name] > 0 || builtin, Created: DateMs(n.Created)})
	}
	sort.SliceStable(out, func(a, b int) bool { return LocaleLess(out[a].Name, out[b].Name) })
	return out, nil
}

// Volume is VolumeListItem.
type Volume struct {
	Name       string            `json:"name"`
	Driver     string            `json:"driver"`
	Mountpoint string            `json:"mountpoint"`
	Scope      string            `json:"scope"`
	Created    int64             `json:"created"`
	Size       *int64            `json:"size,omitempty"`
	InUse      bool              `json:"in_use"`
	Labels     map[string]string `json:"labels"`
}

// Volumes lists the volumes, with their sizes when asked (docker system df).
func (d *Client) Volumes(ctx context.Context, sizes bool) ([]Volume, error) {
	var raw struct {
		Volumes []struct {
			Name       string            `json:"Name"`
			Driver     string            `json:"Driver"`
			Mountpoint string            `json:"Mountpoint"`
			Scope      string            `json:"Scope"`
			CreatedAt  string            `json:"CreatedAt"`
			Labels     map[string]string `json:"Labels"`
		} `json:"Volumes"`
	}
	if err := d.JSON(ctx, Req{Path: "/volumes"}, &raw); err != nil {
		return nil, err
	}
	cs, err := d.List(ctx, true, nil)
	if err != nil {
		return nil, err
	}
	used := map[string]bool{}
	for _, c := range cs {
		for _, m := range c.Mounts {
			if m.Name != "" {
				used[m.Name] = true
			}
		}
	}
	size := map[string]int64{}
	if sizes {
		var df struct {
			Volumes []struct {
				Name      string `json:"Name"`
				UsageData *struct {
					Size int64 `json:"Size"`
				} `json:"UsageData"`
			} `json:"Volumes"`
		}
		if d.JSON(ctx, Req{Path: "/system/df"}, &df) == nil {
			for _, v := range df.Volumes {
				if v.UsageData != nil && v.UsageData.Size >= 0 {
					size[v.Name] = v.UsageData.Size
				}
			}
		}
	}
	out := make([]Volume, 0, len(raw.Volumes))
	for _, v := range raw.Volumes {
		labels := v.Labels
		if labels == nil {
			labels = map[string]string{}
		}
		x := Volume{Name: v.Name, Driver: v.Driver, Mountpoint: v.Mountpoint, Scope: v.Scope, Created: DateMs(v.CreatedAt), InUse: used[v.Name], Labels: labels}
		if s, ok := size[v.Name]; ok {
			x.Size = &s
		}
		out = append(out, x)
	}
	sort.SliceStable(out, func(a, b int) bool { return LocaleLess(out[a].Name, out[b].Name) })
	return out, nil
}

// LogLine is a log line as Vigil shows it.
type LogLine struct {
	TS     *int64 `json:"ts,omitempty"`
	Stream string `json:"stream"`
	Text   string `json:"text"`
	Source string `json:"source,omitempty"`
}

var tsLine = regexp.MustCompile(`(?s)^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (.*)$`)

// ParseTimestamp reads the engine's timestamp off the start of a line.
func ParseTimestamp(stream, line string) LogLine {
	if m := tsLine.FindStringSubmatch(line); m != nil {
		if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			ms := t.UnixMilli()
			return LogLine{TS: &ms, Stream: stream, Text: m[2]}
		}
	}
	return LogLine{Stream: stream, Text: line}
}

func pushLines(out []LogLine, stream, t string) []LogLine {
	for _, raw := range strings.Split(t, "\n") {
		if raw == "" {
			continue
		}
		out = append(out, ParseTimestamp(stream, strings.TrimSuffix(raw, "\r")))
	}
	return out
}

// Demux splits Docker's multiplexed stream (8-byte frame headers) into lines; a TTY's stream is raw stdout. A frame cut
// short at the end is taken as far as it goes.
func Demux(buf []byte, tty bool) []LogLine {
	out := []LogLine{}
	if tty {
		return pushLines(out, "stdout", js.ValidUTF8(buf))
	}
	type frame struct {
		stream string
		text   []byte
	}
	var cur *frame
	for i := 0; i+8 <= len(buf); {
		stream := "stdout"
		if buf[i] == 2 {
			stream = "stderr"
		}
		n := int(binary.BigEndian.Uint32(buf[i+4 : i+8]))
		end := i + 8 + n
		if end > len(buf) || end < i {
			end = len(buf)
		}
		chunk := buf[i+8 : end]
		i = end
		if cur != nil && cur.stream == stream {
			cur.text = append(cur.text, chunk...)
			continue
		}
		if cur != nil {
			out = pushLines(out, cur.stream, js.ValidUTF8(cur.text))
		}
		cur = &frame{stream, append([]byte(nil), chunk...)}
	}
	if cur != nil {
		out = pushLines(out, cur.stream, js.ValidUTF8(cur.text))
	}
	return out
}

// FrameEnd is how much of a buffer is whole frames (what a follower may demux now).
func FrameEnd(buf []byte) int {
	i := 0
	for i+8 <= len(buf) {
		n := int(binary.BigEndian.Uint32(buf[i+4 : i+8]))
		if i+8+n > len(buf) {
			break
		}
		i += 8 + n
	}
	return i
}

// Inspect of a container, as much as the agent reads of it.
type Inspect struct {
	ID     string `json:"Id"`
	Name   string `json:"Name"`
	Image  string `json:"Image"`
	Config struct {
		Tty    bool              `json:"Tty"`
		Image  string            `json:"Image"`
		Env    []string          `json:"Env"`
		Labels map[string]string `json:"Labels"`
	} `json:"Config"`
	State struct {
		Running  bool `json:"Running"`
		ExitCode int  `json:"ExitCode"`
	} `json:"State"`
}

// InspectContainer reads a container.
func (d *Client) InspectContainer(ctx context.Context, name string) (*Inspect, error) {
	var i Inspect
	if err := d.JSON(ctx, Req{Path: "/containers/" + Esc(name) + "/json", Kind: "container"}, &i); err != nil {
		return nil, err
	}
	return &i, nil
}

// LogsQuery is the logs endpoint's query.
func LogsQuery(tail int, timestamps, follow bool, since int64) map[string]string {
	q := map[string]string{"stdout": "true", "stderr": "true", "tail": strconv.Itoa(tail), "timestamps": Bool(timestamps), "follow": Bool(follow)}
	if since > 0 {
		q["since"] = strconv.FormatInt(since/1000, 10)
	}
	return q
}

func query(m map[string]string) map[string][]string {
	q := map[string][]string{}
	for k, v := range m {
		q[k] = []string{v}
	}
	return q
}

// ContainerLogs is a container's last lines (since a time in ms, when given).
func (d *Client) ContainerLogs(ctx context.Context, name string, tail int, timestamps bool, since int64) ([]LogLine, error) {
	info, err := d.InspectContainer(ctx, name)
	if err != nil {
		return nil, err
	}
	res, err := d.Do(ctx, Req{Path: "/containers/" + Esc(name) + "/logs", Query: query(LogsQuery(tail, timestamps, false, since)), Kind: "container"})
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 512*1024*1024))
	if err != nil {
		return nil, err
	}
	return Demux(b, info.Config.Tty), nil
}

// Follow emits a following log stream's lines as they come, until it ends or ctx ends.
func Follow(ctx context.Context, body io.ReadCloser, tty bool, emit func(any)) {
	defer body.Close()
	go func() {
		<-ctx.Done()
		body.Close()
	}()
	buf := make([]byte, 64*1024)
	var carry []byte
	textCarry := ""
	for {
		n, err := body.Read(buf)
		if n > 0 {
			if tty {
				t := textCarry + js.ValidUTF8(buf[:n])
				cut := strings.LastIndexByte(t, '\n')
				if cut >= 0 {
					for _, l := range strings.Split(t[:cut], "\n") {
						emit(ParseTimestamp("stdout", strings.TrimSuffix(l, "\r")))
					}
					textCarry = t[cut+1:]
				} else {
					textCarry = t
				}
			} else {
				carry = append(carry, buf[:n]...)
				end := FrameEnd(carry)
				for _, l := range Demux(carry[:end], false) {
					emit(l)
				}
				carry = append([]byte(nil), carry[end:]...)
			}
		}
		if err != nil {
			return
		}
	}
}

// Stats is ContainerStats.
type Stats struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	CPUPerc       float64 `json:"cpu_perc"`
	MemUsedMB     float64 `json:"mem_used_mb"`
	MemLimitMB    float64 `json:"mem_limit_mb"`
	MemPerc       float64 `json:"mem_perc"`
	NetRxBps      float64 `json:"net_rx_bps"`
	NetTxBps      float64 `json:"net_tx_bps"`
	BlockReadBps  float64 `json:"block_read_bps"`
	BlockWriteBps float64 `json:"block_write_bps"`
	Pids          float64 `json:"pids"`
}

// RawStats is one stats read.
type RawStats struct {
	CPU struct {
		Usage struct {
			Total  float64   `json:"total_usage"`
			PerCPU []float64 `json:"percpu_usage"`
		} `json:"cpu_usage"`
		System *float64 `json:"system_cpu_usage"`
		Online *float64 `json:"online_cpus"`
	} `json:"cpu_stats"`
	PreCPU struct {
		Usage struct {
			Total float64 `json:"total_usage"`
		} `json:"cpu_usage"`
		System *float64 `json:"system_cpu_usage"`
	} `json:"precpu_stats"`
	Memory struct {
		Usage float64            `json:"usage"`
		Limit float64            `json:"limit"`
		Stats map[string]float64 `json:"stats"`
	} `json:"memory_stats"`
	Networks map[string]struct {
		Rx float64 `json:"rx_bytes"`
		Tx float64 `json:"tx_bytes"`
	} `json:"networks"`
	Blkio struct {
		Bytes []struct {
			Op    string  `json:"op"`
			Value float64 `json:"value"`
		} `json:"io_service_bytes_recursive"`
	} `json:"blkio_stats"`
	Pids struct {
		Current float64 `json:"current"`
	} `json:"pids_stats"`
}

type netSample struct{ t, rx, tx, br, bw float64 }

var lastNetMu sync.Mutex
var lastNet = map[string]netSample{}

var readOp = regexp.MustCompile(`(?i)read`)
var writeOp = regexp.MustCompile(`(?i)write`)

// ComputeStats works a stats read out (CPU from its deltas, rates from the previous read of the same container).
func ComputeStats(id, name string, s RawStats, now time.Time) Stats {
	cpuDelta := s.CPU.Usage.Total - s.PreCPU.Usage.Total
	sys := func(p *float64) float64 {
		if p == nil {
			return 0
		}
		return *p
	}
	sysDelta := sys(s.CPU.System) - sys(s.PreCPU.System)
	cpus := 1.0
	if s.CPU.Online != nil {
		cpus = *s.CPU.Online
	} else if s.CPU.Usage.PerCPU != nil {
		cpus = float64(len(s.CPU.Usage.PerCPU))
	}
	cpu := 0.0
	if sysDelta > 0 && cpuDelta > 0 {
		cpu = cpuDelta / sysDelta * cpus * 100
	}
	cache, ok := s.Memory.Stats["inactive_file"]
	if !ok {
		cache = s.Memory.Stats["cache"]
	}
	used := math.Max(0, s.Memory.Usage-cache)
	limit := s.Memory.Limit
	var rx, tx, br, bw float64
	for _, n := range s.Networks {
		rx += n.Rx
		tx += n.Tx
	}
	for _, b := range s.Blkio.Bytes {
		if readOp.MatchString(b.Op) {
			br += b.Value
		}
		if writeOp.MatchString(b.Op) {
			bw += b.Value
		}
	}
	t := float64(now.UnixMilli())
	lastNetMu.Lock()
	prev, had := lastNet[id]
	lastNet[id] = netSample{t, rx, tx, br, bw}
	lastNetMu.Unlock()
	dt := 0.0
	if had {
		dt = (t - prev.t) / 1000
	}
	rate := func(a, b float64) float64 {
		if had && dt > 0 {
			return math.Max(0, (a-b)/dt)
		}
		return 0
	}
	perc := 0.0
	if limit > 0 {
		perc = used / limit * 100
	}
	return Stats{ID: id, Name: name, CPUPerc: math.Round(cpu*100) / 100, MemUsedMB: used / 1048576, MemLimitMB: limit / 1048576, MemPerc: perc,
		NetRxBps: rate(rx, prev.rx), NetTxBps: rate(tx, prev.tx), BlockReadBps: rate(br, prev.br), BlockWriteBps: rate(bw, prev.bw), Pids: s.Pids.Current}
}

// ContainerStats reads the stats of the running containers (only those named, when names are given).
func (d *Client) ContainerStats(ctx context.Context, names []string) ([]Stats, error) {
	cs, err := d.List(ctx, false, nil)
	if err != nil {
		return nil, err
	}
	want := map[string]bool{}
	for _, n := range names {
		want[n] = true
	}
	var running []RawContainer
	for _, c := range cs {
		if len(names) == 0 || want[c.Name()] || want[c.ID] {
			running = append(running, c)
		}
	}
	out := make([]*Stats, len(running))
	var wg sync.WaitGroup
	for i, c := range running {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var s RawStats
			if d.JSON(ctx, Req{Path: "/containers/" + Esc(c.ID) + "/stats", Query: Q("stream", "false"), Kind: "container"}, &s) != nil {
				return
			}
			x := ComputeStats(c.ID, c.Name(), s, time.Now())
			out[i] = &x
		}()
	}
	wg.Wait()
	res := []Stats{}
	for _, s := range out {
		if s != nil {
			res = append(res, *s)
		}
	}
	return res, nil
}

// RepoTag splits a reference as dockerode's pull does: the repository, and its tag or digest (latest when none).
func RepoTag(ref string) (string, string) {
	if at := strings.IndexByte(ref, '@'); at >= 0 {
		return ref[:at], ref[at+1:]
	}
	colon := strings.LastIndexByte(ref, ':')
	if colon > strings.LastIndexByte(ref, '/') {
		return ref[:colon], ref[colon+1:]
	}
	return ref, "latest"
}

// Pull pulls an image, saying each step as a line ("<id>: <status>\n", "error: …\n"). A pull the engine reports an
// error in fails with that error.
func (d *Client) Pull(ctx context.Context, ref string, auth *Auth, onLine func(string)) error {
	repo, tag := RepoTag(ref)
	res, err := d.Do(ctx, Req{Method: "POST", Path: "/images/create", Query: Q("fromImage", repo, "tag", tag), Auth: auth, Kind: "image"})
	if err != nil {
		return err
	}
	return FollowProgress(res.Body, onLine)
}

// FollowProgress reads a progress stream (one JSON object a line) to its end.
func FollowProgress(body io.ReadCloser, onLine func(string)) error {
	defer body.Close()
	sc := bufio.NewScanner(body)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var failed error
	for sc.Scan() {
		line := strings.TrimSuffix(sc.Text(), "\r")
		if line == "" {
			continue
		}
		var e struct {
			Status   string `json:"status"`
			ID       string `json:"id"`
			Progress string `json:"progress"`
			Error    string `json:"error"`
		}
		if json.Unmarshal([]byte(line), &e) != nil {
			continue
		}
		if e.Error != "" {
			if onLine != nil {
				onLine("error: " + e.Error + "\n")
			}
			if failed == nil {
				failed = &EngineError{Status: 500, Message: e.Error, What: "server error"}
			}
		} else if e.Status != "" && e.Progress == "" && onLine != nil {
			id := ""
			if e.ID != "" {
				id = e.ID + ": "
			}
			onLine(id + e.Status + "\n")
		}
	}
	if err := sc.Err(); err != nil && failed == nil {
		return err
	}
	return failed
}

// HasImage says whether an image is on this host.
func (d *Client) HasImage(ctx context.Context, ref string) bool {
	return d.JSON(ctx, Req{Path: "/images/" + Esc(ref) + "/json", Kind: "image"}, nil) == nil
}

// EnsureImage pulls an image this host does not have.
func (d *Client) EnsureImage(ctx context.Context, ref string) error {
	if d.HasImage(ctx, ref) {
		return nil
	}
	return d.Pull(ctx, ref, nil, nil)
}

// Versions are the engine's and compose's, as system.info says them.
type Versions struct {
	Version string
	Compose string
}

var versionsMu sync.Mutex
var versions Versions

// Versions asks the engine once (and `docker compose version --short`), and keeps each answer for the agent's life. What
// did not answer is asked again: an agent often starts before Docker is ready.
func (d *Client) Versions(ctx context.Context) Versions {
	versionsMu.Lock()
	defer versionsMu.Unlock()
	if versions.Version == "" {
		var sv struct {
			Version string `json:"Version"`
		}
		if d.JSON(ctx, Req{Path: "/version", Timeout: 10 * time.Second}, &sv) == nil {
			versions.Version = sv.Version
		}
	}
	if versions.Compose == "" {
		cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(cctx, "docker", "compose", "version", "--short")
		cmd.Env = proc.CleanEnv()
		if out, err := cmd.Output(); err == nil {
			versions.Compose = strings.TrimSpace(string(out))
		}
	}
	return versions
}

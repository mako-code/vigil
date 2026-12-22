package text

import "strings"

// yamlPlace is a place in a YAML text: a key under the ones around it ("" for an item of a list).
type yamlPlace struct {
	up   *yamlPlace
	name string
	// uses are where else what stands here is used: the places of the aliases (`*name`) of its anchor
	uses []*yamlPlace
}

// composeRole is what compose does with a value by where it stands (as shared compose-places.ts has it): splits it into
// words (a command), or takes a list or a map there; other: it is used where it is no command as well.
type composeRole struct {
	command, other, list, mapping bool
}

const (
	listKeys = "cache_from cache_to cap_add cap_drop command configs device_cgroup_rules devices dns dns_opt dns_search entrypoint env_file expose external_links gpus group_add label_file links platforms ports post_start pre_stop profiles secrets security_opt tags tmpfs volumes volumes_from" +
		" healthcheck.test networks.*.aliases networks.*.link_local_ips deploy.placement.constraints deploy.placement.preferences deploy.resources.reservations.devices build.cache_from build.cache_to build.entitlements build.no_cache_filter build.platforms build.secrets build.tags develop.watch post_start.*.command post_start.*.environment pre_stop.*.command pre_stop.*.environment"
	mapKeys = "blkio_config build credential_spec deploy develop extends healthcheck logging networks.* provider storage_opt ulimits ulimits.* depends_on.* logging.options networks.*.driver_opts deploy.placement deploy.resources deploy.restart_policy deploy.rollback_config deploy.update_config deploy.resources.limits deploy.resources.reservations build.ulimits" +
		// lists whose items may be maps
		" ports. volumes. secrets. configs. env_file. post_start. pre_stop. build.secrets. develop.watch. deploy.placement.preferences."
	eitherKeys = "annotations depends_on environment extra_hosts labels models networks sysctls build.additional_contexts build.args build.extra_hosts build.labels build.ssh deploy.labels post_start.*.environment pre_stop.*.environment"
)

// takes is a list, a map, or either
type takes struct{ list, mapping bool }

// serviceKeys are the keys under a service; sharedKeys those under a network, a volume, a secret or a config of the file
var (
	serviceKeys = func() map[string]takes {
		m := map[string]takes{}
		for _, k := range strings.Fields(listKeys) {
			m[k] = takes{list: true}
		}
		for _, k := range strings.Fields(mapKeys) {
			m[k] = takes{mapping: true}
		}
		for _, k := range strings.Fields(eitherKeys) {
			m[k] = takes{true, true}
		}
		return m
	}()
	sharedKeys = map[string]takes{
		"": {mapping: true}, "driver_opts": {mapping: true}, "ipam": {mapping: true}, "ipam.config": {list: true},
		"ipam.options": {mapping: true}, "labels": {true, true},
	}
)

const (
	// deepest: names further down than this are nothing compose reads as a command, a list or a map
	deepest = 8
	// mostPlaces is how many places are looked at for one text: aliases of aliases could be more than anybody can count
	mostPlaces = 1_000_000
)

func takesAt(names []string) takes {
	if len(names) == 0 {
		return takes{}
	}
	keys := sharedKeys
	switch names[0] {
	case "services":
		keys = serviceKeys
	case "networks", "volumes", "secrets", "configs":
	default:
		return takes{}
	}
	last := names[len(names)-1]
	if len(names) <= 2 {
		return takes{mapping: last != ""}
	}
	rest := names[2:]
	if t, ok := keys[strings.Join(rest, ".")]; ok {
		return t
	}
	if len(rest) > 1 && last != "" {
		return keys[strings.Join(append([]string{rest[0], "*"}, rest[2:]...), ".")]
	}
	return takes{}
}

// isCommand is `services.<name>.command` (or `entrypoint`), and the command of a hook of the service.
func isCommand(names []string) bool {
	n := len(names)
	return n >= 3 && names[0] == "services" && (names[n-1] == "command" || names[n-1] == "entrypoint") &&
		(n == 3 || (n == 5 && (names[2] == "post_start" || names[2] == "pre_stop")))
}

// composeRoles tells the role of a place of one text: any, once the text's aliases are too many to follow.
func composeRoles() func(*yamlPlace) composeRole {
	left := mostPlaces
	return func(at *yamlPlace) composeRole {
		var role composeRole
		see := func(names []string) {
			if isCommand(names) {
				role.command = true
			} else if len(names) == 0 || !strings.HasPrefix(names[0], "x-") {
				role.other = true
			}
			t := takesAt(names)
			role.list, role.mapping = role.list || t.list, role.mapping || t.mapping
		}
		// every way from the top of the file down to from, and on through below
		var follow func(from *yamlPlace, below []string, hops int)
		follow = func(from *yamlPlace, below []string, hops int) {
			names := below
			for p := from; ; p = p.up {
				if left--; left < 0 {
					return
				}
				if p.up == nil {
					see(names)
					return
				}
				if hops < deepest {
					for _, use := range p.uses {
						follow(use, names, hops+1)
					}
				}
				if len(names) == deepest {
					role.other = true
					return
				}
				names = append([]string{p.name}, names...)
			}
		}
		follow(at, nil, 0)
		if left < 0 {
			return composeRole{command: true, other: true}
		}
		return role
	}
}

// flowCollection is whether a text is a whole YAML list (`[a, b]`) or map (`{a: b}`) on one line, its brackets and
// quotes all closed.
func flowCollection(v string) (list, mapping bool) {
	if v == "" || (v[0] != '[' && v[0] != '{') {
		return false, false
	}
	var open []byte
	// where a value may begin: a quote there opens one
	fresh := false
	blank := func(i int) bool { return i >= 0 && i < len(v) && (v[i] == ' ' || v[i] == '\t') }
	for i := 0; i < len(v); i++ {
		c := v[i]
		switch {
		case c == '[' || c == '{':
			if len(open) == 100 {
				return false, false
			}
			open = append(open, c+2) // `]` and `}` stand two after what they close
			fresh = true
		case c == ']' || c == '}':
			if open[len(open)-1] != c {
				return false, false
			}
			open = open[:len(open)-1]
			if len(open) == 0 {
				whole := i == len(v)-1
				return whole && c == ']', whole && c == '}'
			}
			fresh = false
		case fresh && (c == '"' || c == '\''):
			for i++; i < len(v); i++ {
				if c == '"' && v[i] == '\\' {
					i++
				} else if v[i] == c {
					if c == '"' || i+1 >= len(v) || v[i+1] != c {
						break
					}
					i++
				}
			}
			fresh = false
		case c == '#' && blank(i-1):
			return false, false
		case c == ',':
			fresh = true
		case c == ':':
			fresh = blank(i+1) || v[i-1] == '"' || v[i-1] == '\''
		case !blank(i):
			fresh = false
		}
	}
	return false, false
}

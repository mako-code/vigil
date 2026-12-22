package compose

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/proc"
)

// an app's compose files and env files stay in its folder, and its project and services are names.
func TestArgs(t *testing.T) {
	dir := t.TempDir()
	other := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, ".env"), []byte("A=1"), 0o600)
	_ = os.Symlink(other, filepath.Join(dir, "other"))
	a, err := Args(Spec{Project: "app", Dir: dir, Files: []string{"compose.yaml"}, EnvFiles: []string{".env", "missing.env"}})
	if err != nil || strings.Join(a, " ") != "compose -p app -f compose.yaml --env-file .env" {
		t.Fatalf("%v %v", a, err)
	}
	for what, s := range map[string]Spec{
		"leaves":       {Project: "app", Dir: dir, Files: []string{"../x/compose.yaml"}},
		"env leaves":   {Project: "app", Dir: dir, EnvFiles: []string{"../other-app/.env"}},
		"through link": {Project: "app", Dir: dir, EnvFiles: []string{"other/.env"}},
		"a flag":       {Project: "--project-directory=/", Dir: dir},
		"a service":    {Project: "app", Dir: dir, Services: []string{"-d"}},
	} {
		if _, err := Args(s); err == nil {
			t.Errorf("%s was taken", what)
		}
	}
	l := Run(Spec{Project: "-x", Dir: dir}, []string{"up"}, "Compose up", Ctx{}, nil, nil)
	if l.Success || !strings.Contains(l.Stderr, `"-x" is not a compose project name`) {
		t.Fatalf("%+v", l)
	}
}

func TestPullAndConfig(t *testing.T) {
	if strings.Join(PullArgs([]string{"web"}, "missing"), " ") != "pull --policy missing web" || strings.Join(PullArgs(nil, "always"), " ") != "pull" {
		t.Fatal("pull args")
	}
	if !LeaseLost(proc.Log{Stderr: "unable to lease content: lease does not exist"}) || LeaseLost(proc.Log{Success: true, Stderr: "lease does not exist"}) || LeaseLost(proc.Log{Stderr: "manifest unknown"}) {
		t.Fatal("lease")
	}
	s, err := ParseConfig(`{"name":"shop","services":{"web":{"image":"nginx"},"db":{"container_name":"db1","image":"postgres"},"job":{}}}`, "x")
	if err != nil || len(s) != 3 || s[0] != (Service{"web", "shop-web-1", "nginx"}) || s[1] != (Service{"db", "db1", "postgres"}) || s[2].Image != "" {
		t.Fatalf("%+v %v", s, err)
	}
}

func FuzzParseConfig(f *testing.F) {
	f.Add(`{"name":"a","services":{"b":{"image":"c"}}}`)
	f.Add(`{"services":[]}`)
	f.Fuzz(func(t *testing.T, s string) { _, _ = ParseConfig(s, "p") })
}

// a wrapper's secrets are the environment of the wrapped process: the value is what the wrapper reads,
// whatever is in it, and it is neither on the process's command line nor in the step's command as logged.
func TestAWrappersSecretsAreItsEnvironment(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "compose.yaml"), []byte("services: {}\n"), 0o600)
	ran := filepath.Join(dir, "RAN")
	value := "x'; touch " + ran + "; $(touch " + ran + ") `touch " + ran + "`\n\"two\"  spaces"
	s := Spec{
		Project:    "app",
		Dir:        dir,
		Files:      []string{"compose.yaml"},
		Wrapper:    `printf %s "${VIGIL_SECRET_W}" > got; ps -o args= -p $$ > argv; : [[COMPOSE_COMMAND]]`,
		WrapperEnv: map[string]string{"VIGIL_SECRET_W": value},
		Redact:     []string{value},
	}
	l := Run(s, []string{"config"}, "Compose config", Ctx{}, map[string]string{"DOCKER_CONFIG": "/nowhere"}, nil)
	if !l.Success {
		t.Fatalf("%+v", l)
	}
	got, _ := os.ReadFile(filepath.Join(dir, "got"))
	if string(got) != value {
		t.Errorf("the wrapper read %q", got)
	}
	if _, err := os.Stat(ran); err == nil {
		t.Fatal("the value ran as code")
	}
	argv, _ := os.ReadFile(filepath.Join(dir, "argv"))
	if len(argv) == 0 || strings.Contains(string(argv), "touch") || !strings.Contains(string(argv), "${VIGIL_SECRET_W}") {
		t.Errorf("the process's command line: %q", argv)
	}
	if strings.Contains(l.Command, "touch") || !strings.Contains(l.Command, "${VIGIL_SECRET_W}") {
		t.Errorf("the step's command: %q", l.Command)
	}
	// a subcommand the wrapper does not wrap gets none of it
	s.WrapperInclude = []string{"up"}
	s.Wrapper = `env > env-seen; : [[COMPOSE_COMMAND]]`
	_ = Run(s, []string{"version"}, "Compose version", Ctx{}, nil, nil)
	if _, err := os.Stat(filepath.Join(dir, "env-seen")); err == nil {
		t.Error("the wrapper ran for a subcommand it does not wrap")
	}
}

// what a caller typed (a one-off command, a service's name) stays one argument of compose however the wrapper quotes
// the place compose goes: inside the wrapper's own quotes it once ran on the host.
func TestAWrappersQuotesNeverRunTheCallersText(t *testing.T) {
	bin := t.TempDir()
	stub := "#!/bin/sh\nfor a; do printf '%s\\n' \"$a\" >> \"$OUT\"; done\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}
	// as sops exec-env does: its last argument is a line for a shell
	if err := os.WriteFile(filepath.Join(bin, "with-env"), []byte("#!/bin/sh\nexec sh -c \"$1\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, wrapper := range map[string]string{
		"single quotes": "with-env '[[COMPOSE_COMMAND]]'",
		"double quotes": `with-env "[[COMPOSE_COMMAND]]"`,
		"no quotes":     "env A=1 [[COMPOSE_COMMAND]]",
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			ran, out := filepath.Join(dir, "RAN"), filepath.Join(dir, "out")
			typed := "x; touch " + ran + "; $(touch " + ran + ") `touch " + ran + "` \"two\" 'one' #"
			s := Spec{Project: "app", Dir: dir, Wrapper: wrapper}
			l := Run(s, []string{"run", "--rm", "web", "sh", "-c", typed}, "Run service", Ctx{}, map[string]string{"PATH": bin + ":" + os.Getenv("PATH"), "OUT": out}, nil)
			if !l.Success {
				t.Fatalf("%+v", l)
			}
			if _, err := os.Stat(ran); err == nil {
				t.Fatal("the caller's text ran on the host")
			}
			got, _ := os.ReadFile(out)
			if !strings.HasSuffix(string(got), "\nsh\n-c\n"+typed+"\n") {
				t.Errorf("docker was given %q", got)
			}
			if !strings.Contains(l.Command, "docker compose") {
				t.Errorf("the log does not say what ran: %q", l.Command)
			}
		})
	}
}

// what a wrapper writes after the place compose goes are compose's last arguments, and another user may run it.
func TestAWrapperAddsArgumentsAndMayChangeUser(t *testing.T) {
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte("#!/bin/sh\nprintf '%s ' \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{"PATH": bin + ":" + os.Getenv("PATH")}
	s := Spec{Project: "app", Dir: t.TempDir(), Wrapper: "[[COMPOSE_COMMAND]] --dry-run"}
	if l := Run(s, []string{"up", "-d"}, "Compose up", Ctx{}, env, nil); !strings.HasSuffix(l.Stdout, "up -d --dry-run ") {
		t.Errorf("docker was given %q", l.Stdout)
	}
	s.Wrapper = `f="[[COMPOSE_COMMAND]]"; f="${f#sh }"; ls -ld "$f" "$(dirname "$f")"`
	l := Run(s, []string{"up"}, "Compose up", Ctx{}, env, nil)
	for _, line := range strings.Split(strings.TrimSpace(l.Stdout), "\n") {
		if len(line) < 10 || line[7] != 'r' || line[9] != 'x' {
			t.Errorf("another user cannot run it: %s", line)
		}
	}
}

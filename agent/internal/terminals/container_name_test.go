package terminals

import (
	"strings"
	"testing"
)

func TestContainerIsAName(t *testing.T) {
	t.Run("a terminal's container is a name, never an option of docker exec", func(t *testing.T) {
		ts := New(Settings{Docker: true, DefaultCommand: "sh"})
		defer ts.DeleteAll()
		for _, c := range []string{"--env-file=/etc/hosts", "-u=0", "a b", "a\nb"} {
			_, err := ts.Create(Spec{Name: "p26", Kind: "container", Container: c, Command: "sh"})
			if err == nil || !strings.Contains(err.Error(), "ot a container name") {
				t.Errorf("%q: not refused: %v", c, err)
			}
			if _, err := ts.Exec(nil, c, "", 80, 24, true, false); err == nil || !strings.Contains(err.Error(), "ot a container name") {
				t.Errorf("attach %q: not refused: %v", c, err)
			}
		}
	})
}

package build

import (
	"context"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/paths"
)

func TestTagsAreNames(t *testing.T) {
	t.Run("a build's tag is an image name, never an option of docker push", func(t *testing.T) {
		root := t.TempDir()
		g := &paths.Guard{Root: root, Keys: root + "/keys"}
		for _, tag := range []string{"--all-tags", "-q", "a b"} {
			_, err := Run(context.Background(), g, Spec{Dir: "b", Tags: []string{tag}, Push: true}, func(any) {})
			if err == nil || !strings.Contains(err.Error(), "is not an image tag") {
				t.Errorf("%q: not refused: %v", tag, err)
			}
		}
	})
}

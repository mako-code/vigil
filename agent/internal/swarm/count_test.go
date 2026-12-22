package swarm

import "testing"

// What a service wants is Docker's own count; an engine that gives none is counted as the docker CLI did: the tasks the
// swarm made for it, not one for every node.
func TestServiceCounts(t *testing.T) {
	task := func(state, desired string) M {
		return M{"ServiceID": "s", "DesiredState": desired, "Status": M{"State": state}}
	}
	tasks := []M{task("running", "running"), task("shutdown", "shutdown"), task("failed", "shutdown"), {"ServiceID": "other", "DesiredState": "running", "Status": M{"State": "running"}}}
	service := func(mode M, status any) M {
		x := M{"ID": "s", "Spec": M{"Name": "n", "Mode": mode}}
		if status != nil {
			x["ServiceStatus"] = status
		}
		return x
	}
	for _, c := range []struct {
		what           string
		service        M
		tasks          []M
		running, wants float64
	}{
		{"global on no node, counted by Docker", service(M{"Global": M{}}, M{"RunningTasks": 0.0, "DesiredTasks": 0.0}), nil, 0, 0},
		{"global, an engine that gives no count", service(M{"Global": M{}}, nil), tasks, 1, 1},
		{"global on no node, an engine that gives no count", service(M{"Global": M{}}, nil), nil, 0, 0},
		{"replicated, some missing", service(M{"Replicated": M{"Replicas": 3.0}}, M{"RunningTasks": 1.0, "DesiredTasks": 3.0}), tasks, 1, 3},
	} {
		s := MapService(c.service, c.tasks)
		if float64(s.ReplicasRunning) != c.running || s.ReplicasDesired != c.wants {
			t.Errorf("%s: %d of %v", c.what, s.ReplicasRunning, s.ReplicasDesired)
		}
	}
	if a, b := copyBase("n-name"), copyBase("x123456789012345678901234567890123456789012345678901234567890123"); a != "n-name" || len(b)+len(copyMark)+len(stamp()) > 64 || !isCopyOf(b+copyMark+"abc", "x123456789012345678901234567890123456789012345678901234567890123") || isCopyOf("other"+copyMark+"abc", "n-name") {
		t.Error(a, b)
	}
}

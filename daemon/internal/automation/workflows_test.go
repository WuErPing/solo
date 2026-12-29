package automation

import (
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestWorkflowResumesAndJoinsExactRuns(t *testing.T) {
	home := t.TempDir()
	cfg := Policy{Workflows: map[string]map[string][]string{"publish": {
		"idea:a": {}, "schedule:b": {"idea:a"}, "loop:c": {"idea:a"}, "idea:d": {"loop:c", "schedule:b"},
	}}}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	started := map[string]string{}
	state := map[string]string{}
	var rows []protocol.TaskSummary
	for _, k := range []struct{ kind, id string }{{"idea", "a"}, {"schedule", "b"}, {"loop", "c"}, {"idea", "d"}} {
		rows = append(rows, protocol.TaskSummary{Source: k.kind, ID: k.id, Revision: "1", RunNow: true})
	}
	open := func() *Workflows {
		f, err := OpenWorkflows(home, cfg, func(key, revision, id string) error {
			if started[key] != "" || revision != "1" {
				t.Fatal("replayed or changed", key)
			}
			started[key] = id
			state[id] = "running"
			return nil
		}, func(_, id string) string { return state[id] })
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	f := open()
	if err := f.Start("publish", "", rows); err != nil {
		t.Fatal(err)
	}
	step := func(n int) {
		if err := f.Reconcile(); err != nil || len(started) != n {
			t.Fatalf("got %v, want %d, %v", started, n, err)
		}
	}
	step(1)
	state[started["idea:a"]] = "succeeded"
	f = open()
	step(3)
	state[started["loop:c"]] = "succeeded"
	step(3)
	state[started["schedule:b"]] = "succeeded"
	step(4)
	state[started["idea:d"]] = "failed"
	step(4)
	if f.List()[0].Status != "failed" {
		t.Fatal(f.List())
	}
	if err := f.Start("publish", "", rows); err == nil {
		t.Fatal("stale command replayed")
	}
}

func TestWorkflowWriteFailureAndRemovedPolicy(t *testing.T) {
	home := t.TempDir()
	cfg := Policy{Workflows: map[string]map[string][]string{"test": {"idea:a": {}, "idea:b": {"idea:a"}}}}
	count := 0
	launch := func(_, _, _ string) error { count++; return nil }
	status := func(_, _ string) string { return "succeeded" }
	f, err := OpenWorkflows(home, cfg, launch, status)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Start("test", "", []protocol.TaskSummary{{Source: "idea", ID: "a", Revision: "1", RunNow: true}, {Source: "idea", ID: "b", Revision: "1", RunNow: true}}); err != nil {
		t.Fatal(err)
	}
	if err = f.Reconcile(); err != nil {
		t.Fatal(err)
	}
	f.path += "/broken"
	if err = f.Reconcile(); err == nil || f.runs["test"].Nodes["idea:a"].Status != "running" || count != 1 {
		t.Fatal("published an uncommitted transition")
	}
	if _, err = OpenWorkflows(home, Policy{}, launch, status); err != nil {
		t.Fatal(err)
	}
	f, err = OpenWorkflows(home, cfg, launch, status)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Reconcile(); err != nil || count != 1 || f.List()[0].Status != "failed" {
		t.Fatal("restarted disabled workflow")
	}
}

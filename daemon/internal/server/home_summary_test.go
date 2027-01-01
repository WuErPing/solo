package server

import (
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestHomeSummary(t *testing.T) {
	rows := []protocol.TaskSummary{
		{Status: "running", LastStatus: "failed"},
		{Status: "queued", LastStatus: "failed", ID: "1", Summary: "private"},
		{Status: "waiting", Activity: &protocol.TaskActivity{Warning: "stalled", Events: []protocol.TaskEvent{{}}}},
		{Status: "interrupted"}, {Status: "done"},
	}
	var out protocol.IdeasResponsePayload
	homeSummary(rows, &out)
	if out.PendingCount == nil || *out.PendingCount != 3 || len(out.Tasks) != 3 || out.Tasks[0].ID != "1" || out.Tasks[0].Summary != "" || out.Scheduler != nil || len(out.Tasks[1].Activity.Events) != 0 {
		t.Fatalf("unexpected summary %+v", out)
	}
	if len(rows[2].Activity.Events) != 1 {
		t.Fatal("mutated shared state")
	}
}

func TestHomeCacheReusesOnlyCurrentRevision(t *testing.T) {
	var cache homeCache
	changed := make(chan struct{})
	calls := 0
	load := func() ([]protocol.TaskSummary, error) {
		calls++
		return []protocol.TaskSummary{{Status: "waiting"}}, nil
	}
	for i := 0; i < 3; i++ {
		var out protocol.IdeasResponsePayload
		if i == 2 {
			close(changed)
			changed = make(chan struct{})
		}
		if err := cache.read(changed, &out, load); err != nil || out.PendingCount == nil || *out.PendingCount != 1 {
			t.Fatal(err)
		}
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}

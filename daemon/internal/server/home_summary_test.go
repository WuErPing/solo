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

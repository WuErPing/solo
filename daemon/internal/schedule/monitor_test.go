package schedule

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestOverviewWorkerWarningAndTimeline(t *testing.T) {
	home := t.TempDir()
	st := NewStore(WithDataPath(filepath.Join(home, "schedules.json")))
	j := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 60000})
	token := uuid.NewString()
	ago := stamp(time.Now().Add(-time.Hour))
	st.schedules[j.ID].Runs = []protocol.ScheduleRun{{WorkerID: token, StartedAt: ago, Status: "running"}}
	rows, _ := st.Overview(nil)
	if a := rows[0].Activity; a == nil || a.Warning == "" {
		t.Fatal("missing heartbeat", a)
	}
	a := protocol.TaskActivity{Phase: "verifying", HeartbeatAt: stamp(time.Now()), ProgressAt: ago}
	if err := automation.Save(filepath.Join(automation.WorkerDir(home, token), "activity.json"), a); err != nil {
		t.Fatal(err)
	}
	rows, _ = st.Overview(nil)
	if a := rows[0].Activity; a == nil || a.Phase != "verifying" || a.Warning == "" {
		t.Fatal("stale provider", a)
	}
}

func TestHomeRowsAgreeWithOverview(t *testing.T) {
	st := NewStore()
	st.Ideas.records["note"] = protocol.Idea{ID: "note"}
	st.Ideas.records["done"] = protocol.Idea{ID: "done", Runs: []protocol.IdeaRun{{Status: "failed", StartedAt: "now", Summary: "private"}}}
	st.schedules["sched"] = &protocol.StoredSchedule{ID: "sched", Status: "active", Prompt: "demo"}
	full, err := st.Overview(nil)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := st.HomeRows(nil)
	if err != nil || len(rows) != len(full) || len(rows) != 2 {
		t.Fatal(len(rows), err)
	}
	for i, row := range rows {
		expected := full[i]
		if row.Status != expected.Status || row.LastStatus != expected.LastStatus || row.LastAt != expected.LastAt || row.Summary != "" || row.ID != expected.ID {
			t.Fatalf("%+v vs %+v", row, expected)
		}
	}
}

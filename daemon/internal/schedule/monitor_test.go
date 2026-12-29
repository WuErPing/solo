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

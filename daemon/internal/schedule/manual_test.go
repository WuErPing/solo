package schedule

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

func TestManualPreservesCadenceAndFencesRetry(t *testing.T) {
	st := NewStore()
	p := planFor(t)
	p.Provider = "pi"
	p.Reserve = 0
	p.Repeat = "interval"
	p.IntervalMinutes = 60
	item := addIdea(t, st.Ideas, p)
	job, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "check", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}})
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := st.Overview(nil)
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		key := row.Source + ":" + row.ID
		id := uuid.NewString()
		if err := st.StartManual(key, row.Revision, id, true); err == nil {
			t.Fatal("retried without proof")
		}
		if err := st.StartManual(key, row.Revision, id, false); err != nil {
			t.Fatal(err)
		}
		if err := st.StartManual(key, row.Revision, uuid.NewString(), false); err == nil {
			t.Fatal("double launch")
		}
		if status := st.RunStatus(key, id); status != "running" {
			t.Fatal(status)
		}
		if err := st.Ideas.tick(t.Context(), &ideaRecorder{}, nil); err != nil {
			t.Fatal(err)
		}
		NewExecutor(st, &fakeRunner{}, time.Hour, testLogger).tick(t.Context())
		if status := st.RunStatus(key, id); status != "succeeded" {
			t.Fatal(key, status)
		}
	}
	if got := st.Ideas.records[item.ID]; got.Task.NextAt != item.Task.NextAt || got.Task.Manual != nil {
		t.Fatal(got)
	}
	if got := st.schedules[job.ID]; *got.NextRunAt != *job.NextRunAt || got.Manual != nil {
		t.Fatal(got)
	}
}

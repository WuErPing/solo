package schedule

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestManualPrecheckUsesClaimedRunID(t *testing.T) {
	st := NewStore()
	p := planFor(t)
	p.Provider, p.Reserve, p.Repeat, p.IntervalMinutes = "pi", 0, "interval", 60
	i := addIdea(t, st.Ideas, p)
	j, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "check", Cwd: &p.Cwd, Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}})
	if err != nil {
		t.Fatal(err)
	}
	v := automation.Verification{PreCheck: `printf '%s' "$SOLO_RUN_ID" > checked; exit 1`}
	st.Projects().Configure(automation.Policy{Verification: map[string]automation.Verification{"idea:" + i.ID: v, "schedule:" + j.ID: v}}, nil)
	rows, err := st.Overview(nil)
	if err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	agent := &fakeRunner{}
	for _, row := range rows {
		key, id := row.Source+":"+row.ID, uuid.NewString()
		if err := st.StartManual(key, row.Revision, id, false); err != nil {
			t.Fatal(err)
		}
		if err := st.Ideas.tick(t.Context(), agent, nil); err != nil {
			t.Fatal(err)
		}
		NewExecutor(st, agent, time.Hour, testLogger).tick(t.Context())
		data, err := os.ReadFile(filepath.Join(p.Cwd, "checked"))
		if err != nil || string(data) != id || agent.callCount() != 0 || st.RunStatus(key, id) != "failed" {
			t.Fatalf("%s precheck=%q err=%v calls=%d", key, data, err, agent.callCount())
		}
	}
	rows, err = st.Overview(nil)
	if err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	for _, row := range rows {
		if !row.RetrySafe || row.FailureCode != "VERIFICATION_FAILED" {
			t.Fatalf("incorrect retry affordance %+v", row)
		}
	}
}

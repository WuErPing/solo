package schedule

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type cancellingProject struct {
	fakeRunner
	cancel context.CancelFunc
}

func (r *cancellingProject) ProjectDir(protocol.StoredSchedule) string {
	r.cancel()
	return "."
}

func TestShutdownDuringProjectLookupDoesNotClaim(t *testing.T) {
	st := NewStore()
	job := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 60000})
	makeScheduleDue(st.schedules[job.ID])
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r := &cancellingProject{cancel: cancel}
	NewExecutor(st, r, time.Hour, testLogger).tick(ctx)
	if r.callCount() != 0 || len(st.DueSchedules(time.Now())) != 1 {
		t.Fatal("claimed during shutdown")
	}
}

func TestMissedSlotsAcrossCadences(t *testing.T) {
	now := moment("2027-01-11T12:00:00Z") // Monday
	for _, tc := range []struct{ repeat, first, want string }{
		{"daily", "2027-01-01", "2027-01-11"},
		{"weekly", "2027-01-01", "2027-01-08"},
		{"weekdays", "2027-01-01", "2027-01-11"},
		{"cron", "2027-01-01", "2027-01-08"},
		{"interval", "2027-01-01", "2027-01-11"},
		{"once", "2027-01-01", "2027-01-01"},
		{"now", "2027-01-01", "2027-01-01"},
	} {
		t.Run(tc.repeat, func(t *testing.T) {
			p := protocol.IdeaPlan{Provider: "kimi", Cwd: t.TempDir(), Start: "01:00", End: "03:00", Zone: "UTC", Repeat: tc.repeat, Date: tc.first, Cron: "0 1 * * 5", IntervalMinutes: 1440, CatchUp: new(true)}
			if err := validatePlan(p); err != nil {
				t.Fatal(err)
			}
			at, end, err := currentSlot(protocol.IdeaTask{Plan: p, NextAt: tc.first + "T01:00:00Z"}, now)
			if err != nil || stamp(at) != tc.want+"T01:00:00Z" || (!end.IsZero() && !now.Before(end)) {
				t.Fatalf("got %v to %v, %v", at, end, err)
			}
		})
	}
}

func TestLegacyRestartPreservesMissedSlot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "schedules.json")
	st := NewStore(WithDataPath(path))
	for _, c := range []protocol.ScheduleCadence{{Type: "every", EveryMs: 3600000}, {Type: "cron", Expression: "0 1 * * *"}} {
		i := makeSchedule(st, c)
		makeScheduleDue(st.schedules[i.ID])
	}
	if err := st.saveLocked(); err != nil {
		t.Fatal(err)
	}
	st = NewStore(WithDataPath(path))
	if len(st.DueSchedules(time.Now())) != 2 {
		t.Fatal("restart skipped pending work")
	}
	r := &fakeRunner{}
	ex := NewExecutor(st, r, time.Hour, testLogger)
	ex.tick(t.Context())
	ex.tick(t.Context())
	if r.callCount() != 2 {
		t.Fatal("missed or repeated legacy dispatch")
	}
}

func TestLegacyDispatchIndependentProjects(t *testing.T) {
	st := NewStore()
	for range 2 {
		job, _ := st.Create(protocol.ScheduleCreateRequest{Prompt: "work", Cwd: new(t.TempDir()), Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "kimi"}, Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}})
		makeScheduleDue(st.schedules[job.ID])
	}
	ctx, cancel := context.WithCancel(t.Context())
	started := make(chan struct{}, 2)
	runner := scheduleRunFunc(func(protocol.StoredSchedule) RunResult { started <- struct{}{}; <-ctx.Done(); return RunResult{} })
	ex := NewExecutor(st, runner, 10*time.Millisecond, testLogger)
	ex.Start(ctx)
	defer func() { cancel(); ex.Wait() }()
	for range 2 {
		select {
		case <-started:
		case <-time.After(time.Second):
			t.Fatal("one job blocked another")
		}
	}
}

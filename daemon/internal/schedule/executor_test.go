package schedule

import (
	"context"
	"log/slog"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

var testLogger = slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))

// makeScheduleDue sets a schedule's NextRunAt to the past so the executor sees
// it as due immediately, removing the need for wall-clock sleeps before Start.
func makeScheduleDue(sched *protocol.StoredSchedule) {
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	sched.NextRunAt = &past
}

type fakeRunner struct {
	mu      sync.Mutex
	calls   []protocol.StoredSchedule
	results map[string]RunResult
}

func (r *fakeRunner) Run(sched protocol.StoredSchedule) RunResult {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, sched)
	if result, ok := r.results[sched.ID]; ok {
		return result
	}
	return RunResult{}
}

func (r *fakeRunner) callCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.calls)
}

func TestExecutor_RunsDueSchedules(t *testing.T) {
	store := NewStore()
	sched, _ := store.Create(protocol.ScheduleCreateRequest{
		Prompt:  "test prompt",
		Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1},
		Target:  protocol.ScheduleTarget{Type: "agent", AgentID: "a"},
	})
	makeScheduleDue(store.schedules[sched.ID])

	runner := &fakeRunner{}
	executor := NewExecutor(store, runner, 10*time.Millisecond, testLogger)

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()

	executor.Start(ctx)
	<-ctx.Done()
	executor.Wait()

	if runner.callCount() == 0 {
		t.Fatal("expected runner to be called at least once")
	}

	updated, ok := store.Get(sched.ID)
	if !ok {
		t.Fatal("schedule not found")
	}
	if len(updated.Runs) == 0 {
		t.Fatal("expected at least 1 run recorded")
	}
	if updated.Runs[0].Status != "succeeded" {
		t.Errorf("run status: got %q, want %q", updated.Runs[0].Status, "succeeded")
	}
}

func TestExecutor_RecordsFailure(t *testing.T) {
	store := NewStore()
	sched, _ := store.Create(protocol.ScheduleCreateRequest{
		Prompt:  "test prompt",
		Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1},
		Target:  protocol.ScheduleTarget{Type: "agent", AgentID: "a"},
	})
	makeScheduleDue(store.schedules[sched.ID])

	errMsg := "agent crashed"
	runner := &fakeRunner{
		results: map[string]RunResult{
			sched.ID: {Error: &errMsg},
		},
	}
	executor := NewExecutor(store, runner, 10*time.Millisecond, testLogger)

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	executor.Start(ctx)
	<-ctx.Done()
	executor.Wait()

	updated, _ := store.Get(sched.ID)
	if len(updated.Runs) == 0 {
		t.Fatal("expected run to be recorded")
	}
	if updated.Runs[0].Status != "failed" {
		t.Errorf("run status: got %q, want %q", updated.Runs[0].Status, "failed")
	}
	if updated.Runs[0].Error == nil || *updated.Runs[0].Error != errMsg {
		t.Errorf("run error mismatch")
	}
}

func TestExecutor_StopsOnContextCancel(_ *testing.T) {
	store := NewStore()
	runner := &fakeRunner{}
	executor := NewExecutor(store, runner, 10*time.Millisecond, testLogger)

	ctx, cancel := context.WithCancel(context.Background())
	executor.Start(ctx)

	// Yield briefly so the executor goroutine starts, then cancel.
	time.Sleep(time.Millisecond)
	cancel()
	executor.Wait()
}

func TestExecutor_SkipsNoDueSchedules(t *testing.T) {
	store := NewStore()
	store.Create(protocol.ScheduleCreateRequest{
		Prompt:  "test",
		Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000},
		Target:  protocol.ScheduleTarget{Type: "agent", AgentID: "a"},
	})

	runner := &fakeRunner{}
	executor := NewExecutor(store, runner, 10*time.Millisecond, testLogger)

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	executor.Start(ctx)
	<-ctx.Done()
	executor.Wait()

	if runner.callCount() != 0 {
		t.Errorf("expected runner not to be called, got %d calls", runner.callCount())
	}
}

func TestExecutor_RespectsMaxRuns(t *testing.T) {
	store := NewStore()
	maxRuns := 1
	sched, _ := store.Create(protocol.ScheduleCreateRequest{
		Prompt:  "test",
		Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1},
		Target:  protocol.ScheduleTarget{Type: "agent", AgentID: "a"},
		MaxRuns: &maxRuns,
	})
	makeScheduleDue(store.schedules[sched.ID])

	runner := &fakeRunner{}
	executor := NewExecutor(store, runner, 10*time.Millisecond, testLogger)

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()

	executor.Start(ctx)
	<-ctx.Done()
	executor.Wait()

	updated, _ := store.Get(sched.ID)
	if updated.Status != "completed" {
		t.Errorf("status: got %q, want %q", updated.Status, "completed")
	}
	if len(updated.Runs) != 1 {
		t.Errorf("expected exactly 1 run, got %d", len(updated.Runs))
	}
}

type scheduleRunFunc func(protocol.StoredSchedule) RunResult

func (f scheduleRunFunc) Run(s protocol.StoredSchedule) RunResult { return f(s) }

func TestExecutorRechecksDueBatchBeforeEachRun(t *testing.T) {
	for _, op := range []string{"pause", "delete", "reschedule"} {
		t.Run(op, func(t *testing.T) {
			st := NewStore()
			cadence := protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}
			target := protocol.ScheduleTarget{Type: "agent", AgentID: "placeholder"}
			for range 2 {
				rec, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "old", Cadence: cadence, Target: target})
				if err != nil {
					t.Fatal(err)
				}
				past := time.Now().Add(-time.Minute).Format(time.RFC3339)
				st.schedules[rec.ID].NextRunAt = &past
			}
			calls := 0
			runner := scheduleRunFunc(func(job protocol.StoredSchedule) RunResult {
				calls++
				if calls > 1 {
					t.Errorf("%s already completed but second task still ran with prompt %q", op, job.Prompt)
					return RunResult{}
				}
				for _, item := range st.List() {
					if item.ID == job.ID {
						continue
					}
					var err error
					switch op {
					case "pause":
						_, err = st.Pause(item.ID)
					case "delete":
						err = st.Delete(item.ID)
					case "reschedule":
						_, err = st.Update(protocol.ScheduleUpdateRequest{ScheduleID: item.ID, Prompt: "new", Cadence: cadence, Target: target})
					}
					if err != nil {
						t.Fatal(err)
					}
				}
				return RunResult{}
			})
			NewExecutor(st, runner, time.Minute, testLogger).tick(t.Context())
			if calls != 1 {
				t.Errorf("jobs run=%d want 1", calls)
			}
		})
	}
}

func TestRunningScheduleKeepsNewPlan(t *testing.T) {
	st := NewStore()
	job := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 3600000})
	makeScheduleDue(st.schedules[job.ID])
	slot := *st.schedules[job.ID].NextRunAt
	runner := scheduleRunFunc(func(s protocol.StoredSchedule) RunResult {
		_, err := st.Update(protocol.ScheduleUpdateRequest{ScheduleID: s.ID, Prompt: "new", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 7200000}, Target: s.Target})
		if err != nil {
			t.Fatal(err)
		}
		return RunResult{}
	})
	NewExecutor(st, runner, time.Minute, testLogger).tick(t.Context())
	got, _ := st.Get(job.ID)
	if got.Prompt != "new" || len(got.Runs) != 1 || got.Runs[0].ScheduledFor != slot {
		t.Fatalf("wrong run attribution: %+v", got)
	}
}

func (e *Executor) tick(ctx context.Context) {
	e.dispatchSchedules(ctx, e.runSchedule)
}

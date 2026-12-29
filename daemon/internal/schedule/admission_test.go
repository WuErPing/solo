package schedule

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestProviderBudgetSharedByIdeaAndLegacy(t *testing.T) {
	st := NewStore()
	if err := st.ConfigureScheduler(automation.Policy{Providers: map[string]int{"codex": 1}}, nil); err != nil {
		t.Fatal(err)
	}
	p := planFor(t)
	p.Provider = "codex"
	p.Repeat = "now"
	addIdea(t, st.Ideas, p)
	var run func() error
	err := st.Ideas.dispatch(t.Context(), &ideaRecorder{}, ideaUsage, func(fn func() error) { run = fn })
	if err != nil || run == nil {
		t.Fatal("idea not started", err)
	}
	legacy, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "another", Cwd: new(t.TempDir()), Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "codex"}, Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 60000}})
	if err != nil {
		t.Fatal(err)
	}
	makeScheduleDue(st.schedules[legacy.ID])
	r := &fakeRunner{}
	ex := NewExecutor(st, r, time.Minute, testLogger)
	ex.tick(t.Context())
	if r.callCount() != 0 {
		t.Fatal("exceeded shared provider limit")
	}
	if err = run(); err != nil {
		t.Fatal(err)
	}
	ex.tick(t.Context())
	if r.callCount() != 1 {
		t.Fatal("stuck after release")
	}
}

func TestDependentIdeas(t *testing.T) {
	st := NewStore()
	if err := st.ConfigureScheduler(automation.Policy{}, nil); err != nil {
		t.Fatal(err)
	}
	p := planFor(t)
	p.Provider = "pi"
	p.Reserve = 0
	p.Repeat = "now"
	first := addIdea(t, st.Ideas, p)
	p.DependsOn = []string{"idea:" + first.ID}
	p.Priority = 1
	items, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", Prompt: "after", Title: "after", Plan: &p})
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range items {
		if i.ID != first.ID {
			p.DependsOn = []string{"idea:" + i.ID}
		}
	}
	if _, err = st.Ideas.Apply(protocol.IdeasRequest{Action: "plan", ID: first.ID, Version: first.Version, Plan: &p}); err == nil {
		t.Fatal("accepted cycle")
	}
	r := &ideaRecorder{}
	for range 2 {
		if err = st.Ideas.tick(t.Context(), r, nil); err != nil {
			t.Fatal(err)
		}
	}
	if len(r.jobs) != 2 || r.jobs[1].Prompt != "after" {
		t.Fatal("dependency order", r.jobs)
	}
}

func TestPrerequisiteRecheckedAfterQuota(t *testing.T) {
	st := NewStore()
	if err := st.ConfigureScheduler(automation.Policy{}, nil); err != nil {
		t.Fatal(err)
	}
	p := planFor(t)
	p.Repeat = "now"
	first := addIdea(t, st.Ideas, p)
	r := &ideaRecorder{}
	if err := st.Ideas.tick(t.Context(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	first = saveIdea(t, st.Ideas, protocol.IdeasRequest{Action: "list"})
	p.DependsOn = []string{"idea:" + first.ID}
	if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", Plan: &p, Title: "dependent", Prompt: "after"}); err != nil {
		t.Fatal(err)
	}
	slow := func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "delete", ID: first.ID, Version: first.Version}); err != nil {
			t.Fatal(err)
		}
		return ideaUsage(ctx, interactive)
	}
	if err := st.Ideas.tick(t.Context(), r, slow); err != nil || len(r.jobs) != 1 {
		t.Fatal("ran after dependency removed", err, r.jobs)
	}
}

func TestRestoredScheduleUsesClaimedProvider(t *testing.T) {
	if !WorkerSupported {
		t.Skip()
	}
	path := filepath.Join(t.TempDir(), "schedules.json")
	st := NewStore(WithDataPath(path))
	job := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 600000})
	job.Target = protocol.ScheduleTarget{Type: "provider", ProviderID: "kimi"}
	st.schedules[job.ID].Target = job.Target
	if ok, err := st.claimSchedule(*job, uuid.NewString(), "."); !ok || err != nil {
		t.Fatal(err)
	}
	if _, err := st.Update(protocol.ScheduleUpdateRequest{ScheduleID: job.ID, Prompt: "new", Cadence: job.Cadence, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}}); err != nil {
		t.Fatal(err)
	}
	st = NewStore(WithDataPath(path))
	st.Projects().Configure(automation.Policy{Providers: map[string]int{"kimi": 1}}, nil)
	if _, ok := st.Projects().Admit("idea:other", t.TempDir(), []string{"kimi"}, 0); ok {
		t.Fatal("restored the next provider instead of the running one")
	}
}

func TestDuePredecessorCannotReuseYesterdaySuccess(t *testing.T) {
	st := NewStore()
	if err := st.ConfigureScheduler(automation.Policy{}, nil); err != nil {
		t.Fatal(err)
	}
	first := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 60000})
	if _, err := st.RecordRun(first.ID, RunResult{Output: new("ok")}); err != nil {
		t.Fatal(err)
	}
	refs := []string{"schedule:" + first.ID}
	if !st.Projects().Ready("idea:x", refs) {
		t.Fatal("completed prerequisite was ignored")
	}
	if _, err := st.Pause(first.ID); err != nil {
		t.Fatal(err)
	}
	if st.Projects().Ready("idea:x", refs) {
		t.Fatal("paused prerequisite")
	}
	if _, err := st.Resume(first.ID); err != nil {
		t.Fatal(err)
	}
	makeScheduleDue(st.schedules[first.ID])
	if st.Projects().Ready("idea:x", refs) {
		t.Fatal("ran before current prerequisite")
	}
}

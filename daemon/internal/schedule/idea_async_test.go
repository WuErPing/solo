package schedule

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestIdeaStopWhileStorageUnavailable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	s := newIdeas(path, time.Now)
	p := planFor(t)
	p.Repeat = "now"
	i := addIdea(t, s, p)
	at, end, err := currentSlot(*i.Task, s.now())
	if err != nil {
		t.Fatal(err)
	}
	if job, err := s.claim(i, at, end, "codex"); err != nil || job == nil {
		t.Fatal("claim failed", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s.active[i.ID].cancel = cancel
	s.path = filepath.Join(path, "unwritable")
	stop := protocol.IdeasRequest{Action: "stop", ID: i.ID, Version: i.Version}
	if _, err := s.Apply(stop); err == nil || ctx.Err() != nil {
		t.Fatal("stale stop changed the active task")
	}
	stop.Version = s.records[i.ID].Version
	if _, err := s.Apply(stop); err == nil || ctx.Err() == nil {
		t.Fatal("stop should cancel work and report the failed write")
	}
	if err := s.finish(i.ID, taskError(ctx.Err().Error())); err == nil {
		t.Fatal("expected result write to fail")
	}
	s.path = path
	if err := s.tick(t.Context(), &ideaRecorder{}, ideaUsage); err != nil {
		t.Fatal(err)
	}
	item := saveIdea(t, newIdeas(path, time.Now), protocol.IdeasRequest{Action: "list"})
	if item.Task.Status != "stopped" || len(item.Runs) != 1 {
		t.Fatalf("lost stop after storage recovered: %+v", item)
	}
}

func TestIdeaQueuePersistsBothResultsAfterStorageRecovers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	s := newIdeas(path, time.Now)
	for _, name := range []string{"first", "second", "third"} {
		p := protocol.IdeaPlan{Cwd: t.TempDir(), Provider: "codex", Zone: "UTC", Repeat: "now"}
		if _, err := s.Apply(protocol.IdeasRequest{Action: "enqueue", Title: name, Prompt: name, Plan: &p}); err != nil {
			t.Fatal(err)
		}
	}
	r := &ideaRecorder{}
	var workers []func() error
	if err := s.dispatch(t.Context(), r, ideaUsage, func(run func() error) { workers = append(workers, run) }); err != nil {
		t.Fatal(err)
	}
	if len(workers) != 2 {
		t.Fatalf("dispatched %d workers, want 2", len(workers))
	}
	s.path = filepath.Join(path, "unwritable")
	for _, run := range workers {
		if err := run(); err == nil {
			t.Fatal("expected result write to fail")
		}
	}
	s.path = path
	if err := s.tick(t.Context(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	items, err := newIdeas(path, time.Now).Apply(protocol.IdeasRequest{Action: "list"})
	if err != nil || len(items) != 3 || len(r.jobs) != 3 {
		t.Fatalf("lost or replayed work: %d items, %d calls, %v", len(items), len(r.jobs), err)
	}
	for _, item := range items {
		if item.Task.Status != "completed" || len(item.Runs) != 1 {
			t.Fatalf("lost result: %+v", item)
		}
	}
}

type backgroundRunner struct {
	ideaRecorder
	started chan string
	finish  chan string
}

func (r *backgroundRunner) RunTask(ctx context.Context, job protocol.StoredSchedule, _ bool) RunResult {
	r.started <- job.Prompt
	select {
	case <-ctx.Done():
		return taskError(ctx.Err().Error())
	case text := <-r.finish:
		return RunResult{Output: &text}
	}
}

func TestIdeaQueueRunsIndependentProjectsAsynchronously(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		store := NewStore()
		r := &backgroundRunner{started: make(chan string, 8), finish: make(chan string, 1)}
		exec := NewExecutor(store, r, time.Hour, testLogger)
		ctx, cancel := context.WithCancel(t.Context())
		defer func() { cancel(); exec.Wait() }()
		exec.StartIdeas(ctx, r, ideaUsage)
		apply := func(req protocol.IdeasRequest) map[string]protocol.Idea {
			t.Helper()
			list, err := store.Ideas.Apply(req)
			if err != nil {
				t.Fatal(err)
			}
			items := make(map[string]protocol.Idea)
			for _, item := range list {
				items[item.Title] = item
			}
			return items
		}
		enqueue := func(name, dir string, minutes int) {
			p := protocol.IdeaPlan{Cwd: dir, Provider: "codex", Zone: "UTC", Repeat: "now", TimeoutMinutes: minutes}
			apply(protocol.IdeasRequest{Action: "enqueue", Title: name, Prompt: name, Plan: &p})
			synctest.Wait()
		}
		started := func(want string) {
			t.Helper()
			select {
			case name := <-r.started:
				if name != want {
					t.Fatalf("started %q, want %q", name, want)
				}
			default:
				t.Fatalf("did not dispatch %q", want)
			}
		}
		list := protocol.IdeasRequest{Action: "list"}
		enqueue("long", first, 0)
		started("long")
		enqueue("same project", first, 0)
		enqueue("independent", second, 0)
		started("independent")
		items := apply(list)
		if items["same project"].Task.Status != "queued" || items["long"].Task.Status != "running" {
			t.Fatal("lost the project lock or blocked the scheduler")
		}
		other := items["independent"]
		apply(protocol.IdeasRequest{Action: "stop", ID: other.ID, Version: other.Version})
		synctest.Wait()
		enqueue("explicit deadline", second, 5)
		started("explicit deadline")
		time.Sleep(40 * time.Minute) // virtual time, longer than any former default
		synctest.Wait()
		items = apply(list)
		if items["long"].Task.Status != "running" || items["independent"].Task.Status != "stopped" ||
			!strings.Contains(items["explicit deadline"].Runs[0].Error, "deadline") {
			t.Fatalf("wrong cancellation or deadline: %+v", items)
		}
		r.finish <- "late result"
		synctest.Wait()
		started("same project") // completion wakes the queue without a clock tick
		cancel()
		exec.Wait()
		items = apply(list)
		if len(items["long"].Runs) != 1 || items["long"].Runs[0].Output != "late result" ||
			items["same project"].Task.Status == "running" || len(r.started) != 0 {
			t.Fatalf("lost result, replayed a task or leaked a worker: %+v", items)
		}
	})
}

func TestDailyCatchUpOnlyLatestAfterOffline(t *testing.T) {
	now := moment("2027-01-01T12:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	p := planFor(t)
	p.Repeat, p.Start, p.CatchUp = "daily", "00:00", new(true)
	addIdea(t, s, p)
	r := &ideaRecorder{}
	// Four mornings have passed. Waking after 08:00 should still check quota.
	now = moment("2027-01-05T03:00:00Z")
	if err := s.tick(t.Context(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot { return nil }); err != nil {
		t.Fatal(err)
	}
	list := protocol.IdeasRequest{Action: "list"}
	if i := saveIdea(t, s, list); i.Task.Status != "waiting" || len(i.Runs) != 0 {
		t.Fatalf("expected quota check after wake, got %+v", i)
	}
	now = now.Add(6 * time.Minute)
	for range 2 {
		if err := s.tick(t.Context(), r, ideaUsage); err != nil {
			t.Fatal(err)
		}
	}
	i := saveIdea(t, s, list)
	if len(r.jobs) != 1 || len(i.Runs) != 1 || i.Runs[0].ScheduledAt != "2027-01-04T16:00:00Z" || i.Task.NextAt != "2027-01-05T16:00:00Z" {
		t.Fatalf("unexpected catch-up: %+v", i)
	}
	p.CatchUp = new(false)
	_, end, err := currentSlot(protocol.IdeaTask{Plan: p, NextAt: "2027-01-01T16:00:00Z"}, now)
	if err != nil || now.Before(end) {
		t.Fatalf("regular window extended: %v %v", end, err)
	}
	p.Repeat, p.CatchUp, p.AgentSession = "now", new(true), true
	if validatePlan(p) == nil {
		t.Fatal("catch-up must not change interactive sessions")
	}
}

func TestWorkerLossDoesNotReplay(t *testing.T) {
	if !WorkerSupported {
		t.Skip("independent workers require macOS or Linux")
	}
	path := filepath.Join(t.TempDir(), "ideas.json")
	s := newIdeas(path, time.Now)
	p := planFor(t)
	p.Repeat, p.KeepRunning = "now", new(true)
	p.Attempts, p.Check = 2, "true"
	i := addIdea(t, s, p)
	at, end, _ := currentSlot(*i.Task, s.now())
	if job, err := s.claim(i, at, end, "kimi"); job == nil || err != nil {
		t.Fatal(err)
	}
	// The worker exited before the scheduler saw the last checkpoint.
	dir := automation.WorkerDir(filepath.Dir(path), s.records[i.ID].Task.WorkerID)
	// Simulate a pre-checkpoint worker: attempt status alone doesn't prove
	// whether the verification command was already submitted.
	if err := os.Remove(filepath.Join(dir, "checkpoint.json")); err != nil {
		t.Fatal(err)
	}
	attempts := []protocol.TaskAttempt{{Status: "verifying", StartedAt: stamp(time.Now())}}
	if err := automation.Save(filepath.Join(dir, "attempts.json"), attempts); err != nil {
		t.Fatal(err)
	}
	s = newIdeas(path, time.Now)
	if len(s.active) != 1 {
		t.Fatal("missing recovery before first tick")
	}
	if release, ok := s.projects.Try(p.Cwd); ok {
		release()
		t.Fatal("recovery did not reserve the project")
	}
	r := &ideaRecorder{}
	if err := s.tick(t.Context(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	got := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if got.Task.Status != "interrupted" || len(got.Runs) != 1 || len(r.jobs) != 0 {
		t.Fatalf("unsafe replay: %+v", got)
	}
	if a := got.Runs[0].Attempts; len(a) != 1 || a[0].Status != "interrupted" || a[0].FinishedAt == "" {
		t.Fatalf("stale attempt: %+v", a)
	}
}

func TestCatchUpRechecksSlotWhenQuotaCrossesMidnight(t *testing.T) {
	now := moment("2027-01-01T14:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	p := planFor(t)
	p.Repeat, p.Start, p.CatchUp = "daily", "00:00", new(true)
	addIdea(t, s, p)
	now = moment("2027-01-03T15:59:59Z")
	r := &ideaRecorder{}
	quota := func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		now = moment("2027-01-03T16:00:02Z")
		return ideaUsage(ctx, interactive)
	}
	for range 2 {
		if err := s.tick(t.Context(), r, quota); err != nil {
			t.Fatal(err)
		}
	}
	item := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if len(r.jobs) != 1 || len(item.Runs) != 1 || item.Runs[0].ScheduledAt != "2027-01-03T16:00:00Z" {
		t.Fatalf("lost new slot: %+v", item)
	}
}

func TestWorkerDeadlineAndCancellation(t *testing.T) {
	dir := t.TempDir()
	never := func(context.Context, string, automation.WorkerRequest) RunResult {
		t.Fatal("unexpected turn")
		return RunResult{}
	}
	expired := automation.RunWorkerTurn(dir, automation.WorkerRequest{Deadline: time.Now().Add(-time.Second)}, never)
	if expired.Error == nil || !strings.Contains(*expired.Error, "deadline") {
		t.Fatal("lost original deadline")
	}
	if err := os.WriteFile(filepath.Join(dir, "stop"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	stopped := automation.RunWorkerTurn(dir, automation.WorkerRequest{}, never)
	if !stopped.Stopped {
		t.Fatal("lost stop before launch")
	}
}

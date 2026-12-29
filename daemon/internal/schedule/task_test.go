package schedule

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type sessionRunner struct {
	ideaRecorder
	run func(context.Context, func(string) error) (string, error)
}

func (r *sessionRunner) RunIdeaAgent(ctx context.Context, job protocol.StoredSchedule, link func(string) error) (string, error) {
	r.jobs = append(r.jobs, job)
	return r.run(ctx, link)
}

func TestRunOnceLinksLiveAgentAndStops(t *testing.T) {
	now := moment("2027-01-01T14:30:00Z")
	s := newIdeas("", func() time.Time { return now })
	p := planFor(t)
	p.Repeat, p.AgentSession = "now", true
	draft := saveIdea(t, s, protocol.IdeasRequest{Action: "create", Title: "Review", Prompt: "Review dependencies"})
	saveIdea(t, s, protocol.IdeasRequest{Action: "plan", ID: draft.ID, Version: draft.Version, Plan: &p})
	r := &sessionRunner{run: func(ctx context.Context, link func(string) error) (string, error) {
		if _, ok := ctx.Deadline(); ok {
			t.Error("interactive turn inherited an unattended task deadline")
		}
		if err := link("session-1"); err != nil {
			t.Fatal(err)
		}
		i := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
		if i.Task.Status != "running" || i.Runs[0].AgentID != "session-1" {
			t.Fatalf("missing live agent: %+v", i)
		}
		saveIdea(t, s, protocol.IdeasRequest{Action: "stop", ID: i.ID, Version: i.Version})
		if ctx.Err() == nil {
			t.Fatal("stop did not cancel the turn")
		}
		return "", ctx.Err()
	}}
	if err := s.tick(context.Background(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot { return nil }); err != nil {
		t.Fatal(err)
	}
	if len(r.jobs) != 0 {
		t.Fatal("launched without sufficient quota")
	}
	now = now.Add(6 * time.Minute)
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	item := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if len(r.jobs) != 1 || item.Task.Status != "stopped" || item.Runs[0].AgentID != "session-1" {
		t.Fatalf("lost stopped session: %+v", item)
	}
}

func TestAgentSessionIsOnlyForSingleInteractiveRuns(t *testing.T) {
	p := planFor(t)
	p.AgentSession = true
	if validatePlan(p) == nil {
		t.Fatal("created an interactive agent for a schedule")
	}
	p.Repeat, p.Attempts, p.Check = "now", 2, "true"
	if validatePlan(p) == nil {
		t.Fatal("accepted unattended retries in an interactive session")
	}
}

func TestTaskCadences(t *testing.T) {
	now := moment("2027-01-01T14:30:01Z")
	p := planFor(t)
	p.Repeat = "now"
	at, err := nextIdeaStart(p, now)
	if err != nil || !at.Equal(now) {
		t.Fatalf("now: %v %v", at, err)
	}
	p.Repeat = "cron"
	p.Cron = "0 9 * * 1-5"
	at, err = nextIdeaStart(p, now)
	if err != nil || !at.Equal(moment("2027-01-04T01:00:00Z")) {
		t.Fatalf("local cron: %v %v", at, err)
	}
	p.Cron = "0 0 31 2 *"
	if _, err = nextIdeaStart(p, now); err == nil {
		t.Fatal("impossible cron accepted")
	}
	p.Repeat = "interval"
	p.IntervalMinutes = 15
	at, err = nextIdeaStart(p, now)
	if err != nil || !at.Equal(now.Add(15*time.Minute)) {
		t.Fatalf("interval: %v %v", at, err)
	}
	slot, _, err := currentSlot(protocol.IdeaTask{NextAt: stamp(at), Plan: p}, now.Add(78*time.Minute))
	if err != nil || !slot.Equal(now.Add(75*time.Minute)) {
		t.Fatal(slot, err)
	}
}

func TestVerifiedTaskAndQuota(t *testing.T) {
	for _, low := range []bool{false, true} {
		now := moment("2027-01-01T14:30:00Z")
		s := newIdeas("", func() time.Time { return now })
		p := planFor(t)
		p.Repeat = "now"
		p.Check = "if [ ! -f flag ]; then touch flag; echo missing; exit 1; fi"
		p.Attempts = 3
		addIdea(t, s, p)
		r := &ideaRecorder{}
		calls := 0
		err := s.tick(context.Background(), r, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
			calls++
			if low && calls > 1 {
				return nil
			}
			return ideaUsage(ctx, interactive)
		})
		if err != nil {
			t.Fatal(err)
		}
		i := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
		if calls != 2 || len(i.Runs) != 1 {
			t.Fatalf("calls %d runs %v", calls, i.Runs)
		}
		run := i.Runs[0]
		if low {
			if len(r.jobs) != 1 || run.Status != "failed" || !strings.Contains(run.Error, "quota") {
				t.Fatalf("unexpected retry %+v %+v", r.jobs, run)
			}
		} else if len(r.jobs) != 2 || !strings.Contains(r.jobs[1].Prompt, "missing") || run.Status != "completed" || len(run.Attempts) != 2 || run.Attempts[1].Status != "passed" {
			t.Fatalf("attempts %+v jobs %+v", run, r.jobs)
		}
	}
}

func TestTaskValidation(t *testing.T) {
	p := planFor(t)
	p.Attempts = 3
	if validatePlan(p) == nil {
		t.Fatal("missing check")
	}
	p.Check = "true"
	p.Attempts = 999
	if validatePlan(p) == nil {
		t.Fatal("unbounded retry")
	}
	p.Attempts = 1
	p.Repeat = "interval"
	if validatePlan(p) == nil {
		t.Fatal("zero interval")
	}
}

func TestLegacyClaimSurvivesRestart(t *testing.T) {
	path := t.TempDir() + "/schedules.json"
	st := NewStore(WithDataPath(path))
	job := makeSchedule(st, protocol.ScheduleCadence{Type: "every", EveryMs: 60000})
	makeScheduleDue(st.schedules[job.ID])
	due := st.DueSchedules(time.Now())
	if ok, err := st.begin(due[0]); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if ok, _ := st.begin(due[0]); ok {
		t.Fatal("admitted a second run")
	}
	views, err := st.Overview(nil)
	if err != nil || len(views) != 1 || views[0].Status != "running" {
		t.Fatal(views, err)
	}
	loaded := NewStore(WithDataPath(path))
	rec, _ := loaded.Get(job.ID)
	if len(rec.Runs) != 1 || rec.Runs[0].Status != "failed" || rec.Runs[0].EndedAt == nil || len(loaded.DueSchedules(time.Now())) != 0 {
		t.Fatalf("lost interrupted slot: %+v", rec)
	}
}

func TestTaskStopAndInterruptedReview(t *testing.T) {
	p := planFor(t)
	p.Repeat = "now"
	p.Attempts = 3
	p.Check = "touch should-not-run"
	s := newIdeas("", time.Now)
	addIdea(t, s, p)
	r := scheduleRunFunc(func(_ protocol.StoredSchedule) RunResult {
		running := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
		saveIdea(t, s, protocol.IdeasRequest{ID: running.ID, Version: running.Version, Action: "stop"})
		text := "partial response"
		return RunResult{Output: &text}
	})
	if err := s.tick(t.Context(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	i := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if i.Task.Status != "stopped" || len(i.Runs[0].Attempts) != 1 {
		t.Fatal(i)
	}
	if _, err := os.Stat(p.Cwd + "/should-not-run"); !os.IsNotExist(err) {
		t.Fatal("verification after stop")
	}
}

func TestIndependentReviewAndInvalidVerdict(t *testing.T) {
	for _, verdict := range []string{`{"passed":true,"reason":"ok"}`, "not JSON"} {
		p := planFor(t)
		p.Repeat = "now"
		p.Attempts = 3
		p.VerifyPrompt = "Check tests"
		s := newIdeas("", time.Now)
		addIdea(t, s, p)
		calls := 0
		r := scheduleRunFunc(func(job protocol.StoredSchedule) RunResult {
			calls++
			out := "worker report"
			if calls == 2 {
				if !strings.Contains(job.Prompt, out) {
					t.Fatal(job.Prompt)
				}
				out = verdict
			}
			return RunResult{Output: &out}
		})
		if err := s.tick(t.Context(), r, ideaUsage); err != nil {
			t.Fatal(err)
		}
		i := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
		if calls != 2 || (i.Task.Status == "completed") != (verdict != "not JSON") {
			t.Fatal(calls, i)
		}
	}
}

func TestTaskEnqueueIdempotent(t *testing.T) {
	p := planFor(t)
	p.Repeat = "now"
	s := newIdeas("", time.Now)
	req := protocol.IdeasRequest{Action: "enqueue", ID: "1a958cca-72b6-4947-9db5-9d6027f27b06", Title: "Check", Prompt: "Run tests", Plan: &p}
	first := saveIdea(t, s, req)
	if again := saveIdea(t, s, req); first.Version != again.Version {
		t.Fatal("duplicate enqueue changed the plan")
	}
	if err := s.tick(t.Context(), &ideaRecorder{}, ideaUsage); err != nil {
		t.Fatal(err)
	}
	if again := saveIdea(t, s, req); len(again.Runs) != 1 || again.Task.Status != "completed" {
		t.Fatalf("requeued completed task: %+v", again)
	}
	req.Prompt = "Run other tests"
	if _, err := s.Apply(req); err == nil {
		t.Fatal("conflicting request overwritten")
	}
}

func TestTaskLateStopDuringPendingWrite(t *testing.T) {
	p := planFor(t)
	p.Repeat = "now"
	s := newIdeas("", time.Now)
	i := addIdea(t, s, p)
	at, end, err := currentSlot(*i.Task, s.now())
	if err != nil {
		t.Fatal(err)
	}
	if job, err := s.claim(i, at, end, "codex"); err != nil || job == nil {
		t.Fatal("claim failed", err)
	}
	running := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	finished := running
	finished.Task = &protocol.IdeaTask{Status: "completed", Plan: p}
	s.active[i.ID].pending = &finished
	if _, err := s.Apply(protocol.IdeasRequest{ID: i.ID, Version: running.Version, Action: "stop"}); err == nil || s.active[i.ID].stopRequested {
		t.Fatal("late stop could cancel another task")
	}
}

func TestKimiPlanOnlyAcceptsSupportedSchedulePermissions(t *testing.T) {
	p := planFor(t)
	p.Provider = "kimi"
	p.ModeID = "acceptEdits"
	if validatePlan(p) == nil {
		t.Fatal("accepted incompatible Kimi permission")
	}
	for _, mode := range []string{"", "default", "plan", "yolo", "bypassPermissions"} {
		p.ModeID = mode
		if err := validatePlan(p); err != nil {
			t.Error(err)
		}
	}
}

// A shell can exit successfully while a background child holds its output
// pipes. A pipe timeout is not a negative verdict about the worker's changes.
func TestTaskDoesNotRepeatWorkerOnVerificationPipeTimeout(t *testing.T) {
	p := planFor(t)
	p.Repeat = "now"
	p.Attempts = 2
	p.Check = "sleep 3 & exit 0"
	s := newIdeas("", time.Now)
	addIdea(t, s, p)
	r := &ideaRecorder{}
	if err := s.tick(t.Context(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	run := saveIdea(t, s, protocol.IdeasRequest{Action: "list"}).Runs[0]
	if len(r.jobs) != 1 || run.Status != "failed" || len(run.Attempts) != 1 || run.Attempts[0].Status != "failed" {
		t.Fatalf("inconclusive check triggered %d worker calls, status %s", len(r.jobs), run.Status)
	}
}

package schedule

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func moment(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}

func planFor(t *testing.T) protocol.IdeaPlan {
	return protocol.IdeaPlan{Cwd: t.TempDir(), Provider: "auto", Reserve: 20, Zone: "Asia/Shanghai", Date: "2027-01-01", Start: "23:00", End: "08:00", Repeat: "once"}
}

func TestIdeaWindows(t *testing.T) {
	p := planFor(t)
	first := moment("2027-01-01T14:30:00Z")
	for _, tc := range []struct{ repeat, after, want string }{
		{"once", "2027-01-01T14:30:00Z", "2027-01-01T15:00:00Z"},
		{"daily", "2027-01-02T01:00:00Z", "2027-01-02T15:00:00Z"},
		{"weekdays", "2027-01-01T15:00:00Z", "2027-01-04T15:00:00Z"},
		{"weekly", "2027-01-21T15:00:00Z", "2027-01-22T15:00:00Z"},
	} {
		p.Repeat = tc.repeat
		at, err := nextIdeaStart(p, moment(tc.after))
		if err != nil || !at.Equal(moment(tc.want)) {
			t.Errorf("%s: %v, %v", tc.repeat, at, err)
		}
	}
	p.Repeat = "once"
	if _, err := nextIdeaStart(p, first.Add(time.Hour)); err == nil {
		t.Fatal("accepted past date")
	}
	p.Date = "2027-02-30"
	if _, err := nextIdeaStart(p, first); err == nil {
		t.Fatal("invalid date")
	}
}

type ideaRecorder struct{ jobs []protocol.StoredSchedule }

// Existing single-step tests run each admitted job inline. Executor tests
// exercise the real worker lifecycle and concurrency.
func (s *Ideas) tick(ctx context.Context, r Runner, source QuotaSource) error {
	var runErr error
	err := s.dispatch(ctx, r, source, func(run func() error) { runErr = run() })
	if err != nil {
		return err
	}
	return runErr
}

func (r *ideaRecorder) Run(s protocol.StoredSchedule) RunResult {
	r.jobs = append(r.jobs, s)
	out := "finished"
	return RunResult{Output: &out}
}

func ideaUsage(_ context.Context, _ bool) []protocol.UsageQuotaSnapshot {
	low, high, full := 10.0, 90.0, 100.0
	return []protocol.UsageQuotaSnapshot{
		{Provider: "kimi", Quotas: []protocol.UsageQuota{{Name: "weekly_usage", UsedPct: &low}, {Name: "5h", UsedPct: &high}}},
		{Provider: "codex", Quotas: []protocol.UsageQuota{{Name: "codex_primary", UsedPct: &low}, {Name: "spark_primary", UsedPct: &full}}},
	}
}

func saveIdea(t *testing.T, s *Ideas, req protocol.IdeasRequest) protocol.Idea {
	t.Helper()
	xs, err := s.Apply(req)
	if err != nil || len(xs) != 1 {
		t.Fatalf("apply %s: %v %v", req.Action, err, xs)
	}
	return xs[0]
}
func addIdea(t *testing.T, s *Ideas, p protocol.IdeaPlan) protocol.Idea {
	i := saveIdea(t, s, protocol.IdeasRequest{Action: "create", Title: "Review", Prompt: "Review dependencies"})
	return saveIdea(t, s, protocol.IdeasRequest{Action: "schedule", ID: i.ID, Version: i.Version, Plan: &p})
}

func TestIdeasDurableQuotaAndOneShot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas(path, func() time.Time { return now })
	i := addIdea(t, s, planFor(t))
	now = moment("2027-01-01T18:00:00Z") // after midnight locally
	r := &ideaRecorder{}
	if err := s.tick(context.Background(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot { return nil }); err != nil {
		t.Fatal(err)
	}
	if len(r.jobs) != 0 || saveIdea(t, s, protocol.IdeasRequest{Action: "list"}).Task.Status != "waiting" {
		t.Fatal("missing quota should wait")
	}
	now = now.Add(6 * time.Minute)
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	s = newIdeas(path, func() time.Time { return now })
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	got := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if len(r.jobs) != 1 || r.jobs[0].Target.ProviderID != "codex" || got.Task.Status != "completed" || got.Runs[0].Output != "finished" {
		t.Fatalf("%+v %+v", r.jobs, got)
	}
	if _, err := s.Apply(protocol.IdeasRequest{Action: "delete", ID: i.ID, Version: i.Version}); err == nil {
		t.Fatal("stale version")
	}
}

func TestIdeasPauseDuringCheckAndSkipMissed(t *testing.T) {
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	p := planFor(t)
	p.Repeat = "daily"
	i := addIdea(t, s, p)
	r := &ideaRecorder{}
	now = moment("2027-01-01T15:00:00Z")
	if err := s.tick(context.Background(), r, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		i = saveIdea(t, s, protocol.IdeasRequest{Action: "pause", ID: i.ID, Version: i.Version})
		return ideaUsage(ctx, interactive)
	}); err != nil {
		t.Fatal(err)
	}
	now = moment("2027-01-07T14:00:00Z")
	saveIdea(t, s, protocol.IdeasRequest{Action: "resume", ID: i.ID, Version: i.Version})
	now = moment("2027-01-10T00:00:00Z")
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	got := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if len(r.jobs) != 0 || got.Task.NextAt != "2027-01-10T15:00:00Z" {
		t.Fatalf("%+v %+v", r.jobs, got.Task)
	}
}

func TestIdeasStorageFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	if err := os.WriteFile(path, []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := newIdeas(path, time.Now).Apply(protocol.IdeasRequest{Action: "create", Title: "a", Prompt: "b"}); err == nil {
		t.Fatal("overwrites corrupt data")
	}
}

func TestIdeaDST(t *testing.T) {
	p := planFor(t)
	p.Zone = "America/New_York"
	p.Date = "2027-03-14"
	p.Start = "01:45"
	p.End = "02:30"
	now := moment("2027-03-13T10:00:00Z")
	if _, err := nextIdeaStart(p, now); err == nil {
		t.Fatal("accepted nonexistent end time")
	}
	p.Repeat = "daily"
	if got, err := nextIdeaStart(p, now); err != nil || stamp(got) != "2027-03-15T05:45:00Z" {
		t.Fatalf("%v %v", got, err)
	}
}

func TestIdeaRecoveryAndDelayedPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	now := moment("2027-01-01T10:00:00Z")
	clock := func() time.Time { return now }
	s := newIdeas(path, clock)
	i := addIdea(t, s, planFor(t))
	now = moment("2027-01-01T16:00:00Z")
	at, end, _ := currentSlot(*i.Task, now)
	if job, err := s.claim(i, at, end, "codex"); err != nil || job == nil {
		t.Fatalf("%v %v", job, err)
	}
	// Simulate a host restart using an independent copy of the last saved file.
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	copyPath := filepath.Join(t.TempDir(), "ideas.json")
	if err := os.WriteFile(copyPath, b, 0600); err != nil {
		t.Fatal(err)
	}
	recovered := newIdeas(copyPath, clock)
	if got := saveIdea(t, recovered, protocol.IdeasRequest{Action: "list"}); got.Task.Status != "interrupted" || got.Runs[0].Status != "interrupted" || got.Runs[0].Summary == "" {
		t.Fatalf("%+v", got)
	}
	s.path = filepath.Join(path, "bad")
	answer := "done"
	if err := s.finish(i.ID, RunResult{Output: &answer}); err == nil {
		t.Fatal("expected save failure")
	}
	s.path = path
	r := &ideaRecorder{}
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	got := saveIdea(t, newIdeas(path, clock), protocol.IdeasRequest{Action: "list"})
	if got.Task.Status != "completed" || got.Runs[0].Output != answer || len(r.jobs) != 0 {
		t.Fatalf("%+v", got)
	}
}

func TestIdeaCreateRetryAndActiveGuard(t *testing.T) {
	s := newIdeas("", func() time.Time { return moment("2027-01-01T10:00:00Z") })
	req := protocol.IdeasRequest{ID: "51d27585-cf70-4785-b9bf-f8e35052ff73", Action: "create", Title: "Check", Prompt: "  Review  "}
	i := saveIdea(t, s, req)
	if again := saveIdea(t, s, req); again.ID != i.ID || again.Version != i.Version {
		t.Fatal("retried creation changed the draft")
	}
	if _, err := s.Apply(protocol.IdeasRequest{Action: "edit", ID: i.ID, Version: i.Version, Title: i.Title, Prompt: "  \n "}); err == nil {
		t.Fatal("accepted blank prompt")
	}
	req.Title = "changed"
	if _, err := s.Apply(req); err == nil {
		t.Fatal("collision")
	}
	plan := planFor(t)
	i = saveIdea(t, s, protocol.IdeasRequest{Action: "schedule", ID: i.ID, Version: i.Version, Plan: &plan})
	for _, action := range []string{"schedule", "delete"} {
		if _, err := s.Apply(protocol.IdeasRequest{Action: action, ID: i.ID, Version: i.Version, Plan: &plan}); err == nil {
			t.Fatal(action)
		}
	}
	if draft := saveIdea(t, s, protocol.IdeasRequest{Action: "cancel", ID: i.ID, Version: i.Version}); draft.Task != nil {
		t.Fatal("cancel did not unschedule")
	}
}

func TestIdeaDoesNotLaunchReplacedPlan(t *testing.T) {
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	p := planFor(t)
	i := addIdea(t, s, p)
	now = moment("2027-01-01T16:00:00Z")
	r := &ideaRecorder{}
	err := s.tick(context.Background(), r, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		draft := saveIdea(t, s, protocol.IdeasRequest{Action: "cancel", ID: i.ID, Version: i.Version})
		if _, err := s.Apply(protocol.IdeasRequest{Action: "delete", ID: i.ID, Version: draft.Version}); err != nil {
			t.Fatal(err)
		}
		other := saveIdea(t, s, protocol.IdeasRequest{Action: "create", ID: i.ID, Title: "Later", Prompt: "Tomorrow"})
		p.Date = "2027-01-02"
		saveIdea(t, s, protocol.IdeasRequest{Action: "schedule", ID: other.ID, Version: other.Version, Plan: &p})
		return ideaUsage(ctx, interactive)
	})
	if err != nil || len(r.jobs) != 0 {
		t.Fatalf("launched replaced task: %v %v", err, r.jobs)
	}
}

func TestIdeaQuotaThresholds(t *testing.T) {
	p := planFor(t)
	data := ideaUsage(context.Background(), false)
	for _, tc := range []struct {
		provider string
		reserve  int
		want     string
	}{
		{"auto", 90, ""}, {"codex", 89, "codex"}, {"kimi", 10, ""}, {"kimi", 9, "kimi"},
	} {
		p.Provider = tc.provider
		p.Reserve = tc.reserve
		if got := availableProvider(p, data); got != tc.want {
			t.Errorf("%+v: %q", tc, got)
		}
	}
	p.Provider = "auto"
	data[1].Quotas[0].UsedPct = nil
	if got := availableProvider(p, data); got != "kimi" {
		t.Errorf("expected Kimi with missing Codex usage, got %q", got)
	}
}

func TestIdeaEditPreservesScheduledState(t *testing.T) {
	now := moment("2027-01-01T10:00:00Z")
	path := filepath.Join(t.TempDir(), "ideas.json")
	clock := func() time.Time { return now }
	s := newIdeas(path, clock)
	i := addIdea(t, s, planFor(t))
	edit := func(title string) {
		t.Helper()
		before := *i.Task
		req := protocol.IdeasRequest{Action: "edit", ID: i.ID, Version: i.Version, Title: title, Prompt: "  Updated  instructions\n  缩进  "}
		i = saveIdea(t, s, req)
		if i.Task == nil || !reflect.DeepEqual(*i.Task, before) || i.Title != title || i.Prompt != req.Prompt {
			t.Fatalf("edit changed task: %+v", i)
		}
		if _, err := s.Apply(req); err == nil {
			t.Fatal("stale update succeeded")
		}
	}
	edit("Queued")
	i = saveIdea(t, s, protocol.IdeasRequest{Action: "pause", ID: i.ID, Version: i.Version})
	edit("Paused")
	i = saveIdea(t, s, protocol.IdeasRequest{Action: "resume", ID: i.ID, Version: i.Version})
	now = moment("2027-01-01T15:00:00Z")
	r := &ideaRecorder{}
	if err := s.tick(context.Background(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot { return nil }); err != nil {
		t.Fatal(err)
	}
	openVersion := i.Version
	now = now.Add(6 * time.Minute)
	if err := s.tick(context.Background(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot { return nil }); err != nil {
		t.Fatal(err)
	}
	i = saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if i.Version != openVersion || i.Task.Status != "waiting" || i.Task.CheckAt != stamp(now.Add(5*time.Minute)) {
		t.Fatal("quota refresh invalidated an open editor or lost its next check")
	}
	edit("Waiting")
	s = newIdeas(path, clock)
	now = now.Add(6 * time.Minute)
	if err := s.tick(context.Background(), r, ideaUsage); err != nil {
		t.Fatal(err)
	}
	if len(r.jobs) != 1 || *r.jobs[0].Name != "Waiting" || r.jobs[0].Prompt != "  Updated  instructions\n  缩进  " {
		t.Fatalf("wrong job: %+v", r.jobs)
	}
	i = saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	edit("Completed")
	if len(i.Runs) != 1 || i.Runs[0].Output != "finished" {
		t.Fatal("history lost")
	}
}

func TestIdeaEditWhileCheckingQuota(t *testing.T) {
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	i := addIdea(t, s, planFor(t))
	now = moment("2027-01-01T15:00:00Z")
	r := &ideaRecorder{}
	if err := s.tick(context.Background(), r, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		i = saveIdea(t, s, protocol.IdeasRequest{Action: "edit", ID: i.ID, Version: i.Version, Title: i.Title, Prompt: "Corrected"})
		return ideaUsage(ctx, interactive)
	}); err != nil {
		t.Fatal(err)
	}
	if len(r.jobs) > 0 {
		t.Fatal("sent stale prompt")
	}
	at, end, _ := currentSlot(*i.Task, now)
	job, err := s.claim(i, at, end, "codex")
	if err != nil || job == nil || job.Prompt != "Corrected" {
		t.Fatalf("%+v %v", job, err)
	}
	running := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if _, err := s.Apply(protocol.IdeasRequest{Action: "edit", ID: i.ID, Version: running.Version, Title: "Wrong", Prompt: "Too late"}); err == nil {
		t.Fatal("edited running task")
	}
}

func TestIdeaRunReportSurvivesEditAndRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ideas.json")
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas(path, func() time.Time { return now })
	plan := planFor(t)
	plan.Repeat = "daily"
	i := addIdea(t, s, plan)
	now = moment("2027-01-01T16:00:00Z")
	at, end, err := currentSlot(*i.Task, now)
	if err != nil {
		t.Fatal(err)
	}
	job, err := s.claim(i, at, end, "codex")
	if err != nil || job == nil {
		t.Fatal("could not claim first run", err)
	}
	out := strings.Repeat("工作中", 1800) + "进度SOLO_RUN: 检查了项目依赖。\nSOLO_RESULT: 发现一个过期包，测试通过。\n"
	if err := s.finish(i.ID, RunResult{Output: &out}); err != nil {
		t.Fatal(err)
	}
	got := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	saveIdea(t, s, protocol.IdeasRequest{Action: "edit", ID: i.ID, Version: got.Version, Title: "Changed", Prompt: "Another task"})
	s = newIdeas(path, func() time.Time { return now })
	now = now.Add(24 * time.Hour)
	if err := s.tick(context.Background(), &ideaRecorder{}, ideaUsage); err != nil {
		t.Fatal(err)
	}
	got = saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if len(got.Runs) != 2 || got.Runs[0].Instructions != "Another task" || got.Runs[0].Summary != "finished" {
		t.Fatal("new run should have its own report")
	}
	run := got.Runs[1]
	if run.Cwd != plan.Cwd || run.Instructions != "Review dependencies" || run.Description != "检查了项目依赖。" || run.Summary != "发现一个过期包，测试通过。" || len([]rune(run.Output)) != 4001 {
		t.Fatalf("bad report: %q / %q", run.Description, run.Summary)
	}
}

func TestIdeaRunReportFallbacks(t *testing.T) {
	message := "permission denied"
	for _, tt := range []struct {
		name, output string
		runErr       *string
		status, want string
	}{
		{"empty", "  \n", nil, "failed", "no result"},
		{"missing summary", "SOLO_RUN: 已检查\nSOLO_RESULT:   ", nil, "failed", "no result"},
		{"description only", "SOLO_RUN: 已检查", nil, "failed", "no result"},
		{"error wins", "partial output", &message, "failed", message},
		{"plain", "Starting the review.\n\nChecks passed.", nil, "completed", "Checks passed."},
		{"format preserved", "{\"count\": 2}", nil, "completed", "{\"count\": 2}"},
		{"bounded", strings.Repeat("好", 400), nil, "completed", strings.Repeat("好", 279) + "…"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			run := protocol.IdeaRun{Provider: "kimi", Status: "running"}
			completeIdeaRun(&run, RunResult{Output: &tt.output, Error: tt.runErr})
			if run.Status != tt.status || !strings.Contains(strings.ToLower(run.Summary), strings.ToLower(tt.want)) {
				t.Fatalf("%+v", run)
			}
			if tt.status == "failed" && run.Error == "" {
				t.Fatal("missing error")
			}
		})
	}
}

func TestImmediateIdeaHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := filepath.Join(home, "my repo")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	now := moment("2027-01-01T10:00:00Z")
	s := newIdeas("", func() time.Time { return now })
	draft := saveIdea(t, s, protocol.IdeasRequest{Action: "create", Title: "Report", Prompt: "Check project"})
	p := planFor(t)
	p.Cwd = "~/my repo"
	p.Repeat = "now"
	req := protocol.IdeasRequest{Action: "plan", ID: draft.ID, Version: draft.Version, Plan: &p}
	queued := saveIdea(t, s, req)
	if queued.Task.Plan.Cwd != project || p.Cwd != "~/my repo" || queued.Task.NextAt != stamp(now) {
		t.Fatalf("wrong plan: %+v", queued.Task)
	}
	if _, err := s.Apply(req); err == nil {
		t.Fatal("accepted duplicate run")
	}
	r := &ideaRecorder{}
	for range 2 {
		if err := s.tick(context.Background(), r, ideaUsage); err != nil {
			t.Fatal(err)
		}
		now = now.Add(24 * time.Hour)
	}
	got := saveIdea(t, s, protocol.IdeasRequest{Action: "list"})
	if got.ID != draft.ID || got.Task.Status != "completed" || got.Task.NextAt != "" || len(r.jobs) != 1 || len(got.Runs) != 1 || got.Runs[0].Output != "finished" || got.Runs[0].Cwd != project {
		t.Fatalf("result: %+v", got)
	}
}

func TestKimiSubscriptionAdmission(t *testing.T) {
	burst, total, code, balance := 12.87, 34.29, 34.29, 80.
	qs := []protocol.UsageQuota{
		{Name: "5h_limit", UsedPct: &burst},
		{Name: "limit_month_total", UsedPct: &total},
		{Name: "limit_month_code", UsedPct: &code},
		{Name: "parallel"}, {Name: "extra_usage_balance", Used: &balance, Unit: "CNY"},
	}
	snap := []protocol.UsageQuotaSnapshot{{Provider: "kimi", Quotas: qs}}
	plan := protocol.IdeaPlan{Provider: "kimi", Reserve: 10}
	if got := availableProvider(plan, snap); got != "kimi" {
		t.Fatalf("valid subscription rejected: %q", got)
	}
	for _, v := range []*float64{&burst, &total, &code} {
		previous := *v
		for _, n := range []float64{90, 100} {
			*v = n
			if got := availableProvider(plan, snap); got != "" {
				t.Fatalf("reserve violated with %v%% used: %s", n, got)
			}
		}
		*v = previous
	}
	qs[1].UsedPct = nil
	if got := availableProvider(plan, snap); got != "" {
		t.Fatalf("unknown monthly quota must wait: %s", got)
	}
	snap[0].Quotas = qs[3:]
	if got := availableProvider(plan, snap); got != "" {
		t.Fatalf("balance alone must not admit work: %s", got)
	}
}

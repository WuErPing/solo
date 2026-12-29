package schedule

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/WuErPing/solo/daemon/internal/taskdb"

	"github.com/WuErPing/solo/protocol"
)

func TestStuckQuotaCannotBlockOtherTasks(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		st := NewStore()
		runner := &ideaRecorder{}
		ex := NewExecutor(st, runner, time.Hour, testLogger)
		ctx, cancel := context.WithCancel(t.Context())
		defer func() { cancel(); ex.Wait() }()
		add := func(provider string) {
			p := protocol.IdeaPlan{Provider: provider, Cwd: dir, Zone: "UTC", Repeat: "now"}
			if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", Plan: &p, Title: provider, Prompt: provider}); err != nil {
				t.Fatal(err)
			}
		}
		add("kimi")
		ex.StartIdeas(ctx, runner, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
			if QuotaProvider(ctx) == "kimi" {
				<-ctx.Done()
				return nil
			}
			return ideaUsage(ctx, interactive)
		})
		synctest.Wait()
		add("pi")
		synctest.Wait()
		add("codex")
		synctest.Wait()
		if len(runner.jobs) != 2 || runner.jobs[0].Prompt != "pi" || runner.jobs[1].Prompt != "codex" {
			t.Fatalf("blocked or bypassed quota: %+v", runner.jobs)
		}
	})
}
func TestMalformedSlotIsIsolated(t *testing.T) {
	s := newIdeas("", time.Now)
	p := planFor(t)
	p.Repeat = "now"
	p.Provider = "pi"
	p.Reserve = 0
	bad := addIdea(t, s, p)
	bad.Task.Plan.Repeat = "interval"
	bad.Task.Plan.IntervalMinutes = 0
	bad.Task.Plan.Priority = 1
	if _, err := s.Apply(protocol.IdeasRequest{Action: "enqueue", Plan: &p, Title: "OK", Prompt: "OK"}); err != nil {
		t.Fatal(err)
	}
	r := &ideaRecorder{}
	if err := s.tick(t.Context(), r, nil); err == nil || len(r.jobs) != 1 || r.jobs[0].Prompt != "OK" {
		t.Fatalf("batch stopped: %v, %v", err, r.jobs)
	}
}

func TestAuditStartupAndEditWithoutDispatch(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	st := NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "schedules.json")))
	st.Projects().SetProbe(func(provider string, _ bool) error {
		if provider == "pi" {
			return errors.New("missing CLI")
		}
		return nil
	})
	p := protocol.IdeaPlan{Provider: "pi", Cwd: home, Zone: "UTC", Repeat: "interval", IntervalMinutes: 60}
	item := addIdea(t, st.Ideas, p)
	exec := NewExecutor(st, &fakeRunner{}, time.Hour, testLogger)
	seq, err := exec.audit(-1)
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := st.Overview(nil)
	if !strings.Contains(rows[0].Detail, "missing CLI") {
		t.Fatal(rows)
	}
	p.Provider = "codex"
	if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "plan", ID: item.ID, Version: item.Version, Plan: &p}); err != nil {
		t.Fatal(err)
	}
	next, err := exec.audit(seq)
	if err != nil || next <= seq {
		t.Fatal(err)
	}
	rows, _ = st.Overview(nil)
	if rows[0].Detail != "" || len(st.Ideas.records[item.ID].Runs) != 0 {
		t.Fatal(rows)
	}
}

func TestNextStartArmsExecutorBeforeReconciliation(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		st := NewStore()
		r := &ideaRecorder{}
		p := protocol.IdeaPlan{Provider: "pi", Cwd: dir, Zone: "UTC", Repeat: "interval", IntervalMinutes: 1}
		addIdea(t, st.Ideas, p)
		ex := NewExecutor(st, r, time.Hour, testLogger)
		ctx, cancel := context.WithCancel(t.Context())
		defer func() { cancel(); ex.Wait() }()
		ex.StartIdeas(ctx, r, nil)
		synctest.Wait()
		time.Sleep(time.Minute)
		synctest.Wait()
		if len(r.jobs) != 1 {
			t.Fatal("missed start before reconciliation", r.jobs)
		}
	})
}

func TestShareQuotaOnlyUntilClaim(t *testing.T) {
	for _, available := range []bool{false, true} {
		s := newIdeas("", time.Now)
		for range 5 {
			p := protocol.IdeaPlan{Provider: "codex", Cwd: t.TempDir(), Zone: "UTC", Repeat: "now"}
			if _, err := s.Apply(protocol.IdeasRequest{Action: "enqueue", Title: "sample", Prompt: "work", Plan: &p}); err != nil {
				t.Fatal(err)
			}
		}
		calls := 0
		r := &ideaRecorder{}
		if err := s.tick(t.Context(), r, func(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
			calls++
			if available {
				return ideaUsage(ctx, interactive)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if available && (calls != 5 || len(r.jobs) != 5) || !available && (calls != 1 || len(r.jobs) != 0) {
			t.Fatal("availability", available, "calls", calls, "jobs", len(r.jobs))
		}
	}
}

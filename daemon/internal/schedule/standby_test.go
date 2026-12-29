//go:build darwin || linux

package schedule

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func standbyPair(t *testing.T, legacy bool) (*Store, *standbyBinding, *standbyBinding, time.Time) {
	t.Helper()
	store := func() *Store {
		return NewStore(WithDataPath(filepath.Join(t.TempDir(), "schedules.json")), WithTaskRecovery())
	}
	a, b := store(), store()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".solo-standby"), []byte("pair"), 0600); err != nil {
		t.Fatal(err)
	}
	mainDir, _ := filepath.EvalSymlinks(t.TempDir())
	backupDir, _ := filepath.EvalSymlinks(t.TempDir())
	now := time.Now().UTC().Truncate(time.Second)
	var key string
	if legacy {
		job, err := a.Create(protocol.ScheduleCreateRequest{Cwd: &mainDir, Prompt: "job", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 60000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}, MaxRuns: new(1)})
		if err != nil {
			t.Fatal(err)
		}
		key = "schedule:" + job.ID
	} else {
		p := protocol.IdeaPlan{Repeat: "interval", IntervalMinutes: 1, Zone: "UTC", Cwd: mainDir, Provider: "pi"}
		i := addIdea(t, a.Ideas, p)
		key = "idea:" + i.ID
	}
	cfg := standbyConfig{Directory: dir, Cluster: "pair", GraceSeconds: 15, Bindings: []standbyRule{{Task: key, Primary: "main", Backup: "backup", PrimaryCwd: mainDir, BackupCwd: backupDir, Providers: []string{"pi"}, Secret: strings.Repeat("ae", 32)}}}
	for host, st := range map[string]*Store{"main": a, "backup": b} {
		home := filepath.Dir(st.dataPath)
		if err := automation.Save(filepath.Join(home, "standby.json"), cfg); err != nil {
			t.Fatal(err)
		}
		if err := st.ConfigureStandby(home, host); err != nil {
			t.Fatal(err)
		}
	}
	return a, a.Ideas.standby[key], b.Ideas.standby[key], now
}

func TestStandbyBackupClaimAndImport(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		st, a, b, now := standbyPair(t, legacy)
		if _, err := a.sync(now); err != nil {
			t.Fatal(err)
		}
		offer, err := b.sync(now)
		if err != nil || offer.Due == "" {
			t.Fatal("no future occurrence", err)
		}
		at, _ := time.Parse(time.RFC3339, offer.Due)
		if req, err := b.take(t.Context(), offer, at, nil); err != nil || req != nil {
			t.Fatal("early takeover", err)
		}
		late := at.Add(20 * time.Second)
		req, err := b.take(t.Context(), offer, late, nil)
		if err != nil || req == nil || *req.Job.Cwd != b.BackupCwd {
			t.Fatal("no mapped worker", err)
		}
		if req2, _ := a.take(t.Context(), offer, late, nil); req2 != nil {
			t.Fatal("primary replayed accepted invocation")
		}
		if legacy {
			if _, err := st.Pause(a.id); err == nil {
				t.Fatal("paused a claimed job")
			}
		} else {
			i := st.Ideas.records[a.id]
			if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "pause", ID: a.id, Version: i.Version}); err == nil {
				t.Fatal("paused a claimed job")
			}
		}
		out := automation.WorkerResult{Result: RunResult{Output: new("finished")}, FinishedAt: late.Add(time.Second)}
		if err := b.report(req.Token, out); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if _, err := a.sync(out.FinishedAt); err != nil {
				t.Fatal(err)
			}
		}
		if legacy {
			s, _ := st.Get(a.id)
			if len(s.Runs) != 1 || s.Status != "completed" || *s.Runs[0].Output != "finished" {
				t.Fatal("lost legacy outcome", s)
			}
		} else {
			i := st.Ideas.records[a.id]
			if len(i.Runs) != 1 || i.Runs[0].Status != "completed" || i.Runs[0].Output != "finished" {
				t.Fatal("lost idea outcome", i)
			}
		}
	}
}

func TestStandbyWithdrawFencesCachedRequest(t *testing.T) {
	st, a, b, now := standbyPair(t, false)
	old, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	i := st.Ideas.records[a.id]
	if _, err = st.Ideas.Apply(protocol.IdeasRequest{Action: "pause", ID: a.id, Version: i.Version}); err != nil {
		t.Fatal(err)
	}
	if req, _ := b.take(context.Background(), old, now.Add(2*time.Minute), nil); req != nil {
		t.Fatal("started a withdrawn task")
	}
}

func TestStandbyRejectsMissingStateAndUnsupportedTasks(t *testing.T) {
	st, a, b, now := standbyPair(t, false)
	old, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	for _, patch := range []func(*automation.WorkerRequest){
		func(r *automation.WorkerRequest) { r.Plan.AgentSession = true },
		func(r *automation.WorkerRequest) { r.Plan.Check = "touch unexpected" },
		func(r *automation.WorkerRequest) { r.Plan.Provider = "kimi" },
		func(r *automation.WorkerRequest) { r.Plan.DependsOn = []string{"idea:other"} },
		func(r *automation.WorkerRequest) { r.Job.ID = "idea-another-task" },
		func(r *automation.WorkerRequest) { r.Verification = &automation.RunVerification{} },
		func(r *automation.WorkerRequest) { r.Job.Cwd = new("/unbound") },
		func(r *automation.WorkerRequest) { r.Loop = &protocol.LoopRecord{} },
	} {
		changed := old.Request
		patch(&changed)
		if err := b.validate(changed); err == nil {
			t.Fatal("unsupported standby payload allowed")
		}
	}
	files, _ := filepath.Glob(filepath.Join(a.spool.Dir, "*.json"))
	if len(files) != 1 {
		t.Fatal("missing offer")
	}
	if err = os.Remove(files[0]); err != nil {
		t.Fatal(err)
	}
	if _, err = a.sync(now); err == nil {
		t.Fatal("primary recreated a lost offer without knowing whether it was claimed")
	}
	st.Ideas.now = func() time.Time { return now.Add(time.Hour) }
	r := &ideaRecorder{}
	if err = st.Ideas.tick(t.Context(), r, ideaUsage); err != nil || len(r.jobs) != 0 || len(st.Ideas.active) != 0 || len(st.Ideas.records[a.id].Runs) != 0 {
		t.Fatal("local dispatcher failed open", err)
	}
	if err = os.Remove(filepath.Join(a.home, "standby.json")); err != nil {
		t.Fatal(err)
	}
	if err = st.ConfigureStandby(a.home, a.Primary); err == nil {
		t.Fatal("missing config bypassed a binding")
	}
}

func TestStandbyPrimaryWinsDuringGraceAndRemoteStop(t *testing.T) {
	st, a, b, now := standbyPair(t, false)
	old, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	at, _ := time.Parse(time.RFC3339, old.Due)
	late := at.Add(17 * time.Second)
	if _, err = a.sync(late); err != nil {
		t.Fatal(err)
	}
	if req, _ := b.take(t.Context(), old, late, nil); req != nil {
		t.Fatal("stale heartbeat admitted backup")
	}
	req, err := a.take(t.Context(), old, late, nil)
	if err != nil || req == nil {
		t.Fatal("primary unable to take offer", err)
	}
	i := st.Ideas.records[a.id]
	if _, err = st.Ideas.Apply(protocol.IdeasRequest{Action: "stop", ID: i.ID, Version: i.Version}); err != nil {
		t.Fatal(err)
	}
	got, err := b.sync(late)
	if err != nil || !got.Stop || got.Token != req.Token {
		t.Fatal("stop did not address owner", err)
	}
	if err = b.report(req.Token, automation.WorkerResult{FinishedAt: late}); err == nil {
		t.Fatal("non-owner published a report")
	}
}

func TestStandbyExpiredAfterClaimImportsReport(t *testing.T) {
	st, a, b, now := standbyPair(t, true)
	s := st.schedules[a.id]
	expiry := now.Add(2 * time.Minute)
	s.ExpiresAt = new(stamp(expiry))
	offer, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	req, err := b.take(t.Context(), offer, expiry.Add(-10*time.Second), nil)
	if err != nil || req == nil {
		t.Fatal("expected valid claim", err)
	}
	// Startup expires the schedule before standby recovery sees the report.
	s.Status, s.NextRunAt = "completed", nil
	out := automation.WorkerResult{FinishedAt: expiry.Add(time.Second), Result: RunResult{Output: new("late result")}}
	if err = b.report(req.Token, out); err != nil {
		t.Fatal(err)
	}
	if _, err = a.sync(expiry.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	got, _ := st.Get(a.id)
	if got.Status != "completed" || got.NextRunAt != nil || len(got.Runs) != 1 || got.Runs[0].ID != req.Token {
		t.Fatal("dropped or rescheduled expired work", got)
	}
}

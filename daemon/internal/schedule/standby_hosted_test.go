//go:build darwin || linux

package schedule

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func hostedPair(t *testing.T, legacy bool) (*Store, *standbyBinding, *standbyBinding, time.Time) {
	st, a, b, now := standbyPair(t, legacy)
	for _, h := range []*standbyBinding{a, b} {
		h.Hosted = true
		h.Credentials = "local-cli"
	}
	return st, a, b, now
}

func TestStandbyHostedOfflineRounds(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		st, a, b, now := hostedPair(t, legacy)
		if legacy {
			job := st.schedules[a.id]
			job.MaxRuns = new(10)
			job.ArchivedRuns = 7
		}
		snap, err := a.sync(now)
		if err != nil {
			t.Fatal(err)
		}
		due, _ := time.Parse(time.RFC3339, snap.Due)
		late := due.Add(time.Minute / 2)
		for n := 1; n <= 3; n++ {
			offer, err := b.sync(late)
			if err != nil {
				t.Fatal(err)
			}
			req, err := b.take(t.Context(), offer, late, nil)
			if err != nil || req == nil {
				t.Fatal("missed hosted run", n, err)
			}
			if stolen, err := a.take(t.Context(), offer, late.Add(time.Hour), nil); err != nil || stolen != nil {
				t.Fatal("stole accepted claim", err)
			}
			out := automation.WorkerResult{Result: RunResult{Output: new(fmt.Sprintf("report %d", n))}, FinishedAt: late.Add(time.Second)}
			if err = b.report(req.Token, out); err != nil {
				t.Fatal(err)
			}
			b.cleanup()
			late = late.Add(75 * time.Second)
		}
		offer, err := b.sync(late)
		if err != nil || len(offer.Pending) != 3 {
			t.Fatal("missing held reports", err, len(offer.Pending))
		}
		if legacy && offer.Due != "" {
			t.Fatal("ignored legacy maxRuns")
		}
		for range 2 {
			if _, err = a.sync(late); err != nil {
				t.Fatal(err)
			}
		}
		if remaining, err := filepath.Glob(filepath.Join(a.spool.Dir, "*.receipt")); err != nil || len(remaining) > 0 {
			t.Fatal("unretired receipts", remaining, err)
		}
		if legacy {
			item := st.schedules[a.id]
			if len(item.Runs) != 3 || item.Status != "completed" || *item.Runs[2].Output != "report 3" {
				t.Fatalf("wrong history %+v", item)
			}
		} else {
			i := st.Ideas.records[a.id]
			if len(i.Runs) != 3 || i.Runs[0].Output != "report 3" || i.Runs[2].Output != "report 1" {
				t.Fatal("wrong result order", i)
			}
		}
	}
}

func TestStandbyHostedPauseAndRecoveredAck(t *testing.T) {
	st, a, b, now := hostedPair(t, false)
	offer, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	late := now.Add(100 * time.Second)
	req, err := b.take(t.Context(), offer, late, nil)
	if err != nil || req == nil {
		t.Fatal(err)
	}
	if err = st.PauseStandby(t.Context()); err != nil {
		t.Fatal(err)
	}
	out := automation.WorkerResult{Result: RunResult{Output: new("finished")}, FinishedAt: late.Add(time.Second)}
	if err = b.report(req.Token, out); err != nil {
		t.Fatal(err)
	}
	b.cleanup()
	queued, err := b.sync(late)
	if err != nil || !queued.Hold || len(queued.Pending) != 1 {
		t.Fatal("lost pause after an accepted run", err)
	}
	if x, _ := b.take(t.Context(), queued, late.Add(8*time.Hour), nil); x != nil {
		t.Fatal("reissued during global pause")
	}
	// Simulate a crash after the local commit and before the shared ack.
	if err = a.importPending(queued.Pending[0]); err != nil {
		t.Fatal(err)
	}
	if _, err = a.sync(late); err != nil {
		t.Fatal(err)
	}
	i := st.Ideas.records[a.id]
	if len(i.Runs) != 1 || i.Runs[0].ID != req.Token {
		t.Fatal("duplicate import", i)
	}
}

func TestStandbyBlockedVolumeDoesNotBlockStore(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		st, a, _, now := standbyPair(t, legacy)
		if _, err := a.sync(now); err != nil {
			t.Fatal(err)
		}
		entered, release := make(chan struct{}), make(chan struct{})
		a.transport = func(_ func([]byte) ([]byte, error)) error { close(entered); <-release; return context.DeadlineExceeded }
		edited := make(chan struct{})
		go func() {
			defer close(edited)
			if legacy {
				_, _ = st.Pause(a.id)
			} else {
				_, _ = st.Ideas.Apply(protocol.IdeasRequest{Action: "pause", ID: a.id, Version: st.Ideas.records[a.id].Version})
			}
		}()
		<-entered
		done := make(chan struct{})
		go func() { st.List(); _, _ = st.Ideas.Apply(protocol.IdeasRequest{Action: "list"}); close(done) }()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("shared volume blocked other tasks")
		}
		ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		err := st.PauseStandby(ctx)
		cancel()
		if err == nil {
			t.Error("pause should be unconfirmed")
		}
		close(release)
		<-edited
	}
}

func TestStandbyRestoredTerminalWorkerDoesNotReserveCapacity(t *testing.T) {
	for _, afterRestore := range []bool{true, false} {
		_, a, b, now := hostedPair(t, false)
		snap, err := a.sync(now)
		if err != nil {
			t.Fatal(err)
		}
		req, err := b.take(t.Context(), snap, now.Add(100*time.Second), nil)
		if err != nil || req == nil {
			t.Fatal("failed to claim", err)
		}
		b.cleanup()
		if err = automation.Save(b.receipt, standbyReceipt{Token: req.Token, Provider: "pi"}); err != nil {
			t.Fatal(err)
		}
		if afterRestore {
			if err = b.restore(); err != nil || b.release == nil {
				t.Fatal("no slot reserved for active worker", err)
			}
		}
		result := automation.WorkerResult{FinishedAt: now.Add(102 * time.Second), Result: RunResult{Output: new("done")}}
		if err = automation.Save(filepath.Join(automation.WorkerDir(b.home, req.Token), "result.json"), result); err != nil {
			t.Fatal(err)
		}
		if err = os.Remove(filepath.Join(b.spool.Dir, ".solo-standby")); err != nil {
			t.Fatal(err)
		}
		if !afterRestore {
			if err = b.restore(); err != nil {
				t.Fatal(err)
			}
		}
		if err = b.poll(t.Context(), nil, nil); err == nil {
			t.Fatal("expected shared storage error")
		}
		if b.release != nil || b.pending == nil || *b.pending.Result.Output != "done" {
			t.Fatal("worker finished offline but capacity or report held")
		}
	}
}

func TestStandbyHostedExplicitCredentials(t *testing.T) {
	_, a, b, now := hostedPair(t, false)
	s, err := a.sync(now)
	if err != nil {
		t.Fatal(err)
	}
	b.Credentials = ""
	if req, err := b.take(t.Context(), s, now.Add(5*time.Minute), nil); err == nil || req != nil {
		t.Fatal("hosted credential authorization missing")
	}
	if err := os.Remove(filepath.Join(a.spool.Dir, ".solo-standby")); err != nil {
		t.Fatal(err)
	}
	if err := a.store.PauseStandby(t.Context()); err == nil {
		t.Fatal("acknowledged missing volume")
	}
}

func TestStandbyHostedInterruptedRetainsUncertainty(t *testing.T) {
	for _, legacy := range []bool{true, false} {
		st, a, b, now := hostedPair(t, legacy)
		snap, err := a.sync(now)
		if err != nil {
			t.Fatal(err)
		}
		late := now.Add(100 * time.Second)
		req, err := b.take(t.Context(), snap, late, nil)
		if err != nil || req == nil {
			t.Fatal("did not claim", err)
		}
		out := automation.WorkerResult{FinishedAt: late.Add(time.Second), Interrupted: true, Result: RunResult{Unsubmitted: true, Error: new("worker lost")}}
		if err = b.report(req.Token, out); err != nil {
			t.Fatal(err)
		}
		b.cleanup()
		held, err := b.sync(late)
		if err != nil || held.Due != "" || len(held.Pending) != 1 {
			t.Fatal("advanced an interrupted job", err)
		}
		if err = a.withdraw(); err == nil {
			t.Fatal("edited pending job")
		}
		if _, err = a.sync(late); err != nil {
			t.Fatal(err)
		}
		if legacy {
			run := st.schedules[a.id].Runs[0]
			if run.FailureCode != "RESULT_UNKNOWN" || run.Unsubmitted {
				t.Fatal("incorrect interrupted schedule classification", run)
			}
		} else {
			run := st.Ideas.records[a.id].Runs[0]
			if run.FailureCode != "RESULT_UNKNOWN" || run.Unsubmitted {
				t.Fatal("incorrect interrupted idea classification", run)
			}
		}
	}
}

func TestStandbyUsesOnlyAllowedHostRoutes(t *testing.T) {
	for _, allowed := range []string{"kimi", "pi"} {
		st, a, b, now := hostedPair(t, false)
		st.Ideas.records[a.id].Task.Plan.Provider = "auto"
		a.Providers, b.Providers = []string{allowed}, []string{allowed}
		routes := map[string][]automation.Route{b.Task: {{Provider: "codex", Model: "other"}, {Provider: allowed, Model: "local-model"}}}
		b.store.Projects().Configure(automation.Policy{AutoRoutes: routes}, nil)
		b.store.Projects().SetProbe(func(provider string, _ bool) error {
			if provider != allowed {
				t.Error("unauthorized provider probed", provider)
			}
			return nil
		})
		snap, err := a.sync(now)
		if err != nil {
			t.Fatal(err)
		}
		source := func(ctx context.Context, agent bool) []protocol.UsageQuotaSnapshot {
			if allowed != "kimi" || QuotaProvider(ctx) != allowed {
				t.Error("unauthorized quota probe", QuotaProvider(ctx))
			}
			return ideaUsage(ctx, agent)
		}
		req, err := b.take(t.Context(), snap, now.Add(100*time.Second), source)
		if err != nil || req == nil || req.Job.Target.ProviderID != allowed || req.Plan.Model != "local-model" {
			t.Fatal("not using local route and model", req, err)
		}
		if err = b.report(req.Token, automation.WorkerResult{FinishedAt: now.Add(105 * time.Second), Result: RunResult{Output: new("ok")}}); err != nil {
			t.Fatal(err)
		}
		b.cleanup()
		if _, err = a.sync(now.Add(110 * time.Second)); err != nil {
			t.Fatal(err)
		}
		if run := st.Ideas.records[a.id].Runs[0]; run.Model != "local-model" || run.Provider != allowed {
			t.Fatal("executed route missing in history", run)
		}
	}
}

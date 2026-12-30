package schedule

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func window(name string, used float64, reset time.Time) protocol.UsageQuota {
	return protocol.UsageQuota{Name: name, Label: name, UsedPct: &used, ResetAt: new(reset.UTC().Format(time.RFC3339Nano))}
}

func TestQuotaRechecksLimitingWindow(t *testing.T) {
	for _, tc := range []struct {
		name, provider string
		wait           time.Duration
	}{
		{"both", "kimi", 2*time.Hour + time.Second}, {"auto", "auto", 18 * time.Minute}, {"outside", "kimi", 9 * time.Hour},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := moment("2027-01-01T14:45:00Z")
			s := newIdeas("", func() time.Time { return now })
			p := planFor(t)
			p.Provider = tc.provider
			addIdea(t, s, p)
			now = moment("2027-01-01T15:00:00Z")
			later := 2*time.Hour + time.Millisecond
			if tc.name == "outside" {
				later = 24 * time.Hour
			}
			src := func(context.Context, bool) []protocol.UsageQuotaSnapshot {
				return []protocol.UsageQuotaSnapshot{
					{Provider: "kimi", Quotas: []protocol.UsageQuota{window("5h", 95, now.Add(25*time.Minute)), window("Monthly", 80, now.Add(later))}},
					{Provider: "codex", Quotas: []protocol.UsageQuota{window("codex_primary", 89, now.Add(18*time.Minute))}},
				}
			}
			r := &ideaRecorder{}
			select {
			case <-s.wake:
			default:
			}
			if err := s.tick(t.Context(), r, src); err != nil {
				t.Fatal(err)
			}
			get := func() *protocol.IdeaTask { return saveIdea(t, s, protocol.IdeasRequest{Action: "list"}).Task }
			task := get()
			select {
			case <-s.wake:
			default:
				t.Fatal("no notification to rearm deadline")
			}
			if task.Status != "waiting" || task.CheckAt != stamp(now.Add(tc.wait)) || !strings.Contains(task.Reason, "5h") || !strings.Contains(task.Reason, "5%") || !strings.Contains(task.Reason, "Monthly") || !strings.Contains(task.Reason, "20%") {
				t.Fatalf("bad decision %+v", task)
			}
			if tc.provider == "auto" && !strings.Contains(task.Reason, "codex") {
				t.Fatal(task.Reason)
			}
			now = now.Add(tc.wait - time.Second)
			if err := s.tick(t.Context(), r, ideaUsage); err != nil || len(r.jobs) > 0 {
				t.Fatal("early check", err)
			}
			now = now.Add(time.Second)
			if err := s.tick(t.Context(), r, func(context.Context, bool) []protocol.UsageQuotaSnapshot {
				return []protocol.UsageQuotaSnapshot{{Provider: "kimi", Quotas: []protocol.UsageQuota{window("5h", 0, now.Add(time.Hour))}}}
			}); err != nil {
				t.Fatal(err)
			}
			if tc.name == "outside" && len(r.jobs) > 0 || tc.name != "outside" && len(r.jobs) != 1 {
				t.Fatalf("incorrect launch %d", len(r.jobs))
			}
		})
	}
}

func TestConcurrentQuotaHold(t *testing.T) {
	now := moment("2027-01-01T14:45:00Z")
	s := newIdeas("", func() time.Time { return now })
	s.projects.Configure(automation.Policy{QuotaEstimatePct: map[string]int{"kimi": 4}}, nil)
	for range 2 {
		p := planFor(t)
		p.Provider = "kimi"
		if _, err := s.Apply(protocol.IdeasRequest{Action: "enqueue", Title: "Review", Prompt: "Test", Plan: &p}); err != nil {
			t.Fatal(err)
		}
	}
	now = moment("2027-01-01T15:00:00Z")
	src := func(context.Context, bool) []protocol.UsageQuotaSnapshot {
		return []protocol.UsageQuotaSnapshot{{Provider: "kimi", Quotas: []protocol.UsageQuota{window("5h", 76, now.Add(time.Hour))}}}
	}
	var work []func() error
	run := func() {
		t.Helper()
		if err := s.dispatch(t.Context(), &ideaRecorder{}, src, func(f func() error) { work = append(work, f) }); err != nil {
			t.Fatal(err)
		}
	}
	run()
	if len(work) != 1 {
		t.Fatalf("over-admitted: %d", len(work))
	}
	for _, i := range s.records {
		if i.Task.Status == "waiting" && (!strings.Contains(i.Task.Reason, "4%") || !strings.Contains(i.Task.Reason, "24%")) {
			t.Fatalf("estimate mixed with reported reading: %s", i.Task.Reason)
		}
	}
	if err := work[0](); err != nil {
		t.Fatal(err)
	}
	run()
	if len(work) != 2 {
		t.Fatal("release did not wake waiting task")
	}
	if err := work[1](); err != nil {
		t.Fatal(err)
	}
}

func TestBatchQuotaDoesNotOverrideInvalidation(t *testing.T) {
	count := 0
	q := batchQuota{readings: map[lane][]protocol.UsageQuotaSnapshot{}, source: func(context.Context, bool) []protocol.UsageQuotaSnapshot {
		count++
		return ideaUsage(t.Context(), false)
	}}
	q.read(t.Context(), false)
	q.read(t.Context(), false)
	if count != 2 {
		t.Fatal("positive result survived outside provider cache")
	}
}

func TestQuotaEstimateRechecksAtShortReset(t *testing.T) {
	now := moment("2027-01-01T15:00:00Z")
	var d quotaDecision
	d.remaining("kimi", []protocol.UsageQuotaSnapshot{{Provider: "kimi", Quotas: []protocol.UsageQuota{window("5h", 76, now.Add(4500*time.Millisecond))}}}, 20, automation.QuotaHold{Percent: 5}, now)
	if !d.check.Equal(now.Add(5 * time.Second)) {
		t.Fatal(d.check)
	}
}

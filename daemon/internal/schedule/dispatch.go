package schedule

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type quotaKey struct{}

func QuotaProvider(ctx context.Context) string {
	v, _ := ctx.Value(quotaKey{}).(string)
	return v
}

type lane struct {
	provider    string
	interactive bool
}

func transport(p protocol.IdeaPlan) lane {
	if !metered(p.Provider) {
		return lane{}
	}
	return lane{p.Provider, p.AgentSession}
}

func (s *Ideas) candidates() ([]protocol.Idea, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return nil, s.loadErr
	}
	err := s.flushPendingLocked()
	now := s.now()
	list := make([]protocol.Idea, 0)
	for _, i := range s.records {
		if s.dueLocked(i, now) && s.standby["idea:"+i.ID] == nil {
			list = append(list, i)
		}
	}
	slices.SortFunc(list, func(a, b protocol.Idea) int {
		pa, pb := s.projects.Priority("idea:"+a.ID, a.Task.Plan.Priority), s.projects.Priority("idea:"+b.ID, b.Task.Plan.Priority)
		if pa != pb {
			return pb - pa
		}
		if a.Task.NextAt == b.Task.NextAt {
			return strings.Compare(a.ID, b.ID)
		}
		return strings.Compare(a.Task.NextAt, b.Task.NextAt)
	})
	return list, err
}

func (s *Ideas) dispatch(ctx context.Context, r Runner, source QuotaSource, launch func(func() error)) error {
	s.resumeWorkers(ctx, launch)
	list, err := s.candidates()
	return errors.Join(err, s.dispatchList(ctx, list, r, source, launch))
}

// Quota windows are shared by an account. Reuse an unavailable reading
// within one batch, but invalidate all readings before launching any work.
type batchQuota struct {
	source   QuotaSource
	readings map[lane][]protocol.UsageQuotaSnapshot
}

func (q *batchQuota) read(ctx context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
	if q.source == nil {
		return nil
	}
	key := lane{QuotaProvider(ctx), interactive}
	if v, ok := q.readings[key]; ok {
		return v
	}
	v := q.source(ctx, interactive)
	if len(v) == 0 {
		q.readings[key] = v
	}
	return v
}

func (s *Ideas) dispatchList(ctx context.Context, list []protocol.Idea, r Runner, source QuotaSource, launch func(func() error)) error {
	var result error
	quota := batchQuota{source: source, readings: make(map[lane][]protocol.UsageQuotaSnapshot)}
	for _, i := range list {
		if ctx.Err() != nil || s.projects.Mode() != "active" {
			break
		}
		if err := s.dispatchOne(ctx, i, r, &quota, launch); err != nil {
			s.projects.Block("idea:"+i.ID, err.Error())
			result = errors.Join(result, fmt.Errorf("idea %s: %w", i.ID, err))
		}
	}
	return result
}

func (s *Ideas) dispatchOne(ctx context.Context, i protocol.Idea, r Runner, quota *batchQuota, launch func(func() error)) error {
	s.mu.Lock()
	current := s.records[i.ID]
	s.mu.Unlock()
	if current.Task != i.Task || current.Version != i.Version {
		return nil
	}
	at, end, err := currentSlot(*i.Task, s.now())
	if err != nil {
		return err
	}
	key := "idea:" + i.ID
	p := i.Task.Plan
	var decision quotaDecision
	if withinWindow(s.now(), end) {
		if !s.projects.Ready(key, p.DependsOn) {
			return nil
		}
		decision, err = s.chooseAllowed(ctx, key, p, quota.read, nil)
		if err != nil {
			return err
		}
	}
	if ctx.Err() != nil {
		return nil
	}
	provider := decision.provider
	release, refund, ok := s.reserveIdea(key, p, decision, end)
	if !ok {
		return nil
	}
	job, err := s.claimDecision(i, at, end, decision)
	if err != nil || job == nil {
		if provider != "" {
			refund()
		}
		release()
		return err
	}
	clear(quota.readings)
	source := quota.source
	launch(func() error {
		defer s.notify()
		defer release()
		if enabled(p.KeepRunning) {
			return s.startWorker(ctx, i.ID, *job, end)
		}
		i.Task = &protocol.IdeaTask{Plan: s.selectedPlan(key, p, provider)}
		return s.finish(i.ID, s.execute(ctx, i, *job, end, r, source))
	})
	return nil
}

func (s *Ideas) selectedPlan(key string, p protocol.IdeaPlan, provider string) protocol.IdeaPlan {
	if p.Provider == "auto" {
		for _, r := range s.projects.Routes(key) {
			if r.Provider == provider {
				p.Model = r.Model
			}
		}
	}
	return p
}

// Restrict standby candidates before probing registry or account state.
func (s *Ideas) chooseAllowed(ctx context.Context, key string, p protocol.IdeaPlan, source QuotaSource, allowed []string) (quotaDecision, error) {
	var d quotaDecision
	if allowed != nil && p.Provider != "auto" && !slices.Contains(allowed, p.Provider) {
		return d, errors.New("provider outside the allowed routes")
	}
	if !metered(p.Provider) {
		return quotaDecision{provider: p.Provider}, s.projects.Probe(p.Cwd, []string{p.Provider}, p.AgentSession)
	}
	routes := s.projects.Routes(key)
	if p.Provider != "auto" {
		routes = []automation.Route{{Provider: p.Provider}}
	}
	eligible := make([]automation.Route, 0, len(routes))
	var rejected []error
	for _, r := range routes {
		if allowed != nil && !slices.Contains(allowed, r.Provider) {
			rejected = append(rejected, errors.New("provider outside the allowed routes"))
			continue
		}
		if !metered(r.Provider) && p.Reserve > 0 {
			continue
		}
		if err := s.projects.Probe(p.Cwd, []string{r.Provider}, p.AgentSession); err != nil {
			rejected = append(rejected, err)
			continue
		}
		if why := s.projects.CheckBudget([]string{r.Provider}); why != "" {
			rejected = append(rejected, errors.New(why))
			continue
		}
		eligible = append(eligible, r)
	}
	if len(eligible) == 0 {
		return d, errors.Join(rejected...)
	}
	holds := make(map[string]automation.QuotaHold)
	for _, r := range eligible {
		if metered(r.Provider) {
			holds[r.Provider] = s.projects.QuotaHold(r.Provider)
		}
	}
	usage := routeQuota(ctx, eligible, source, p.AgentSession)
	best, score := "", math.Inf(-1)
	for _, r := range eligible {
		remaining := .5
		if metered(r.Provider) {
			remaining = d.remaining(r.Provider, usage, p.Reserve, holds[r.Provider], s.now())
			if remaining <= float64(p.Reserve) {
				continue
			}
			remaining /= 100
		}
		if n, why := s.projects.Score(r, remaining); why == "" && n > score {
			best, score = r.Provider, n
		}
	}
	if best != "" {
		return quotaDecision{provider: best, hold: holds[best]}, nil
	}
	return d, nil
}

func routeQuota(ctx context.Context, routes []automation.Route, source QuotaSource, interactive bool) []protocol.UsageQuotaSnapshot {
	want := ""
	for _, r := range routes {
		if !metered(r.Provider) {
			continue
		}
		if want != "" && want != r.Provider {
			want = "auto"
			break
		}
		want = r.Provider
	}
	if want == "" || source == nil {
		return nil
	}
	return source(context.WithValue(ctx, quotaKey{}, want), interactive)
}

// One bounded queue per transport. Replacing a pending batch is safe because
// the durable records are the source of truth. Slow quota I/O owns no slot.
func (e *Executor) startLane(ctx context.Context, r Runner, q QuotaSource, launch func(func() error)) chan []protocol.Idea {
	ch := make(chan []protocol.Idea, 1)
	e.wg.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case batch := <-ch:
				if err := e.store.Ideas.dispatchList(ctx, batch, r, q, launch); err != nil {
					e.logger.Warn("task admission deferred", "error", err)
				}
			}
		}
	})
	return ch
}

func (e *Executor) dispatchLanes(ctx context.Context, lanes map[lane]chan []protocol.Idea, r Runner, q QuotaSource, launch func(func() error)) {
	list, err := e.store.Ideas.candidates()
	if err != nil {
		e.logger.Error("cannot save task results", "error", err)
	}
	grouped := make(map[lane][]protocol.Idea)
	for _, i := range list {
		l := transport(i.Task.Plan)
		grouped[l] = append(grouped[l], i)
	}
	for l, batch := range grouped {
		ch := lanes[l]
		if ch == nil {
			ch = e.startLane(ctx, r, q, launch)
			lanes[l] = ch
		}
		select {
		case <-ch:
		default:
		}
		ch <- batch
	}
}

func waitDispatch(ctx context.Context, wake <-chan struct{}, deadline time.Time) bool {
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
	case <-wake:
	}
	return ctx.Err() == nil
}

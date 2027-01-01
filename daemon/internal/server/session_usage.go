package server

import (
	"context"
	"errors"
	"os"
	"reflect"
	"sort"
	"sync"
	"time"

	"github.com/WuErPing/solo/protocol"
	usageconfig "github.com/WuErPing/solo/usage/config"
	usageprovider "github.com/WuErPing/solo/usage/provider"
	_ "github.com/WuErPing/solo/usage/provider/codex"      // register the codex provider
	_ "github.com/WuErPing/solo/usage/provider/deepseek"   // register the deepseek provider
	_ "github.com/WuErPing/solo/usage/provider/kimi"       // register the kimi provider
	_ "github.com/WuErPing/solo/usage/provider/qoder"      // register the qoder provider
	_ "github.com/WuErPing/solo/usage/provider/xiaomimimo" // register the xiaomimimo provider
)

const (
	// usageQuotaCacheTTL is how long a fetched snapshot set is reused before
	// providers are queried again.
	usageQuotaCacheTTL = 60 * time.Second
	// usageQuotaFetchTimeout bounds a single refresh across all providers.
	usageQuotaFetchTimeout = 15 * time.Second
)

// usageQuotas is the process-wide quota snapshot cache shared by all sessions.
var usageQuotas = newUsageQuotaService(usageconfig.DefaultPath(), usageQuotaCacheTTL)

// usageQuotaResult is the outcome of one quota refresh (or a cache hit).
type usageQuotaResult struct {
	snapshots []protocol.UsageQuotaSnapshot
	errs      map[string]string // per-provider errors, keyed by provider name
	cachedAt  time.Time
	topErr    error // fatal error (e.g. config parse failure); not cached per provider
}

// One immutable result per configured provider. Each caller builds its own
// list so a filtered admission check cannot replace the dashboard snapshot.
type usageQuotaService struct {
	configPath string
	ttl        time.Duration
	mu         sync.Mutex
	entries    map[string]*usageReading
}

type usageReading struct {
	config   usageprovider.Config
	ready    chan struct{}
	started  time.Time
	expires  time.Time
	snapshot protocol.UsageQuotaSnapshot
	err      error
}

func newUsageQuotaService(configPath string, ttl time.Duration) *usageQuotaService {
	return &usageQuotaService{configPath: configPath, ttl: ttl, entries: make(map[string]*usageReading)}
}

func (u *usageQuotaService) invalidate(names []string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	for _, name := range names {
		delete(u.entries, name)
	}
}

func (u *usageQuotaService) list(ctx context.Context, forceRefresh bool) usageQuotaResult {
	return u.fetchProviders(ctx, nil, forceRefresh)
}

// A canceled caller can stop waiting without canceling an overlapping UI or
// scheduler read. A late fetch can finish only its own entry, never a new one.
func (u *usageQuotaService) read(ctx context.Context, name string, cfg usageprovider.Config, force bool, after time.Time) (*usageReading, error) {
	u.mu.Lock()
	for {
		entry := u.entries[name]
		if entry != nil && (!reflect.DeepEqual(cfg, entry.config) || entry.started.Before(after)) {
			entry = nil
		}
		if entry != nil {
			select {
			case <-entry.ready:
				if force || !time.Now().Before(entry.expires) {
					entry = nil
				}
			default: // join an in-flight request for the same account
			}
		}
		if entry == nil {
			entry = &usageReading{config: cfg, started: time.Now(), ready: make(chan struct{})}
			u.entries[name] = entry
			go entry.fetch(context.WithoutCancel(ctx), name, u.ttl)
		}
		u.mu.Unlock()

		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-entry.ready:
		}
		u.mu.Lock()
		current := u.entries[name]
		if current == entry {
			u.mu.Unlock()
			return entry, entry.err
		}
		if current != nil && !reflect.DeepEqual(cfg, current.config) {
			u.mu.Unlock()
			return nil, errors.New("quota configuration changed during lookup")
		}
		// A completion evicted this reading, or a retry superseded it.
		// Adopt the newer result without forcing another provider request.
		force = false
	}
}

func (r *usageReading) fetch(parent context.Context, name string, ttl time.Duration) {
	defer close(r.ready)
	ctx, cancel := context.WithTimeout(parent, usageQuotaFetchTimeout)
	defer cancel()
	p, err := usageprovider.Create(name, r.config)
	if err != nil {
		r.err = err
		return
	}
	snap, err := p.Fetch(ctx)
	if err != nil {
		r.err = err
		return
	}
	r.snapshot = toProtocolUsageSnapshot(snap)
	r.expires = r.started.Add(ttl)
	for _, q := range snap.Quotas {
		if q.ResetAt != nil && q.ResetAt.Before(r.expires) {
			r.expires = *q.ResetAt
		}
	}
}

func (r *usageReading) crossedReset(now time.Time, ttl time.Duration) bool {
	return r.expires.After(r.started) && r.expires.Before(r.started.Add(ttl)) && !r.expires.After(now)
}

func (u *usageQuotaService) fetchProviders(ctx context.Context, enabled func(string) bool, force bool) usageQuotaResult {
	return u.fetchWithProgress(ctx, enabled, force, nil)
}

type usageLookup struct {
	name  string
	cfg   usageprovider.Config
	entry *usageReading
	err   error
}

func (u *usageQuotaService) fetchWithProgress(ctx context.Context, enabled func(string) bool, force bool, preview func(usageQuotaResult)) usageQuotaResult {
	res := usageQuotaResult{cachedAt: time.Now()}
	cfg, err := usageconfig.Load(u.configPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			res.topErr = err
		}
		return res
	}
	ctx, cancel := context.WithTimeout(ctx, usageQuotaFetchTimeout)
	defer cancel()
	// A post-turn check must not join a read started before that turn ended.
	var after time.Time
	if force && enabled != nil {
		after, force = res.cachedAt, false
	}
	names := cfg.EnabledProviders()
	done := make(chan *usageLookup, len(names))
	pending := 0
	for _, name := range names {
		if enabled != nil && !enabled(name) {
			continue
		}
		pcfg, ok := cfg.ToProviderConfig(name)
		if !ok {
			continue
		}
		pending++
		go func() {
			l := &usageLookup{name: name, cfg: pcfg}
			l.entry, l.err = u.read(ctx, name, pcfg, force, after)
			done <- l
		}()
	}
	// Coalesce providers that finish together. Start a one-shot timer only
	// when a card is ready, and never wait for it to send the final result.
	var flush <-chan time.Time
	lookups := make([]*usageLookup, 0, pending)
	for pending > 0 {
		select {
		case l := <-done:
			lookups = append(lookups, l)
			pending--
			if preview != nil && pending > 0 && l.err == nil && flush == nil {
				flush = time.After(30 * time.Millisecond)
			}
		case <-flush:
			flush = nil
			partial := u.collectReadings(res.cachedAt, lookups)
			if len(partial.snapshots) > 0 {
				preview(partial)
			}
		}
	}
	// Auto may be waiting for a slower provider when a faster one resets.
	// Recheck only the crossed windows once, within the original deadline.
	var wg sync.WaitGroup
	now := time.Now()
	for _, l := range lookups {
		if l.err == nil && l.entry.crossedReset(now, u.ttl) {
			wg.Go(func() {
				l.entry, l.err = u.read(ctx, l.name, l.cfg, false, after)
			})
		}
	}
	wg.Wait()
	return u.collectReadings(res.cachedAt, lookups)
}

func (u *usageQuotaService) collectReadings(start time.Time, lookups []*usageLookup) usageQuotaResult {
	res := usageQuotaResult{cachedAt: start}
	now := time.Now()
	for _, l := range lookups {
		err := l.err
		if err == nil && l.entry.crossedReset(now, u.ttl) {
			err = errors.New("quota reset during refresh")
		}
		if err != nil {
			if res.errs == nil {
				res.errs = make(map[string]string)
			}
			res.errs[l.name] = err.Error()
			continue
		}
		if l.entry.started.Before(res.cachedAt) {
			res.cachedAt = l.entry.started
		}
		res.snapshots = append(res.snapshots, l.entry.snapshot)
	}
	sort.Slice(res.snapshots, func(i, j int) bool { return res.snapshots[i].Provider < res.snapshots[j].Provider })
	return res
}

func toProtocolUsageSnapshot(snap *usageprovider.Snapshot) protocol.UsageQuotaSnapshot {
	out := protocol.UsageQuotaSnapshot{
		Provider:  snap.Provider,
		FetchedAt: snap.FetchedAt.Format(time.RFC3339),
	}
	if snap.Plan != nil {
		out.Plan = &protocol.UsagePlan{Name: snap.Plan.Name, Tier: snap.Plan.Tier}
	}
	out.Quotas = make([]protocol.UsageQuota, 0, len(snap.Quotas))
	for _, q := range snap.Quotas {
		quota := protocol.UsageQuota{
			Name:    q.Name,
			Label:   q.Label,
			Used:    q.Used,
			Limit:   q.Limit,
			UsedPct: q.UsedPct,
			Unit:    q.Unit,
			ResetIn: q.ResetIn,
		}
		if q.WindowStart != nil {
			s := q.WindowStart.Format(time.RFC3339)
			quota.WindowStart = &s
		}
		if q.ResetAt != nil {
			s := q.ResetAt.Format(time.RFC3339Nano)
			quota.ResetAt = &s
		}
		out.Quotas = append(out.Quotas, quota)
	}
	return out
}

// --- Session handler ---

func (s *Session) handleUsageQuotaList(m *protocol.UsageQuotaListRequest) {
	var res usageQuotaResult
	if m.Provider != "" {
		res = usageQuotas.fetchProviders(context.Background(), func(name string) bool { return name == m.Provider }, m.ForceRefresh)
	} else if m.Stream {
		res = usageQuotas.fetchWithProgress(context.Background(), nil, m.ForceRefresh, func(partial usageQuotaResult) {
			s.sendUsageQuotaListResponse(m.RequestID, partial, true)
		})
	} else {
		res = usageQuotas.list(context.Background(), m.ForceRefresh)
	}
	if res.topErr != nil {
		s.logger.Error("usage quota list failed", "error", res.topErr)
	}
	s.sendUsageQuotaListResponse(m.RequestID, res, false)
}

func (s *Session) sendUsageQuotaListResponse(requestID string, res usageQuotaResult, partial bool) {
	snapshots := res.snapshots
	if snapshots == nil {
		snapshots = []protocol.UsageQuotaSnapshot{}
	}
	payload := protocol.UsageQuotaListResponsePayload{
		RequestID: requestID,
		Partial:   partial,
		Snapshots: snapshots,
		Errors:    res.errs,
		CachedAt:  res.cachedAt.Format(time.RFC3339),
	}
	if res.topErr != nil {
		errMsg := res.topErr.Error()
		payload.Error = &errMsg
	}
	s.sendMessage(protocol.NewSessionMessage(&protocol.UsageQuotaListResponse{Type: "usage/quota/list/response", Payload: payload}))
}

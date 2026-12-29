package schedule

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

type StoreOption func(*Store)

// WithDatabase uses the host task database. Keep the data path as the
// location of the worker directories for restart recovery.
func WithDatabase(db *taskdb.DB) StoreOption {
	return func(s *Store) { s.db = db }
}

func WithDataPath(path string) StoreOption {
	return func(s *Store) {
		s.dataPath = path
	}
}

// WithTaskRecovery enables process-backed execution for hosts that can
// re-exec the daemon. Embedders can keep their own Runner in-process.
func WithTaskRecovery() StoreOption {
	return func(s *Store) { s.recovery = automation.WorkerSupported }
}

func WithLogger(logger *slog.Logger) StoreOption {
	return func(s *Store) {
		s.logger = logger
	}
}

type Store struct {
	preflight sync.Map // task key -> latest local advisory
	db        *taskdb.DB
	loadErr   error
	recovered []scheduleClaim
	Ideas     *Ideas
	recovery  bool
	mu        sync.RWMutex
	schedules map[string]*protocol.StoredSchedule
	dataPath  string
	logger    *slog.Logger
}

func NewStore(opts ...StoreOption) *Store {
	s := &Store{
		schedules: make(map[string]*protocol.StoredSchedule),
	}
	for _, opt := range opts {
		opt(s)
	}
	ideasPath := ""
	if s.dataPath != "" {
		ideasPath = filepath.Join(filepath.Dir(s.dataPath), "ideas.json")
	}
	s.Ideas = openIdeas(ideasPath, time.Now, s.db)
	if s.recovery && ideasPath != "" {
		s.Ideas.recovery = true
		for _, i := range s.Ideas.records {
			if i.Task != nil && isScheduled(i.Task) {
				setRecoveryDefaults(&i.Task.Plan)
			}
		}
	}
	if s.dataPath != "" {
		if s.loadErr = s.load(); s.loadErr != nil && s.logger != nil {
			s.logger.Warn("failed to load schedules", "error", s.loadErr)
		}
	}
	return s
}

func (st *Store) LoadError() error {
	if st.Ideas.loadErr != nil {
		return st.Ideas.loadErr
	}
	return st.loadErr
}

func (st *Store) History(source, id string, before, limit int) ([]taskdb.Entry, error) {
	return st.db.History(source, id, before, limit)
}

// Projects coordinates admission with existing loop clients on the same host.
func (st *Store) Projects() *automation.Projects { return st.Ideas.projects }

func generateID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func computeNextRun(cadence protocol.ScheduleCadence) *string {
	next := NextRunAt(cadence, time.Now().UTC())
	if next == nil {
		return nil
	}
	s := next.Format(time.RFC3339)
	return &s
}

func (st *Store) saveLocked(changed ...string) error {
	if st.db != nil {
		if err := st.db.SaveSchedules(st.schedules, changed...); err != nil {
			return err
		}
		for _, id := range changed {
			if item := st.schedules[id]; item != nil && len(item.Runs) > 1 {
				n := len(item.Runs) - 1
				item.ArchivedRuns += n
				item.Runs = []protocol.ScheduleRun{item.Runs[n]}
			}
		}
		return nil
	}
	return automation.Save(st.dataPath, st.schedules)
}

func (st *Store) load() error {
	if st.dataPath == "" {
		return nil
	}

	if st.db != nil {
		records, err := st.db.ScheduleHeads()
		if err != nil {
			return err
		}
		return st.restore(records)
	}
	b, err := os.ReadFile(st.dataPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read schedules file: %w", err)
	}

	var data map[string]*protocol.StoredSchedule
	if err := json.Unmarshal(b, &data); err != nil {
		return fmt.Errorf("unmarshal schedules: %w", err)
	}

	return st.restore(data)
}

func (st *Store) restore(data map[string]*protocol.StoredSchedule) error {
	if data == nil {
		return fmt.Errorf("invalid schedule snapshot")
	}
	for id, job := range data {
		if job == nil || job.ID != id {
			return fmt.Errorf("invalid schedule record")
		}
	}
	st.schedules = data
	return st.fixupNextRunAt()
}

// Preserve the original due time. Recomputing on each launch skips overdue
// cron jobs and postpones interval schedules indefinitely on frequent restarts.
func (st *Store) fixupNextRunAt() error {
	dirty := false
	for _, s := range st.schedules {
		if running(s) {
			last := &s.Runs[len(s.Runs)-1]
			if automation.ValidToken(last.WorkerID) {
				release, ok := st.Projects().Restore(last.WorkerCwd, scheduleProviders(*s))
				if ok {
					st.recovered = append(st.recovered, scheduleClaim{job: *scheduleSnapshot(s), token: last.WorkerID, release: release})
					continue
				}
				// Keep the claim intact if the workspace aliases another active one.
				st.recovered = append(st.recovered, scheduleClaim{job: *scheduleSnapshot(s), token: last.WorkerID})
				continue
			}
			now, reason := nowISO(), "Host restarted during execution. Review changes before running again."
			last.Status, last.Error, last.EndedAt = "failed", &reason, &now
			last.FailureCode = "RESULT_UNKNOWN"
			restoreManual(s)
			s.LastRunAt = &last.StartedAt
			if s.NextRunAt != nil && *s.NextRunAt == last.ScheduledFor {
				s.NextRunAt = nil
			}
			dirty = true
		}
		if s.Status != "active" {
			continue
		}
		if limitsReached(s, time.Now()) {
			s.Status, s.NextRunAt, s.Manual = "completed", nil, nil
			dirty = true
			continue
		}
		if s.NextRunAt != nil {
			if _, err := time.Parse(time.RFC3339, *s.NextRunAt); err == nil {
				continue
			}
		}
		s.NextRunAt = computeNextRun(s.Cadence)
		dirty = true
	}
	if dirty {
		if err := st.saveLocked(); err != nil {
			if st.logger != nil {
				st.logger.Warn("fixupNextRunAt: failed to save", "error", err)
			}
			return err
		}
	}
	return nil
}

func validateScheduleTarget(t protocol.ScheduleTarget) error {
	switch t.Type {
	case "agent":
		if t.AgentID == "" {
			return fmt.Errorf("agent target requires agentId")
		}
	case "provider":
		if t.ProviderID == "" {
			return fmt.Errorf("provider target requires providerId")
		}
	case "new-agent":
		if t.Config == nil {
			return fmt.Errorf("new-agent target requires config")
		}
		if t.Config.Provider == "" {
			return fmt.Errorf("new-agent config requires provider")
		}
		if t.Config.Cwd == "" {
			return fmt.Errorf("new-agent config requires cwd")
		}
	default:
		return fmt.Errorf("unsupported target type: %s", t.Type)
	}
	return nil
}

// scheduleSnapshot copies the mutable state while st.mu is held. Pointer
// fields (including NextRunAt) are replaced, never modified in place.
func scheduleSnapshot(s *protocol.StoredSchedule) *protocol.StoredSchedule {
	snapshot := *s
	snapshot.Runs = slices.Clone(s.Runs)
	return &snapshot
}

func (st *Store) saveSnapshotLocked(s *protocol.StoredSchedule) (*protocol.StoredSchedule, error) {
	if err := st.saveLocked(s.ID); err != nil {
		return nil, err
	}
	return scheduleSnapshot(s), nil
}

func (st *Store) Create(input protocol.ScheduleCreateRequest) (*protocol.StoredSchedule, error) {
	if strings.TrimSpace(input.Prompt) == "" {
		return nil, fmt.Errorf("prompt is required")
	}
	if input.Cadence.Type != "cron" && input.Cadence.Type != "every" {
		return nil, fmt.Errorf("invalid cadence type: %s", input.Cadence.Type)
	}
	if input.Cadence.Type == "every" && input.Cadence.EveryMs <= 0 {
		return nil, fmt.Errorf("everyMs must be positive")
	}
	if input.Cadence.Type == "cron" && input.Cadence.Expression == "" {
		return nil, fmt.Errorf("cron expression is required")
	}
	if err := validateScheduleTarget(input.Target); err != nil {
		return nil, err
	}

	now := nowISO()
	schedule := &protocol.StoredSchedule{
		ID:        generateID(),
		Prompt:    input.Prompt,
		Cadence:   input.Cadence,
		Target:    input.Target,
		Status:    "active",
		CreatedAt: now,
		UpdatedAt: now,
		NextRunAt: computeNextRun(input.Cadence),
		Runs:      []protocol.ScheduleRun{},
	}
	if input.Name != "" {
		schedule.Name = &input.Name
	}
	if input.Cwd != nil && *input.Cwd != "" {
		schedule.Cwd = input.Cwd
	}
	if input.MaxRuns != nil && *input.MaxRuns > 0 {
		schedule.MaxRuns = input.MaxRuns
	}
	if input.ExpiresAt != "" {
		schedule.ExpiresAt = &input.ExpiresAt
	}

	st.mu.Lock()
	defer st.mu.Unlock()
	return st.publishLocked(schedule)
}

func (st *Store) List() []protocol.ScheduleSummary {
	st.mu.RLock()
	defer st.mu.RUnlock()

	result := make([]protocol.ScheduleSummary, 0, len(st.schedules))
	for _, s := range st.schedules {
		result = append(result, toSummary(s))
	}
	return result
}

// latestSchedule reads dispatch state without materializing the full log.
func (st *Store) latestSchedule(id string) (*protocol.StoredSchedule, bool) {
	st.mu.RLock()
	defer st.mu.RUnlock()
	s, ok := st.schedules[id]
	if !ok {
		return nil, false
	}
	return scheduleSnapshot(s), true
}

func (st *Store) Get(id string) (*protocol.StoredSchedule, bool) {
	st.mu.RLock()
	defer st.mu.RUnlock()
	s, ok := st.schedules[id]
	if !ok {
		return nil, false
	}
	item := scheduleSnapshot(s)
	if st.db != nil && item.ArchivedRuns > 0 {
		runs, err := st.db.ScheduleRuns(id)
		if err != nil {
			if st.logger != nil {
				st.logger.Error("cannot read schedule history", "id", id, "error", err)
			}
			return nil, false
		}
		item.ArchivedRuns -= len(runs) - len(item.Runs)
		item.Runs = runs
	}
	return item, true
}

func (st *Store) Pause(id string) (*protocol.StoredSchedule, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	s, ok := st.schedules[id]
	if !ok {
		return nil, fmt.Errorf("schedule not found")
	}
	if s.Status == "paused" {
		return nil, fmt.Errorf("schedule already paused")
	}
	if err := st.Ideas.standby["schedule:"+id].withdrawLocked(&st.mu); err != nil {
		return nil, err
	}
	s = scheduleSnapshot(s)
	if !running(s) {
		restoreManual(s)
	}
	s.Status = "paused"
	now := nowISO()
	s.PausedAt = &now
	s.UpdatedAt = now
	return st.publishLocked(s)
}

func (st *Store) Resume(id string) (*protocol.StoredSchedule, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	s, ok := st.schedules[id]
	if !ok {
		return nil, fmt.Errorf("schedule not found")
	}
	if s.Status == "active" {
		return nil, fmt.Errorf("schedule already active")
	}
	if err := st.Ideas.standby["schedule:"+id].withdrawLocked(&st.mu); err != nil {
		return nil, err
	}
	s = scheduleSnapshot(s)
	s.Status = "active"
	s.NextRunAt = computeNextRun(s.Cadence)
	s.UpdatedAt = nowISO()
	return st.publishLocked(s)
}

func (st *Store) Update(input protocol.ScheduleUpdateRequest) (*protocol.StoredSchedule, error) {
	if input.Prompt == "" {
		return nil, fmt.Errorf("prompt is required")
	}
	if input.Cadence.Type != "cron" && input.Cadence.Type != "every" {
		return nil, fmt.Errorf("invalid cadence type: %s", input.Cadence.Type)
	}
	if input.Cadence.Type == "every" && input.Cadence.EveryMs <= 0 {
		return nil, fmt.Errorf("everyMs must be positive")
	}
	if input.Cadence.Type == "cron" && input.Cadence.Expression == "" {
		return nil, fmt.Errorf("cron expression is required")
	}
	if err := validateScheduleTarget(input.Target); err != nil {
		return nil, err
	}

	st.mu.Lock()
	defer st.mu.Unlock()
	s, ok := st.schedules[input.ScheduleID]
	if !ok {
		return nil, fmt.Errorf("schedule not found")
	}

	if b := st.Ideas.standby["schedule:"+s.ID]; b != nil {
		proposed := *s
		proposed.Target, proposed.Cwd = input.Target, input.Cwd
		if err := b.validate(standbyLegacy(&proposed)); err != nil {
			return nil, err
		}
		if err := b.withdrawLocked(&st.mu); err != nil {
			return nil, err
		}
	}
	s = scheduleSnapshot(s)
	s.Manual = nil
	s.Prompt = input.Prompt
	s.Cadence = input.Cadence
	s.Target = input.Target
	s.UpdatedAt = nowISO()
	s.NextRunAt = computeNextRun(input.Cadence)
	if input.Name != "" {
		s.Name = &input.Name
	} else {
		s.Name = nil
	}
	if input.Cwd != nil && *input.Cwd != "" {
		s.Cwd = input.Cwd
	} else {
		s.Cwd = nil
	}
	if input.MaxRuns != nil && *input.MaxRuns > 0 {
		s.MaxRuns = input.MaxRuns
	} else {
		s.MaxRuns = nil
	}
	if input.ExpiresAt != "" {
		s.ExpiresAt = &input.ExpiresAt
	} else {
		s.ExpiresAt = nil
	}
	return st.publishLocked(s)
}

// Never expose uncommitted edits to the executor.
func (st *Store) publishLocked(s *protocol.StoredSchedule) (*protocol.StoredSchedule, error) {
	previous := st.schedules[s.ID]
	st.schedules[s.ID] = s
	result, err := st.saveSnapshotLocked(s)
	if err != nil {
		if previous != nil {
			st.schedules[s.ID] = previous
		} else {
			delete(st.schedules, s.ID)
		}
	} else {
		st.Projects().Forget("schedule:" + s.ID)
	}
	return result, err
}

func (st *Store) Delete(id string) error {
	st.mu.Lock()
	if _, ok := st.schedules[id]; !ok {
		st.mu.Unlock()
		return fmt.Errorf("schedule not found")
	}
	if running(st.schedules[id]) {
		st.mu.Unlock()
		return fmt.Errorf("wait for the current schedule run to finish before deleting it")
	}
	if err := st.Ideas.standby["schedule:"+id].withdrawLocked(&st.mu); err != nil {
		st.mu.Unlock()
		return err
	}
	old := st.schedules[id]
	delete(st.schedules, id)
	err := st.saveLocked(id)
	if err != nil {
		st.schedules[id] = old
	} else {
		st.Projects().Forget("schedule:" + id)
	}
	st.mu.Unlock()

	return err
}

func toSummary(s *protocol.StoredSchedule) protocol.ScheduleSummary {
	return protocol.ScheduleSummary{
		ID:        s.ID,
		Name:      s.Name,
		Prompt:    s.Prompt,
		Cadence:   s.Cadence,
		Target:    s.Target,
		Cwd:       s.Cwd,
		Status:    s.Status,
		CreatedAt: s.CreatedAt,
		UpdatedAt: s.UpdatedAt,
		NextRunAt: s.NextRunAt,
		LastRunAt: s.LastRunAt,
		PausedAt:  s.PausedAt,
		ExpiresAt: s.ExpiresAt,
		MaxRuns:   s.MaxRuns,
	}
}

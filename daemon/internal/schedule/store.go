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
	"github.com/WuErPing/solo/protocol"
)

type StoreOption func(*Store)

func WithDataPath(path string) StoreOption {
	return func(s *Store) {
		s.dataPath = path
	}
}

func WithLogger(logger *slog.Logger) StoreOption {
	return func(s *Store) {
		s.logger = logger
	}
}

type Store struct {
	Ideas     *Ideas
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
	s.Ideas = newIdeas(ideasPath, time.Now)
	if s.dataPath != "" {
		if err := s.load(); err != nil && s.logger != nil {
			s.logger.Warn("failed to load schedules", "error", err)
		}
	}
	return s
}

// Projects coordinates admission with existing loop clients on the same host.
func (s *Store) Projects() *automation.Projects { return s.Ideas.projects }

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

// Caller holds the store lock. Keep the original file and IDs available
// to older clients while using the same durable writer as the task queue.
func (st *Store) saveLocked() error {
	return automation.Save(st.dataPath, st.schedules)
}

func (st *Store) load() error {
	if st.dataPath == "" {
		return nil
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

	if data == nil {
		return fmt.Errorf("invalid schedule snapshot")
	}
	for id, job := range data {
		if job == nil || job.ID != id {
			return fmt.Errorf("invalid schedule record")
		}
	}
	st.schedules = data
	st.fixupNextRunAt()
	return nil
}

// fixupNextRunAt recomputes nextRunAt for active schedules on load.
// This self-heals stale values from a previous buggy NextRunAt computation.
func (st *Store) fixupNextRunAt() {
	dirty := false
	for _, s := range st.schedules {
		if n := len(s.Runs); n > 0 && s.Runs[n-1].Status == "running" {
			now, reason := nowISO(), "Host restarted during execution. Review changes before running again."
			last := &s.Runs[n-1]
			last.Status = "failed"
			last.Error = &reason
			last.EndedAt = &now
			s.LastRunAt = &last.StartedAt
			if s.MaxRuns != nil && len(s.Runs) >= *s.MaxRuns {
				s.Status = "completed"
				s.NextRunAt = nil
			}
			dirty = true
		}
		if s.Status != "active" {
			continue
		}
		next := computeNextRun(s.Cadence)
		if next == nil && s.NextRunAt == nil {
			continue
		}
		if next != nil && s.NextRunAt != nil && *next == *s.NextRunAt {
			continue
		}
		s.NextRunAt = next
		dirty = true
	}
	if dirty {
		if err := st.saveLocked(); err != nil && st.logger != nil {
			st.logger.Warn("fixupNextRunAt: failed to save", "error", err)
		}
	}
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
	if err := st.saveLocked(); err != nil {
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
	st.schedules[schedule.ID] = schedule
	return st.saveSnapshotLocked(schedule)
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

func (st *Store) Get(id string) (*protocol.StoredSchedule, bool) {
	st.mu.RLock()
	defer st.mu.RUnlock()
	s, ok := st.schedules[id]
	if !ok {
		return nil, false
	}
	return scheduleSnapshot(s), true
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
	s.Status = "paused"
	now := nowISO()
	s.PausedAt = &now
	s.UpdatedAt = now
	return st.saveSnapshotLocked(s)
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
	s.Status = "active"
	s.NextRunAt = computeNextRun(s.Cadence)
	s.UpdatedAt = nowISO()
	return st.saveSnapshotLocked(s)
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
	return st.saveSnapshotLocked(s)
}

func (st *Store) Delete(id string) error {
	st.mu.Lock()
	if _, ok := st.schedules[id]; !ok {
		st.mu.Unlock()
		return fmt.Errorf("schedule not found")
	}
	delete(st.schedules, id)
	err := st.saveLocked()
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

package schedule

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/hostpath"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

// All fields are protected by Ideas.mu. A claim owns this entry until its
// final record is durable, including the gap before the worker starts.
type ideaExecution struct {
	resumeRelease func()
	cancel        context.CancelFunc
	stopRequested bool
	pending       *protocol.Idea
}

// Ideas owns a host's inbox and queue. Published records are immutable. Writes
// replace the whole record only after the durable snapshot has been committed.
type Ideas struct {
	waitHolds map[string][]automation.QuotaHold
	db        *taskdb.DB
	standby   map[string]*standbyBinding
	projects  *automation.Projects
	recovery  bool
	wake      chan struct{}
	mu        sync.Mutex
	active    map[string]*ideaExecution
	path      string
	now       func() time.Time
	records   map[string]protocol.Idea
	loadErr   error
}

func newIdeas(path string, now func() time.Time) *Ideas {
	return openIdeas(path, now, nil)
}

func openIdeas(path string, now func() time.Time, db *taskdb.DB) *Ideas {
	s := &Ideas{
		db:   db,
		wake: make(chan struct{}, 1), projects: &automation.Projects{}, path: path, now: now,
		records: make(map[string]protocol.Idea), active: make(map[string]*ideaExecution),
	}
	if path != "" {
		s.loadErr = s.load()
	}
	return s
}

func (s *Ideas) load() error {
	if s.db != nil {
		data, err := s.db.Ideas()
		if err != nil {
			return err
		}
		s.records = data
		return s.restore()
	}
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = json.Unmarshal(b, &s.records); err != nil {
		return err
	}
	return s.restore()
}

func (s *Ideas) restore() error {
	if s.records == nil {
		return errors.New("invalid idea store")
	}
	changed := false
	now := s.now()
	for id, i := range s.records {
		if i.ID != id || i.Version < 1 || i.Runs == nil {
			return errors.New("invalid idea record")
		}
		if i.Task == nil || i.Task.Status != "running" {
			continue
		}
		if len(i.Runs) == 0 {
			return errors.New("missing running idea record")
		}
		if i.Task.WorkerID != "" {
			if err := s.restoreWorker(i); err != nil {
				return err
			}
			continue
		}
		// The provider may already have accepted the turn. Never replay that slot.
		i.Runs[0].Status = "interrupted"
		i.Runs[0].FailureCode = "RESULT_UNKNOWN"
		attempts := i.Runs[0].Attempts
		if n := len(attempts); n > 0 && attempts[n-1].FinishedAt == "" {
			attempts[n-1].Status = "interrupted"
			attempts[n-1].FinishedAt = stamp(now)
		}
		i.Runs[0].Error = "Host restarted during execution. Check the project before scheduling again."
		i.Runs[0].Summary = i.Runs[0].Error
		i.Runs[0].FinishedAt = stamp(now)
		advance(i.Task, now, "interrupted")
		i.Version++
		i.UpdatedAt = stamp(now)
		s.records[id] = i
		changed = true
	}
	if changed {
		return s.persist(s.records)
	}
	return nil
}

func (s *Ideas) persist(records map[string]protocol.Idea, changed ...string) error {
	if s.db != nil {
		return s.db.SaveIdeas(records, changed...)
	}
	return automation.Save(s.path, records)
}

func (s *Ideas) putLocked(i protocol.Idea, remove bool) error {
	i.UpdatedAt = stamp(s.now())
	i.Version++
	return s.storeLocked(i, remove)
}

func (s *Ideas) storeLocked(i protocol.Idea, remove bool) error {
	next := maps.Clone(s.records)
	if remove {
		delete(next, i.ID)
	} else {
		next[i.ID] = i
	}
	if err := s.persist(next, i.ID); err != nil {
		return fmt.Errorf("save ideas: %w", err)
	}
	if remove || i.Task == nil || i.Task.Status != "waiting" {
		delete(s.waitHolds, i.ID)
	}
	s.records = next
	return nil
}

func (s *Ideas) Apply(req protocol.IdeasRequest) ([]protocol.Idea, error) {
	// Normalize before checking enqueue retries, without mutating the caller's plan.
	if req.Plan != nil {
		plan := *req.Plan
		plan.DependsOn = slices.Clone(plan.DependsOn)
		if s.recovery {
			setRecoveryDefaults(&plan)
		}
		cwd, err := hostpath.ExpandHome(plan.Cwd)
		if err != nil {
			return nil, err
		}
		plan.Cwd = cwd
		req.Plan = &plan
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return nil, fmt.Errorf("load ideas: %w", s.loadErr)
	}
	if err := s.applyLocked(req); err != nil {
		return nil, err
	}
	result := make([]protocol.Idea, 0, len(s.records))
	for _, i := range s.records {
		if b := s.standby["idea:"+i.ID]; b != nil {
			i = b.visible(i)
		}
		result = append(result, i)
	}
	slices.SortFunc(result, func(a, b protocol.Idea) int {
		if a.UpdatedAt == b.UpdatedAt {
			return strings.Compare(a.ID, b.ID)
		}
		return strings.Compare(b.UpdatedAt, a.UpdatedAt)
	})
	return result, nil
}

func (s *Ideas) notify() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// A client may lose the response after the draft or task is committed.
func (s *Ideas) alreadySaved(req protocol.IdeasRequest) bool {
	if req.Action != "create" && req.Action != "enqueue" {
		return false
	}
	existing, found := s.records[req.ID]
	if !found || existing.Title != strings.TrimSpace(req.Title) || existing.Prompt != req.Prompt {
		return false
	}
	return req.Action == "create" || (existing.Task != nil && req.Plan != nil && reflect.DeepEqual(existing.Task.Plan, *req.Plan))
}

func isScheduled(t *protocol.IdeaTask) bool {
	if t == nil {
		return false
	}
	switch t.Status {
	case "queued", "waiting", "paused", "running":
		return true
	}
	return false
}

func (s *Ideas) editable(req protocol.IdeasRequest, now time.Time) (protocol.Idea, error) {
	i, ok := s.records[req.ID]
	if req.Action == "create" || req.Action == "enqueue" {
		id := req.ID
		if id == "" {
			id = uuid.NewString()
		}
		if ok || uuid.Validate(id) != nil {
			return i, errors.New("invalid or conflicting idea ID")
		}
		i = protocol.Idea{ID: id, CreatedAt: stamp(now), Runs: []protocol.IdeaRun{}}
	} else if !ok || i.Version != req.Version {
		return i, errors.New("idea changed or was removed. Refresh and try again")
	}
	return i, nil
}

func (s *Ideas) change(req protocol.IdeasRequest) (protocol.Idea, error) {
	now := s.now()
	i, err := s.editable(req, now)
	if err != nil {
		return i, err
	}
	if i.Task != nil && i.Task.Status == "running" {
		if req.Action == "stop" {
			t := *i.Task
			t.Reason = "Stopping…"
			i.Task = &t
			return i, nil
		}
		return i, errors.New("wait for the running task to finish")
	}
	if req.Plan != nil && req.Plan.AgentSession && (req.Action != "plan" || isScheduled(i.Task)) {
		return i, errors.New("start an Agent session from an Idea without an active schedule")
	}
	if isScheduled(i.Task) && req.Action != "edit" && req.Action != "plan" {
		task := *i.Task
		i.Task = &task
		err := changeScheduled(&i, req.Action)
		return i, err
	}
	switch req.Action {
	case "create", "edit", "enqueue":
		if err := updateInstructions(&i, req); err != nil {
			return i, err
		}
		if req.Action != "enqueue" {
			return i, nil
		}
		fallthrough
	case "schedule", "plan":
		if err := setIdeaPlan(&i, req.Plan, now); err != nil {
			return i, err
		}
		return i, s.validateGraph(i)
	case "delete":
	default:
		return i, errors.New("invalid idea action")
	}
	return i, nil
}

func updateInstructions(i *protocol.Idea, req protocol.IdeasRequest) error {
	i.Title = strings.TrimSpace(req.Title)
	i.Prompt = req.Prompt
	if i.Title == "" || utf8.RuneCountInString(i.Title) > 120 {
		return errors.New("enter a title up to 120 characters")
	}
	if strings.TrimSpace(i.Prompt) == "" || utf8.RuneCountInString(i.Prompt) > 8000 {
		return errors.New("enter instructions up to 8000 characters")
	}
	return nil
}

func setIdeaPlan(i *protocol.Idea, plan *protocol.IdeaPlan, now time.Time) error {
	if plan == nil {
		return errors.New("schedule details required")
	}
	p := *plan
	if err := validatePlan(p); err != nil {
		return err
	}
	at, err := nextIdeaStart(p, now)
	if err != nil {
		return err
	}
	status := "queued"
	if i.Task != nil && i.Task.Status == "paused" {
		status = "paused"
	}
	i.Task = &protocol.IdeaTask{Plan: p, Status: status, NextAt: stamp(at)}
	return nil
}

func changeScheduled(i *protocol.Idea, action string) error {
	t := i.Task
	switch {
	case action == "cancel":
		i.Task = nil
	case action == "pause" && t.Status != "paused":
		if t.Manual != nil {
			advance(t, time.Now(), t.Manual.Status)
		}
		t.Status = "paused"
		t.Reason = ""
		t.CheckAt = ""
	case action == "resume" && t.Status == "paused":
		t.Status = "queued"
	default:
		return errors.New("cancel the current schedule before making changes")
	}
	return nil
}

func (s *Ideas) applyLocked(req protocol.IdeasRequest) error {
	// The worker may have finished while storage was unavailable. A late
	// stop must never leave a cancellation flag for the next run.
	current := s.active[req.ID]
	binding := s.standby["idea:"+req.ID]
	if req.Action == "stop" && current == nil && binding != nil {
		i := s.records[req.ID]
		if i.Task == nil || i.Version != req.Version {
			return errors.New("task changed before stop")
		}
		return binding.outside(&s.mu, binding.stop)
	}
	if req.Action == "stop" {
		if current == nil {
			return errors.New("task is not running")
		}
		if current.pending != nil {
			return errors.New("task already finished. Waiting to save the result")
		}
	}
	if req.Action != "list" && !s.alreadySaved(req) {
		i, err := s.change(req)
		if err != nil {
			return err
		}
		if binding != nil && req.Action != "stop" {
			if err := binding.outside(&s.mu, func() error { return binding.edit(i, req.Plan != nil) }); err != nil {
				return err
			}
		}
		if req.Action == "stop" {
			if err := s.stopLocked(i.Task.WorkerID, current); err != nil {
				return err
			}
		}
		if err := s.putLocked(i, req.Action == "delete"); err != nil {
			if req.Action == "stop" {
				return fmt.Errorf("stop requested but could not save status: %w", err)
			}
			return err
		}
		s.projects.Forget("idea:" + i.ID)
		if due(i.Task, s.now()) {
			s.notify()
		}
	}
	return nil
}

func (s *Ideas) stopLocked(token string, current *ideaExecution) error {
	if token != "" {
		if err := s.requestWorkerStop(token); err != nil {
			return err
		}
	}
	// A validated stop must still reach the worker if saving the
	// intermediate status fails. Its final result is retried separately.
	current.stopRequested = true
	if current.cancel != nil {
		current.cancel()
	}
	return nil
}

package schedule

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/WuErPing/solo/protocol"
	"github.com/google/uuid"
)

// Ideas owns a host's inbox and queue. Published records are immutable. Writes
// replace the whole record only after the durable snapshot has been committed.
type Ideas struct {
	mu      sync.Mutex
	worker  sync.Mutex
	pending *protocol.Idea // finished but awaiting durable storage, guarded by mu
	path    string
	now     func() time.Time
	records map[string]protocol.Idea
	loadErr error
}

func newIdeas(path string, now func() time.Time) *Ideas {
	s := &Ideas{path: path, now: now, records: map[string]protocol.Idea{}}
	if path != "" {
		s.loadErr = s.load()
	}
	return s
}

func (s *Ideas) load() error {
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
		// The provider may already have accepted the turn. Never replay that slot.
		i.Runs[0].Status = "interrupted"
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

func (s *Ideas) persist(records map[string]protocol.Idea) error {
	if s.path == "" {
		return nil
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".ideas-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(records)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), s.path)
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
	if err := s.persist(next); err != nil {
		return fmt.Errorf("save ideas: %w", err)
	}
	s.records = next
	return nil
}

func (s *Ideas) Apply(req protocol.IdeasRequest) ([]protocol.Idea, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return nil, fmt.Errorf("load ideas: %w", s.loadErr)
	}
	// A client may lose the response after the draft is committed.
	existing, found := s.records[req.ID]
	retry := req.Action == "create" && found && existing.Title == strings.TrimSpace(req.Title) && existing.Prompt == req.Prompt
	if req.Action != "list" && !retry {
		i, err := s.change(req)
		if err != nil {
			return nil, err
		}
		if err := s.putLocked(i, req.Action == "delete"); err != nil {
			return nil, err
		}
	}
	result := make([]protocol.Idea, 0, len(s.records))
	for _, i := range s.records {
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

func (s *Ideas) change(req protocol.IdeasRequest) (protocol.Idea, error) {
	now := s.now()
	i, ok := s.records[req.ID]
	if req.Action == "create" {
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
	if i.Task != nil && i.Task.Status == "running" {
		return i, errors.New("wait for the running task to finish")
	}
	if isScheduled(i.Task) && req.Action != "edit" {
		task := *i.Task
		i.Task = &task
		err := changeScheduled(&i, req.Action)
		return i, err
	}
	switch req.Action {
	case "create", "edit":
		i.Title = strings.TrimSpace(req.Title)
		i.Prompt = req.Prompt
		if i.Title == "" || utf8.RuneCountInString(i.Title) > 120 {
			return i, errors.New("enter a title up to 120 characters")
		}
		if strings.TrimSpace(i.Prompt) == "" || utf8.RuneCountInString(i.Prompt) > 8000 {
			return i, errors.New("enter instructions up to 8000 characters")
		}
	case "delete":
	case "schedule":
		if req.Plan == nil {
			return i, errors.New("schedule details required")
		}
		p := *req.Plan
		if err := validatePlan(p); err != nil {
			return i, err
		}
		at, err := nextIdeaStart(p, now)
		if err != nil {
			return i, err
		}
		i.Task = &protocol.IdeaTask{Plan: p, Status: "queued", NextAt: stamp(at)}
	default:
		return i, errors.New("invalid idea action")
	}
	return i, nil
}

func changeScheduled(i *protocol.Idea, action string) error {
	t := i.Task
	switch {
	case action == "cancel":
		i.Task = nil
	case action == "pause" && t.Status != "paused":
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

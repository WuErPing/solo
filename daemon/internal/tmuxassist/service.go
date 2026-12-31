package tmuxassist

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/WuErPing/solo/daemon/internal/config"
)

type Journal interface {
	LoadAssistant() ([]byte, error)
	SaveAssistant([]byte) error
}

// Neither raw screen captures nor provider credentials belong in the journal.
type record struct {
	Job                                 Job
	Source                              Target
	Targets                             map[string]Target
	History                             []string
	Stamp, Binding, Marker, SourceStamp string
	WaitBaseline                        int
	Updated                             int64
}

func (r record) invalidCheckpoint(key string) bool {
	return key != r.Source.PaneID || !paneID.MatchString(key) || r.Source.PanePID <= 0 || r.Source.SessionName == "" ||
		(active(r.Job.Status) && r.Job.Status != "planning" && (r.Job.ID == "" || r.Job.Destination == nil || r.Job.Index < 0 || r.Job.Index >= len(r.Job.Actions) || r.Binding == ""))
}

func expired(r record) bool {
	return (r.Job.Status == "review" || r.Job.Status == "confirm") && time.Now().Unix()-r.Updated > 300
}

func active(state string) bool {
	switch state {
	case "planning", "review", "confirm", "running", "sending", "waiting":
		return true
	}
	return false
}

var paneID = regexp.MustCompile("^%[0-9]+$")

type Service struct {
	ctx     context.Context
	close   context.CancelFunc
	wg      sync.WaitGroup
	mu      sync.Mutex
	io      sync.Mutex
	jobs    map[string]record
	workers map[string]context.CancelFunc
	db      Journal
	term    Terminal
	models  []endpoint
	calls   []time.Time
	notify  func(Target, string)
}

func New(ctx context.Context, db Journal, term Terminal, notify func(Target, string)) (*Service, error) {
	data, err := db.LoadAssistant()
	if err != nil {
		return nil, err
	}
	s := &Service{db: db, term: term, jobs: map[string]record{}, workers: map[string]context.CancelFunc{}, notify: notify}
	if len(data) > 0 {
		if err = json.Unmarshal(data, &s.jobs); err != nil || s.jobs == nil {
			return nil, errors.New("invalid terminal assistant journal")
		}
	}
	s.ctx, s.close = context.WithCancel(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, r := range s.jobs {
		if r.invalidCheckpoint(key) {
			s.close()
			return nil, errors.New("invalid terminal assistant checkpoint")
		}
	}
	for _, r := range s.jobs {
		if expired(r) {
			s.save(&r, "failed", "Approval expired. Plan again.")
			continue
		}
		switch r.Job.Status {
		case "waiting":
			s.launch(r, func(ctx context.Context, r record) { s.observe(ctx, r) })
		case "sending", "running", "planning":
			// Even a successful write can be followed immediately by a crash.
			// No check-pointed write is ever replayed.
			if r.Marker != "" && r.Job.Status == "sending" {
				s.launch(r, func(ctx context.Context, r record) { s.observe(ctx, r) })
			} else if !s.save(&r, "unknown", "Host restarted. Inspect the pane before retrying.") {
				s.close()
				return nil, errors.New("could not recover terminal assistant journal")
			}
		}
	}
	return s, nil
}

func (s *Service) SetProviders(providers []config.LLMProviderConfig, cfg *config.TmuxAssistantConfig) {
	models := append(assistantModels(cfg), endpoints(providers)...)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.models = models
}
func (s *Service) Close() {
	s.mu.Lock()
	s.close()
	s.mu.Unlock()
	s.wg.Wait()
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func clone(r record) record {
	r.Targets = maps.Clone(r.Targets)
	r.Job.Actions = slices.Clone(r.Job.Actions)
	r.History = slices.Clone(r.History)
	return r
}

// Entries are keyed by source. Reserve the destination as well so two
// handoffs cannot both pass the final read on an idle agent.
func (s *Service) destinationBusy(job Job) bool {
	for _, other := range s.jobs {
		v := other.Job
		if v.ID != job.ID && v.Destination != nil && v.Destination.PaneID == job.Destination.PaneID &&
			(v.Status == "running" || v.Status == "sending" || v.Status == "waiting") {
			return true
		}
	}
	return false
}

// save is called with mu held. Never issue an operation without its checkpoint.
func (s *Service) save(r *record, status, detail string) bool {
	if status == "running" && s.destinationBusy(r.Job) {
		s.save(r, "failed", "Another operation is using the destination. Inspect the pane before retrying.")
		return false
	}
	old := s.jobs[r.Source.PaneID]
	r.Job.Revision++
	r.Job.Status = status
	r.Job.Detail = detail
	r.Updated = time.Now().Unix()
	if status != "" && status != "planning" && status != "running" && status != "sending" {
		event := time.Now().Format("Jan 02 15:04") + " · " + status
		if r.Job.Index < len(r.Job.Actions) {
			event += " · " + r.Job.Actions[r.Job.Index].Kind
		}
		r.History = append([]string{event}, r.History[:min(len(r.History), 19)]...)
	}
	if !active(status) {
		r.Job.Actions = nil
		r.Targets = nil
		r.SourceStamp = ""
		r.Stamp = ""
		r.Binding = ""
		r.Marker = ""
	}
	s.jobs[r.Source.PaneID] = clone(*r)
	data, err := json.Marshal(s.jobs)
	if err != nil || s.db.SaveAssistant(data) != nil {
		old.Job.Status = "unknown"
		old.Job.Detail = "Cannot save progress. Check the terminal before retrying."
		old.Source = r.Source
		s.jobs[r.Source.PaneID] = old
		return false
	}
	if s.notify != nil && status != "planning" && status != "sending" && status != "running" && status != "waiting" {
		s.notify(r.Source, status)
	}
	return true
}

func (s *Service) update(ctx context.Context, r *record, status, detail string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.jobs[r.Source.PaneID].Job
	return ctx.Err() == nil && current.ID == r.Job.ID && current.Revision == r.Job.Revision && s.save(r, status, detail)
}

func (s *Service) launch(r record, fn func(context.Context, record)) {
	if cancel := s.workers[r.Job.ID]; cancel != nil {
		cancel()
	}
	ctx, cancel := context.WithCancel(s.ctx)
	s.workers[r.Job.ID] = cancel
	r = clone(r)
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer cancel()
		fn(ctx, r)
	}()
}

func (s *Service) stop(r record) bool {
	if cancel := s.workers[r.Job.ID]; cancel != nil {
		cancel()
		delete(s.workers, r.Job.ID)
	}
	return s.save(&r, "cancelled", "Automation stopped. Previously submitted input may still be running.")
}

func (r record) usesPane(pane string) bool {
	return active(r.Job.Status) && (r.Source.PaneID == pane ||
		(r.Job.Destination != nil && r.Job.Destination.PaneID == pane) ||
		slices.ContainsFunc(r.Job.Actions, func(a Action) bool { return a.Pane == pane }))
}

// PageIfIdle serializes viewport changes with assistant writes. Reading a
// transcript must never cancel an automation, even for a stale input target.
func (s *Service) PageIfIdle(pane string, page func() error) error {
	if s == nil {
		return page()
	}
	s.io.Lock()
	defer s.io.Unlock()
	s.mu.Lock()
	for _, r := range s.jobs {
		if r.usesPane(pane) && !expired(r) {
			s.mu.Unlock()
			return errors.New("Pane busy with terminal automation. Try paging when it finishes.")
		}
	}
	s.mu.Unlock()
	return page()
}

// Manual input wins over an active automation, including handoffs to other panes.
func (s *Service) TakeOver(pane string) {
	if s == nil {
		return
	}
	s.io.Lock()
	defer s.io.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.jobs {
		if r.usesPane(pane) {
			s.stop(r)
		}
	}
}

func (s *Service) Handle(req Request) (reply Payload) {
	reply.RequestID = req.RequestID
	if s == nil {
		reply.Error = "Update the host to use the terminal assistant."
		return
	}
	if req.Op == "cancel" {
		s.io.Lock()
		defer s.io.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		reply.Error = "Host stopping"
		return
	}
	for _, m := range s.models {
		reply.Models = append(reply.Models, m.info)
	}
	if req.Op == "models" {
		return
	}
	t := req.Target
	if !paneID.MatchString(t.PaneID) || t.PanePID <= 0 || t.SessionName == "" || len(t.SessionName) > 256 {
		reply.Error = "Invalid terminal target"
		return
	}
	current := s.jobs[t.PaneID]
	defer func() {
		if v := s.jobs[t.PaneID]; v.Source == t {
			reply.Job = clone(v).Job
			reply.History = slices.Clone(v.History)
		}
	}()
	if req.Op == "status" {
		if current.Source == t && expired(current) {
			s.save(&current, "failed", "Approval expired. Plan again.")
		}
		return
	}
	if req.Op == "start" {
		reply.Error = s.start(req, current)
	} else {
		reply.Error = s.modify(req, current)
	}
	return
}

func (s *Service) reserveSlot(current record) string {
	now := time.Now()
	for len(s.calls) > 0 && now.Sub(s.calls[0]) > time.Minute {
		s.calls = s.calls[1:]
	}
	if len(s.calls) >= 20 {
		return "Too many plans. Try again in a minute."
	}
	s.calls = append(s.calls, now)
	if current.Source.PaneID == "" && len(s.jobs) >= 32 {
		var oldest string
		for key, v := range s.jobs {
			if (!active(v.Job.Status) || expired(v)) && (oldest == "" || v.Updated < s.jobs[oldest].Updated) {
				oldest = key
			}
		}
		if oldest == "" {
			return "Too many active panes"
		}
		delete(s.workers, s.jobs[oldest].Job.ID)
		delete(s.jobs, oldest)
	}
	return ""
}

func (s *Service) start(req Request, current record) string {
	t := req.Target
	req.Message = strings.TrimSpace(req.Message)
	if !safeLine(strings.ReplaceAll(req.Message, "\n", " ")) || len(req.Message) > 2000 || req.Mode != "assist" && req.Mode != "auto" {
		return "Use an instruction without secrets or control characters."
	}
	if active(current.Job.Status) && current.Source == t && !expired(current) {
		return "An operation is already active."
	}
	if req.Lines == 0 {
		req.Lines = 50
	}
	if req.MaxSteps == 0 {
		req.MaxSteps = 8
	}
	if req.Lines < 10 || req.Lines > 100 || req.MaxSteps < 1 || req.MaxSteps > 8 {
		return "Invalid planning limits"
	}
	return s.planAsync(req, current)
}

func (s *Service) planAsync(req Request, current record) string {
	t := req.Target
	var provider endpoint
	if req.Model != "" {
		for _, m := range s.models {
			if m.info.ID == req.Model {
				provider = m
				break
			}
		}
		if provider.info.ID == "" {
			return "Model changed. Review assistant settings."
		}
	}
	if msg := s.reserveSlot(current); msg != "" {
		return msg
	}
	if c := s.workers[current.Job.ID]; c != nil {
		c()
		delete(s.workers, current.Job.ID)
	}
	r := record{Source: t, Job: Job{ID: newID()}, Targets: map[string]Target{t.PaneID: t}}
	if current.Source == t {
		r.History = current.History
	}
	if !s.save(&r, "planning", "Checking the live pane…") {
		return "Could not save plan"
	}
	s.launch(r, func(ctx context.Context, r record) { s.plan(ctx, r, req, provider) })
	return ""
}

func (s *Service) modify(req Request, current record) string {
	if current.Source != req.Target || req.RunID == "" || req.RunID != current.Job.ID {
		return "This plan has changed."
	}
	if req.Op == "cancel" {
		if active(current.Job.Status) && !s.stop(current) {
			return "Unable to save cancellation"
		}
		return ""
	}
	if req.Revision != current.Job.Revision {
		return "This plan has changed. Review it again."
	}
	if req.Op == "clear" && !active(current.Job.Status) {
		current.History = nil
		current.Job = Job{}
		if !s.save(&current, "", "") {
			return "Could not clear history"
		}
		return ""
	}
	return s.approve(req, current)
}

func (s *Service) approve(req Request, current record) string {
	if (req.Op != "confirm" && req.Op != "edit") || (current.Job.Status != "review" && current.Job.Status != "confirm") {
		return "Plan is not awaiting approval."
	}
	if expired(current) {
		s.save(&current, "failed", "Approval expired. Plan again.")
		return ""
	}
	a := current.Job.Actions[current.Job.Index]
	if req.Op == "edit" {
		if (a.Kind != "run_command" && a.Kind != "send_text") || !safeLine(req.Message) {
			return "Invalid edit"
		}
		current = clone(current)
		a.Value = req.Message
		current.Job.Actions[current.Job.Index] = a
		if err := validate(current.Job.Actions, 8, current.Targets); err != nil {
			return err.Error()
		}
		status, detail := current.reviewPrompt("Edited. Check this input and its destination.")
		s.save(&current, status, detail)
		return ""
	}
	if current.Job.Status == "review" && risky(a) {
		s.save(&current, "confirm", "This may change data or grant access. Verify the exact action again.")
		return ""
	}
	if s.save(&current, "running", "Rechecking the destination…") {
		s.launch(clone(current), s.dispatch)
	}
	return ""
}

func (s *Service) plan(ctx context.Context, r record, req Request, provider endpoint) {
	fail := func(detail string) { s.update(ctx, &r, "failed", detail) }
	f, err := s.term.Read(ctx, r.Source, max(12, req.Lines))
	if err != nil || f.protected() {
		fail("Terminal unavailable or asking for sensitive input. Use Direct.")
		return
	}
	actions := localPlan(req.Message, f)
	local := len(actions) > 0
	if !local {
		name := switchIntent.FindStringSubmatch(req.Message)
		if name == nil && provider.info.ID == "" {
			s.update(ctx, &r, "needs_model", "Choose a model in assistant settings for free-form requests.")
			return
		}
		panes := s.term.List(ctx)
		for _, p := range panes {
			if p.PaneID != r.Source.PaneID {
				r.Targets[p.PaneID] = p.Target
			}
		}
		if name != nil {
			actions = []Action{selectPane(name[1], panes)}
		} else {
			r.Job.Model = provider.info.Label
			actions, err = generate(ctx, provider, req, f, panes, r.History[:min(4, len(r.History))])
			if errors.Is(err, errModelUnavailable) && provider.info.Role == "local" {
				s.update(ctx, &r, "model_unavailable", "Local model unavailable. Your draft was not sent to a backup.")
				return
			}
			if err != nil {
				fail(err.Error())
				return
			}
		}
	}
	actions = foldSubmitKeys(actions, r.Source.PaneID)
	if err = validate(actions, req.MaxSteps, r.Targets); err != nil {
		fail(err.Error())
		return
	}
	if a := actions[0]; a.Kind == "answer" || a.Kind == "clarify" {
		s.update(ctx, &r, a.Kind, a.Value)
		return
	}
	// Persist only identities actually referenced by the plan.
	selected := map[string]Target{r.Source.PaneID: r.Source}
	for _, a := range actions {
		if a.Pane != "" {
			selected[a.Pane] = r.Targets[a.Pane]
		}
	}
	r.Targets = selected
	r.Job.Actions = actions
	// Automatic writes are limited to exact, local intents. Model-generated
	// text never authorizes a command, a permission choice or a control key.
	auto := req.Mode == "auto" && local && autoAllowed(actions[0], f)
	r.Binding = f.Identity
	r.Stamp = stamp(f)
	s.prepare(ctx, r, auto)
}

package automation

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sync"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

// Workflow commands are local configuration. A client can only select a
// configured graph and launch a new run against current task revisions.
type Workflows struct {
	mu     sync.Mutex
	path   string
	plans  map[string]map[string][]string
	runs   map[string]*workflowRun
	launch func(key, expected, id string) error
	status func(key, id string) string
}
type workflowRun struct {
	ID    string
	Graph map[string][]string
	Nodes map[string]*workflowNode
}
type workflowNode struct{ ID, Revision, Status string }

func OpenWorkflows(home string, cfg Policy, launch func(string, string, string) error, status func(string, string) string) (*Workflows, error) {
	f := &Workflows{plans: cfg.Workflows, runs: map[string]*workflowRun{}, launch: launch, status: status}
	if home == "" {
		return f, nil
	}
	f.path = filepath.Join(home, "workflow-runs.json")
	b, err := os.ReadFile(f.path)
	if errors.Is(err, os.ErrNotExist) {
		return f, nil
	}
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(b, &f.runs) != nil || f.runs == nil {
		return nil, errors.New("invalid workflow-runs.json")
	}
	for name, r := range f.runs {
		if r == nil || !ValidToken(r.ID) || len(r.Nodes) != len(r.Graph) {
			return nil, errors.New("invalid workflow record")
		}
		for key := range r.Graph {
			if node := r.Nodes[key]; node == nil || !ValidToken(node.ID) || node.Revision == "" {
				return nil, fmt.Errorf("invalid workflow node %s", key)
			}
		}
		if r.summary(name).Status == "running" && !reflect.DeepEqual(r.Graph, f.plans[name]) {
			// Never launch more steps if the operator changed or removed the graph.
			for _, node := range r.Nodes {
				if node.Status == "pending" {
					node.Status = "canceled"
				}
			}
			if err = Save(f.path, f.runs); err != nil {
				return nil, err
			}
		}
	}
	return f, nil
}
func (r *workflowRun) summary(name string) protocol.WorkflowSummary {
	s := protocol.WorkflowSummary{Name: name, Status: "ready"}
	if r == nil {
		return s
	}
	s.RunID = r.ID
	completed := 0
	s.Status = "succeeded"
	for _, k := range slices.Sorted(maps.Keys(r.Nodes)) {
		n := r.Nodes[k]
		switch n.Status {
		case "succeeded":
			completed++
		case "running", "pending", "claiming":
			s.Status = "running"
		default:
			s.Status = "failed"
			s.Detail = k + " · " + n.Status
			return s
		}
	}
	s.Detail = fmt.Sprintf("%d / %d succeeded", completed, len(r.Nodes))
	return s
}
func (f *Workflows) List() []protocol.WorkflowSummary {
	if f == nil {
		return nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	var result []protocol.WorkflowSummary
	for _, name := range slices.Sorted(maps.Keys(f.plans)) {
		result = append(result, f.runs[name].summary(name))
	}
	return result
}
func (f *Workflows) Start(name, previous string, rows []protocol.TaskSummary) error {
	if f == nil {
		return errors.New("workflows unavailable")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	graph := f.plans[name]
	last := f.runs[name].summary(name)
	if graph == nil || last.Status == "running" || last.RunID != previous {
		return errors.New("workflow unavailable or changed")
	}
	r := &workflowRun{ID: uuid.NewString(), Graph: graph, Nodes: map[string]*workflowNode{}}
	for _, row := range rows {
		k := row.Source + ":" + row.ID
		if _, ok := graph[k]; ok && row.RunNow && row.Revision != "" {
			r.Nodes[k] = &workflowNode{ID: uuid.NewString(), Revision: row.Revision, Status: "pending"}
		}
	}
	for k := range graph {
		if r.Nodes[k] == nil {
			return fmt.Errorf("%s unavailable for manual dispatch", k)
		}
	}
	next := maps.Clone(f.runs)
	next[name] = r
	if err := Save(f.path, next); err != nil {
		return err
	}
	f.runs = next
	return nil
}

// Only this exact run ID can release a downstream node. A crash in the gap
// between journals is reconciled by lookup. Missing evidence stops the graph.
func (f *Workflows) Reconcile() error {
	if f == nil {
		return nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	var failures error
	for name := range f.plans {
		r := f.runs[name]
		if r.summary(name).Status != "running" {
			continue
		}
		if err := f.step(name, r); err != nil {
			failures = errors.Join(failures, err)
		}
	}
	return failures
}
func (f *Workflows) checkpoint(name string, r *workflowRun) error {
	next := maps.Clone(f.runs)
	next[name] = r.clone()
	if err := Save(f.path, next); err != nil {
		return err
	}
	f.runs = next
	return nil
}
func (r *workflowRun) clone() *workflowRun {
	saved := *r
	saved.Nodes = make(map[string]*workflowNode, len(r.Nodes))
	for key, n := range r.Nodes {
		node := *n
		saved.Nodes[key] = &node
	}
	return &saved
}
func (f *Workflows) step(name string, current *workflowRun) error {
	r := current.clone()
	changed := false
	for key, n := range r.Nodes {
		if n.Status != "running" && n.Status != "claiming" {
			continue
		}
		actual := f.status(key, n.ID)
		if actual != n.Status {
			n.Status = actual
			changed = true
		}
	}
	if changed {
		if err := f.checkpoint(name, r); err != nil {
			return err
		}
		if r.summary(name).Status != "running" {
			return nil
		}
	}
	for key, n := range r.Nodes {
		if n.Status != "pending" || !r.ready(key) {
			continue
		}
		n.Status = "claiming"
		if err := f.checkpoint(name, r); err != nil {
			n.Status = "pending"
			return err
		}
		if err := f.launch(key, n.Revision, n.ID); err != nil {
			n.Status = "dispatch failed"
			return errors.Join(err, f.checkpoint(name, r))
		}
		n.Status = "running"
		if err := f.checkpoint(name, r); err != nil {
			return err
		}
	}
	return nil
}
func (r *workflowRun) ready(key string) bool {
	for _, dep := range r.Graph[key] {
		if r.Nodes[dep].Status != "succeeded" {
			return false
		}
	}
	return true
}

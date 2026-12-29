// Package agentdiscovery observes local agent CLIs without reading transcripts.
// Only allowlisted metadata crosses the boundary into the daemon.
package agentdiscovery

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Process struct {
	PID        int
	ParentPID  int
	Ancestors  []int
	Provider   string
	Cwd        string
	Model      string
	NativeID   string
	StartedAt  time.Time
	CPUTime    time.Duration
	State      string
	Worker     bool
	Foreground bool
}

func foreground(group, terminal int) bool { return group > 0 && terminal == group }

type candidate struct {
	Process
	wrapper  bool
	fromFile bool
	conflict bool
}

const (
	maxTable    = 32768
	maxMatches  = 256
	maxArgs     = 96
	maxArgBytes = 64 << 10
)

// Scan returns one row per observed CLI, sorted by PID. A running process can
// exit at any point. Never accept information from a different process reusing
// its PID. Missing optional metadata remains empty.
func Scan(ctx context.Context) ([]Process, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return scanHost(ctx)
}

type snapshot struct {
	partial bool
	tree    map[int]int
	workers map[int]bool
	items   map[int]*candidate
	self    string
}

func newSnapshot() *snapshot {
	self, _ := os.Executable()
	return &snapshot{tree: map[int]int{}, workers: map[int]bool{}, items: map[int]*candidate{}, self: self}
}

func (s *snapshot) possible(name string) bool {
	return name == "solo" || name == "solo-daemon" || name == filepath.Base(s.self) || runtimeName(name) || binaryName(name) != "" || version.MatchString(name) || strings.HasPrefix(name, "codex-")
}

func (s *snapshot) add(base Process, exe string, argv []string) {
	if len(argv) == 2 && argv[1] == "--idea-worker" && (exe == s.self || filepath.Base(exe) == "solo" || filepath.Base(exe) == "solo-daemon") {
		s.workers[base.PID] = true
		return
	}
	c := identify(exe, argv)
	if c.Provider == "" {
		return
	}
	if len(s.items) >= maxMatches {
		s.partial = true
		return
	}
	c.Foreground = base.Foreground
	c.PID, c.StartedAt, c.State, c.CPUTime = base.PID, base.StartedAt, base.State, base.CPUTime
	s.items[base.PID] = &c
}

func (s *snapshot) results() ([]Process, error) {
	if s.partial {
		return nil, errors.New("agent process scan exceeded the host inventory limit")
	}
	out := assemble(s.tree, s.items)
	for i, p := range out {
		out[i].Worker = slices.ContainsFunc(p.Ancestors, func(pid int) bool { return s.workers[pid] })
	}
	return out, nil
}

func assemble(tree map[int]int, items map[int]*candidate) []Process {
	skip := make(map[int]bool)
	for pid, c := range items {
		if parent := items[tree[pid]]; parent != nil && parent.wrapper && parent.Provider == c.Provider {
			skip[tree[pid]] = true
		}
	}
	out := make([]Process, 0, len(items))
	for _, pid := range slices.Sorted(maps.Keys(items)) {
		if skip[pid] {
			continue
		}
		p := items[pid].Process
		inheriting := true
		for id := tree[pid]; id > 0 && id != pid && len(p.Ancestors) < 64; id = tree[id] {
			if _, ok := tree[id]; !ok || slices.Contains(p.Ancestors, id) {
				break
			}
			if len(p.Ancestors) == 0 {
				p.ParentPID = id
			}
			p.Ancestors = append(p.Ancestors, id)
			parent := items[id]
			inheriting = inheriting && parent != nil && parent.wrapper && parent.Provider == p.Provider
			if inheriting {
				if p.Model == "" {
					p.Model = parent.Model
				}
				if p.NativeID == "" && !items[pid].conflict {
					p.NativeID = parent.NativeID
				}
			}
		}
		out = append(out, p)
	}
	return out
}

func validDir(path string) string {
	if !filepath.IsAbs(path) || len(path) > 4096 || !utf8.ValidString(path) || strings.IndexFunc(path, unicode.IsControl) >= 0 {
		return ""
	}
	return path
}

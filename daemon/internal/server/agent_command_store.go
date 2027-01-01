package server

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// AgentCommandEntry represents a deduplicated coding agent launch command.
type AgentCommandEntry struct {
	AgentName string `json:"agentName"`
	LaunchCmd string `json:"launchCmd"`
	LastSeen  string `json:"lastSeen"`
}

// AgentCommandStore persists a deduplicated list of agent launch commands to disk.
type AgentCommandStore struct {
	mu       sync.RWMutex
	entries  []AgentCommandEntry
	dataPath string
}

func NewAgentCommandStore(dataDir string) *AgentCommandStore {
	s := &AgentCommandStore{
		dataPath: filepath.Join(dataDir, "agent-commands.json"),
	}
	s.load()
	return s
}

func (s *AgentCommandStore) load() {
	b, err := os.ReadFile(s.dataPath)
	if err != nil {
		return // file doesn't exist or unreadable — start empty
	}
	var entries []AgentCommandEntry
	if err := json.Unmarshal(b, &entries); err != nil {
		return
	}
	s.entries = entries
}

func (s *AgentCommandStore) save() error {
	dir := filepath.Dir(s.dataPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("create data directory: %w", err)
	}
	b, err := json.MarshalIndent(s.entries, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal agent commands: %w", err)
	}
	tmp := s.dataPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0644); err != nil {
		return fmt.Errorf("write agent commands file: %w", err)
	}
	if err := os.Rename(tmp, s.dataPath); err != nil {
		return fmt.Errorf("rename agent commands file: %w", err)
	}
	return nil
}

// refresh replaces the launch commands of live agents in one transaction.
// Dashboard polls that discover the same commands do not write the file.
func (s *AgentCommandStore) refresh(entries []AgentCommandEntry) {
	if len(entries) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	live := map[string]bool{}
	commands := map[string]AgentCommandEntry{}
	for _, e := range entries {
		live[e.AgentName] = true
		commands[e.LaunchCmd] = e
	}
	next := make([]AgentCommandEntry, 0, len(s.entries)+len(entries))
	now := time.Now().UTC()
	changed := false
	for _, old := range s.entries {
		if curr, ok := commands[old.LaunchCmd]; ok && curr.AgentName == old.AgentName {
			// Keep recency useful across relaunches without rewriting every scan.
			if last, err := time.Parse(time.RFC3339, old.LastSeen); err != nil || now.Sub(last) >= time.Hour {
				old.LastSeen = now.Format(time.RFC3339)
				changed = true
			}
			next = append(next, old)
			delete(commands, old.LaunchCmd)
		} else if !live[old.AgentName] && !ok {
			next = append(next, old)
		}
	}
	if !changed && len(commands) == 0 && len(next) == len(s.entries) {
		return
	}
	for _, e := range entries {
		if _, ok := commands[e.LaunchCmd]; ok {
			e.LastSeen = now.Format(time.RFC3339)
			next = append(next, e)
			delete(commands, e.LaunchCmd)
		}
	}
	s.entries = next
	_ = s.save()
}

// Merge adds new entries, deduplicating by LaunchCmd. Updates LastSeen for existing entries.
func (s *AgentCommandStore) Merge(newEntries []AgentCommandEntry) {
	if len(newEntries) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	// Build index of existing entries by LaunchCmd.
	index := make(map[string]int, len(s.entries))
	for i, e := range s.entries {
		index[e.LaunchCmd] = i
	}

	now := time.Now().UTC().Format(time.RFC3339)
	for _, ne := range newEntries {
		if ne.LaunchCmd == "" {
			continue
		}
		if idx, ok := index[ne.LaunchCmd]; ok {
			s.entries[idx].LastSeen = now
		} else {
			ne.LastSeen = now
			s.entries = append(s.entries, ne)
			index[ne.LaunchCmd] = len(s.entries) - 1
		}
	}
	_ = s.save()
}

// Entries returns a copy of the current entries.
func (s *AgentCommandStore) Entries() []AgentCommandEntry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]AgentCommandEntry, len(s.entries))
	copy(out, s.entries)
	return out
}

// Delete removes the entry with the given LaunchCmd. Returns true if any entry was removed.
func (s *AgentCommandStore) Delete(launchCmd string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, e := range s.entries {
		if e.LaunchCmd == launchCmd {
			s.entries = append(s.entries[:i], s.entries[i+1:]...)
			_ = s.save()
			return true
		}
	}
	return false
}

// DeleteByAgentName removes all entries for the given agent names.
// Used before a scan merge to replace stale entries for currently running agents.
func (s *AgentCommandStore) DeleteByAgentName(agentNames map[string]bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, e := range s.entries {
		if !agentNames[e.AgentName] {
			s.entries[n] = e
			n++
		}
	}
	if n < len(s.entries) {
		s.entries = s.entries[:n]
		_ = s.save()
	}
}

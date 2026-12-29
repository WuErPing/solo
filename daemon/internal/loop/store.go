package loop

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

// StoreOption configures a Store.
type StoreOption func(*Store)

// WithDatabase uses the host task database. Keep the data path as the
// location of the worker directories for restart recovery.
func WithDatabase(db *taskdb.DB) StoreOption {
	return func(s *Store) { s.db = db }
}

// WithDataPath sets the JSON persistence path. Empty disables persistence.
func WithDataPath(path string) StoreOption {
	return func(s *Store) {
		s.dataPath = path
	}
}

// WithLogPath sets the base directory for log files. Empty disables separate log storage.
func WithLogPath(path string) StoreOption {
	return func(s *Store) {
		s.logPath = path
	}
}

// WithLogger sets the logger.
func WithLogger(logger *slog.Logger) StoreOption {
	return func(s *Store) {
		s.logger = logger
	}
}

// Store tracks loop records with optional database or worker-file persistence.
type Store struct {
	db       *taskdb.DB
	loadErr  error
	mu       sync.RWMutex
	records  map[string]*protocol.LoopRecord
	dataPath string
	logPath  string
	logger   *slog.Logger
}

// NewStore creates a new store.
func NewStore(opts ...StoreOption) *Store {
	s := &Store{
		records: make(map[string]*protocol.LoopRecord),
	}
	for _, opt := range opts {
		opt(s)
	}
	if s.dataPath != "" {
		if s.loadErr = s.load(); s.loadErr != nil && s.logger != nil {
			s.logger.Warn("failed to load loops", "error", s.loadErr)
		}
	}
	return s
}

func (s *Store) LoadError() error { return s.loadErr }

func generateID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339)
}

// Create creates a new loop record and persists it.
func (s *Store) Create(req protocol.LoopRunRequest, defaultProvider func() (string, error)) (*protocol.LoopRecord, error) {
	return s.create(req, defaultProvider, generateID())
}

func (s *Store) create(req protocol.LoopRunRequest, defaultProvider func() (string, error), templateID string) (*protocol.LoopRecord, error) { //nolint:gocyclo // grandfathered CC=22
	if strings.TrimSpace(req.Prompt) == "" {
		return nil, fmt.Errorf("prompt is required")
	}

	provider := ""
	if req.AgentTemplate != nil && req.AgentTemplate.Provider != "" {
		provider = req.AgentTemplate.Provider
	} else if req.Provider != nil && *req.Provider != "" {
		provider = *req.Provider
	} else {
		p, err := defaultProvider()
		if err != nil {
			return nil, fmt.Errorf("no provider available: %w", err)
		}
		provider = p
	}

	// Build shared templates for new code while keeping legacy provider/model
	// fields populated for old clients during the deprecation window.
	agentTemplate := req.AgentTemplate
	if agentTemplate == nil {
		agentTemplate = &protocol.AgentTemplate{
			Provider: provider,
			Cwd:      req.Cwd,
			Model:    req.Model,
		}
	} else if agentTemplate.Cwd == "" {
		// Copy so we don't mutate the request value.
		cp := *agentTemplate
		cp.Cwd = req.Cwd
		agentTemplate = &cp
	}

	workerTemplate := req.WorkerAgentTemplate
	if workerTemplate == nil && (req.WorkerProvider != nil || req.WorkerModel != nil) {
		wp := ""
		if req.WorkerProvider != nil {
			wp = *req.WorkerProvider
		}
		workerTemplate = &protocol.AgentTemplate{
			Provider: wp,
			Cwd:      req.Cwd,
			Model:    req.WorkerModel,
		}
	}

	verifierTemplate := req.VerifierAgentTemplate
	if verifierTemplate == nil && (req.VerifierProvider != nil || req.VerifierModel != nil) {
		vp := ""
		if req.VerifierProvider != nil {
			vp = *req.VerifierProvider
		}
		verifierTemplate = &protocol.AgentTemplate{
			Provider: vp,
			Cwd:      req.Cwd,
			Model:    req.VerifierModel,
		}
	}

	maxIterations := 10
	if req.MaxIterations != nil {
		maxIterations = *req.MaxIterations
	}

	sleepMs := 1000
	if req.SleepMs != nil {
		sleepMs = *req.SleepMs
	}

	now := nowISO()
	record := &protocol.LoopRecord{
		ID:                    generateID(),
		TemplateID:            templateID,
		Prompt:                req.Prompt,
		Cwd:                   req.Cwd,
		Provider:              provider,
		Model:                 req.Model,
		VerifyPrompt:          req.VerifyPrompt,
		VerifyChecks:          req.VerifyChecks,
		Archive:               req.Archive != nil && *req.Archive,
		SleepMs:               sleepMs,
		MaxIterations:         &maxIterations,
		MaxTimeMs:             req.MaxTimeMs,
		Status:                string(StatusRunning),
		CreatedAt:             now,
		UpdatedAt:             now,
		StartedAt:             now,
		NextLogSeq:            1,
		Iterations:            []protocol.LoopIterationRecord{},
		AgentTemplate:         agentTemplate,
		WorkerAgentTemplate:   workerTemplate,
		VerifierAgentTemplate: verifierTemplate,
		Logs: []protocol.LoopLogEntry{
			{
				Seq:       1,
				Timestamp: now,
				Source:    "loop",
				Level:     "info",
				Text:      "Loop started",
			},
		},
	}
	if req.Name != nil {
		record.Name = req.Name
	}
	record.NextLogSeq = 2

	s.mu.Lock()
	err := s.publishLocked(record)
	result := copyRecord(record)
	s.mu.Unlock()

	if err != nil {
		return nil, err
	}

	return result, nil
}

// List returns loop summaries sorted by UpdatedAt descending.
func (s *Store) List() []protocol.LoopListItem {
	s.mu.RLock()
	defer s.mu.RUnlock()

	result := make([]protocol.LoopListItem, 0, len(s.records))
	for _, r := range s.records {
		result = append(result, toListItem(r))
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].UpdatedAt != result[j].UpdatedAt {
			return result[i].UpdatedAt > result[j].UpdatedAt
		}
		return result[i].ID < result[j].ID
	})
	return result
}

// Get returns a deep copy of a loop record.
func (s *Store) Get(id string) (*protocol.LoopRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	r, ok := s.records[id]
	if !ok {
		return nil, false
	}

	record := copyRecord(r)

	// Load logs from separate file if logPath is configured
	if s.logPath != "" {
		logs, err := s.ReadLogs(id)
		if err != nil {
			if s.logger != nil {
				s.logger.Warn("failed to read logs from file", "id", id, "error", err)
			}
			// Continue with empty logs rather than failing the entire Get operation
			record.Logs = []protocol.LoopLogEntry{}
		} else {
			record.Logs = logs
		}
	}

	return record, true
}

// Update modifies the mutable fields of a loop record.
func (s *Store) Update(id string, input UpdateInput) (*protocol.LoopRecord, error) { //nolint:gocyclo // grandfathered CC=21
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("loop not found")
	}

	if (r.InlineClaimed || r.WorkerID != "") && (input.Prompt != nil || input.Cwd != nil || input.VerifyChecks != nil || input.MaxIterations != nil || input.AgentTemplate != nil || input.WorkerAgentTemplate != nil || input.VerifierAgentTemplate != nil) {
		s.mu.Unlock()
		return nil, fmt.Errorf("wait for this loop to finish before changing execution settings")
	}
	hasAnyField := input.Name != nil || input.Archive != nil ||
		input.Prompt != nil || input.Cwd != nil ||
		input.VerifyChecks != nil || input.MaxIterations != nil ||
		input.AgentTemplate != nil || input.WorkerAgentTemplate != nil ||
		input.VerifierAgentTemplate != nil
	if !hasAnyField {
		s.mu.Unlock()
		return nil, fmt.Errorf("no fields to update")
	}

	r = copyRecord(r)
	if input.Name != nil {
		r.Name = input.Name
	}
	if input.Archive != nil {
		r.Archive = *input.Archive
	}
	if input.Prompt != nil {
		r.Prompt = *input.Prompt
	}
	if input.Cwd != nil {
		r.Cwd = *input.Cwd
	}
	if input.VerifyChecks != nil {
		r.VerifyChecks = *input.VerifyChecks
	}
	if input.MaxIterations != nil {
		r.MaxIterations = input.MaxIterations
	}
	if input.AgentTemplate != nil {
		r.AgentTemplate = input.AgentTemplate
		// Keep legacy fields in sync during the deprecation window.
		r.Provider = input.AgentTemplate.Provider
		r.Model = input.AgentTemplate.Model
	}
	if input.WorkerAgentTemplate != nil {
		r.WorkerAgentTemplate = input.WorkerAgentTemplate
		r.WorkerProvider = &input.WorkerAgentTemplate.Provider
		r.WorkerModel = input.WorkerAgentTemplate.Model
	}
	if input.VerifierAgentTemplate != nil {
		r.VerifierAgentTemplate = input.VerifierAgentTemplate
		r.VerifierProvider = &input.VerifierAgentTemplate.Provider
		r.VerifierModel = input.VerifierAgentTemplate.Model
	}
	r.UpdatedAt = nowISO()
	err := s.publishLocked(r)
	result := copyRecord(r)
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return result, nil
}

// Delete removes a loop record. Running loops cannot be deleted.
func (s *Store) Delete(id string) error {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return fmt.Errorf("loop not found")
	}
	if r.Status == string(StatusRunning) {
		s.mu.Unlock()
		return fmt.Errorf("cannot delete a running loop")
	}

	delete(s.records, id)
	err := s.saveLocked(id)
	if err != nil {
		s.records[id] = r
	}
	s.mu.Unlock()

	// Remove log file if separate log storage is enabled
	if err == nil && s.logPath != "" {
		logFile := s.getLogFilePath(id)
		if removeErr := os.Remove(logFile); removeErr != nil && !os.IsNotExist(removeErr) {
			if s.logger != nil {
				s.logger.Warn("failed to remove log file", "id", id, "error", removeErr)
			}
		}
	}

	return err
}

// DeleteTemplate deletes all instances that share the same templateID.
func (s *Store) DeleteTemplate(templateID string) error {
	s.mu.Lock()

	// Find all records with this templateID
	var idsToDelete []string
	var hasRunning bool
	for id, r := range s.records {
		tid := r.TemplateID
		if tid == "" {
			// Legacy record without templateID - treat ID as templateID
			tid = id
		}
		if tid == templateID {
			if r.Status == string(StatusRunning) {
				hasRunning = true
			}
			idsToDelete = append(idsToDelete, id)
		}
	}

	if len(idsToDelete) == 0 {
		s.mu.Unlock()
		return fmt.Errorf("template not found: %s", templateID)
	}
	if hasRunning {
		s.mu.Unlock()
		return fmt.Errorf("cannot delete template with running instances")
	}

	previous := make(map[string]*protocol.LoopRecord, len(idsToDelete))
	for _, id := range idsToDelete {
		previous[id] = s.records[id]
		delete(s.records, id)
	}
	err := s.saveLocked(idsToDelete...)
	if err != nil {
		for id, r := range previous {
			s.records[id] = r
		}
	}
	s.mu.Unlock()

	// Remove log files if separate log storage is enabled
	if err == nil && s.logPath != "" {
		for _, id := range idsToDelete {
			logFile := s.getLogFilePath(id)
			if removeErr := os.Remove(logFile); removeErr != nil && !os.IsNotExist(removeErr) {
				if s.logger != nil {
					s.logger.Warn("failed to remove log file", "id", id, "error", removeErr)
				}
			}
		}
	}

	return err
}

// Stop requests a running loop to stop and marks it as stopped.
func (s *Store) Stop(id string) (*protocol.LoopRecord, error) {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("loop not found")
	}
	if r.Status != string(StatusRunning) {
		s.mu.Unlock()
		return nil, fmt.Errorf("loop is not running")
	}

	r = copyRecord(r)
	now := nowISO()
	if r.WorkerID != "" {
		if err := automation.StopWorker(filepath.Dir(s.dataPath), r.WorkerID); err != nil {
			s.mu.Unlock()
			return nil, err
		}
	} else {
		r.Status = string(StatusStopped)
		r.InlineClaimed = false
	}
	r.StopRequestedAt = &now
	r.UpdatedAt = now
	err := s.publishLocked(r)
	result := copyRecord(r)
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return result, nil
}

// Running returns all records with status "running".
func (s *Store) Running() []*protocol.LoopRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var result []*protocol.LoopRecord
	for _, r := range s.records {
		if r.Status == string(StatusRunning) {
			result = append(result, copyRecord(r))
		}
	}
	return result
}

// AppendLog appends a log entry, assigning the next sequence number.
func (s *Store) AppendLog(id string, entry protocol.LoopLogEntry) error {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return fmt.Errorf("loop not found")
	}
	r = copyRecord(r)
	entry.Seq = r.NextLogSeq
	r.NextLogSeq++
	r.UpdatedAt = nowISO()

	// Write to separate log file if logPath is configured
	if s.logPath != "" {
		if err := s.appendLogToFile(id, entry); err != nil {
			s.mu.Unlock()
			return fmt.Errorf("append log to file: %w", err)
		}
	} else {
		// Fallback to in-memory storage
		r.Logs = append(r.Logs, entry)
	}

	err := s.publishLocked(r)
	s.mu.Unlock()

	return err
}

// appendLogToFile appends a log entry to a separate file for the given loop.
func (s *Store) appendLogToFile(id string, entry protocol.LoopLogEntry) error {
	if s.logPath == "" {
		return fmt.Errorf("log path not configured")
	}

	logFile := s.getLogFilePath(id)
	logDir := filepath.Dir(logFile)

	if err := os.MkdirAll(logDir, 0755); err != nil {
		return fmt.Errorf("create log directory: %w", err)
	}

	f, err := os.OpenFile(logFile, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf("open log file: %w", err)
	}
	defer func() { _ = f.Close() }()

	b, err := json.Marshal(entry)
	if err != nil {
		return fmt.Errorf("marshal log entry: %w", err)
	}

	if _, err := f.Write(append(b, '\n')); err != nil {
		return fmt.Errorf("write log entry: %w", err)
	}

	return nil
}

// getLogFilePath returns the path to the log file for a given loop ID.
func (s *Store) getLogFilePath(id string) string {
	return filepath.Join(s.logPath, id+".log")
}

// ReadLogs reads all log entries from the log file for a given loop.
func (s *Store) ReadLogs(id string) ([]protocol.LoopLogEntry, error) {
	if s.logPath == "" {
		// Fallback to in-memory storage
		s.mu.RLock()
		r, ok := s.records[id]
		s.mu.RUnlock()
		if !ok {
			return nil, fmt.Errorf("loop not found")
		}
		return r.Logs, nil
	}

	logFile := s.getLogFilePath(id)
	b, err := os.ReadFile(logFile)
	if err != nil {
		if os.IsNotExist(err) {
			return []protocol.LoopLogEntry{}, nil
		}
		return nil, fmt.Errorf("read log file: %w", err)
	}

	var logs []protocol.LoopLogEntry
	lines := splitLines(b)
	for _, line := range lines {
		if len(line) == 0 {
			continue
		}
		var entry protocol.LoopLogEntry
		if err := json.Unmarshal(line, &entry); err != nil {
			if s.logger != nil {
				s.logger.Warn("failed to unmarshal log entry", "error", err, "line", string(line))
			}
			continue
		}
		logs = append(logs, entry)
	}

	return logs, nil
}

// splitLines splits a byte slice into lines.
func splitLines(b []byte) [][]byte {
	var lines [][]byte
	start := 0
	for i, c := range b {
		if c == '\n' {
			lines = append(lines, b[start:i])
			start = i + 1
		}
	}
	if start < len(b) {
		lines = append(lines, b[start:])
	}
	return lines
}

// AppendIteration appends an iteration and updates active pointers.
func (s *Store) AppendIteration(id string, iter protocol.LoopIterationRecord) error {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return fmt.Errorf("loop not found")
	}
	r = copyRecord(r)
	r.Iterations = append(r.Iterations, iter)
	idx := len(r.Iterations)
	r.ActiveIteration = &idx
	r.ActiveWorkerAgentID = iter.WorkerAgentID
	r.UpdatedAt = nowISO()
	err := s.publishLocked(r)
	s.mu.Unlock()

	return err
}

// UpdateIteration updates an existing iteration by index.
func (s *Store) UpdateIteration(id string, iter protocol.LoopIterationRecord) error {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return fmt.Errorf("loop not found")
	}
	r = copyRecord(r)
	found := false
	for i := range r.Iterations {
		if r.Iterations[i].Index == iter.Index {
			r.Iterations[i] = iter
			found = true
			break
		}
	}
	if !found {
		s.mu.Unlock()
		return fmt.Errorf("iteration not found")
	}
	r.UpdatedAt = nowISO()
	err := s.publishLocked(r)
	s.mu.Unlock()

	return err
}

// SetStatus sets the loop status and clears active iteration pointers when terminal.
func (s *Store) SetStatus(id string, status Status, failureReason *string) (*protocol.LoopRecord, error) {
	s.mu.Lock()

	r, ok := s.records[id]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("loop not found")
	}

	r = copyRecord(r)
	r.Status = string(status)
	now := nowISO()
	r.UpdatedAt = now
	if status == StatusSucceeded || status == StatusFailed || status == StatusStopped {
		r.CompletedAt = &now
		r.InlineClaimed = false
		r.ActiveIteration = nil
		r.ActiveWorkerAgentID = nil
		r.ActiveVerifierAgentID = nil
	}
	if failureReason != nil && *failureReason != "" {
		r.Logs = append(r.Logs, protocol.LoopLogEntry{
			Seq:       r.NextLogSeq,
			Timestamp: now,
			Source:    "loop",
			Level:     "error",
			Text:      *failureReason,
		})
		r.NextLogSeq++
	}
	err := s.publishLocked(r)
	result := copyRecord(r)
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return result, nil
}

// publishLocked commits a replacement while holding the write lock. Failed
// writes must never leave a different runnable state in memory and on disk.
func (s *Store) publishLocked(r *protocol.LoopRecord) error {
	old := s.records[r.ID]
	s.records[r.ID] = r
	if err := s.saveLocked(r.ID); err != nil {
		if old == nil {
			delete(s.records, r.ID)
		} else {
			s.records[r.ID] = old
		}
		return err
	}
	return nil
}

// Save persists the store to disk.
func (s *Store) Save() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked()
}

// saveLocked persists the store to disk. Caller must hold s.mu.
func (s *Store) saveLocked(changed ...string) error {
	if s.db != nil && len(changed) > 0 {
		data := make(map[string]*protocol.LoopRecord, len(changed))
		for _, id := range changed {
			if r := s.records[id]; r != nil {
				data[id] = s.truncateForStorage(r)
			}
		}
		return s.db.SaveLoops(data, changed...)
	}
	if s.dataPath == "" {
		return nil
	}

	data := make(map[string]*protocol.LoopRecord, len(s.records))
	for k, v := range s.records {
		record := s.truncateForStorage(v)
		data[k] = record
	}

	if s.db != nil {
		return s.db.SaveLoops(data)
	}
	return automation.Save(s.dataPath, data)
}

// truncateForStorage creates a copy of the record with logs excluded (if logPath configured)
// and verify check output truncated to 4KB.
func (s *Store) truncateForStorage(r *protocol.LoopRecord) *protocol.LoopRecord {
	// Create shallow copy
	record := *r

	// Exclude logs when logPath is configured
	if s.logPath != "" {
		record.Logs = nil
	}

	// Truncate verify check output to 4KB
	if len(record.Iterations) > 0 {
		record.Iterations = make([]protocol.LoopIterationRecord, len(r.Iterations))
		for i, iter := range r.Iterations {
			record.Iterations[i] = iter
			if len(iter.VerifyChecks) > 0 {
				record.Iterations[i].VerifyChecks = make([]protocol.LoopVerifyCheckResult, len(iter.VerifyChecks))
				for j, check := range iter.VerifyChecks {
					record.Iterations[i].VerifyChecks[j] = check
					record.Iterations[i].VerifyChecks[j].Stdout = truncateString(check.Stdout, 4096)
					record.Iterations[i].VerifyChecks[j].Stderr = truncateString(check.Stderr, 4096)
				}
			}
		}
	}

	return &record
}

// migrateLogs may be called again if the daemon stopped between writing
// a log and clearing its embedded copy in the task database.
func (s *Store) migrateLogs(record *protocol.LoopRecord) error {
	existing, err := s.ReadLogs(record.ID)
	if err != nil {
		return err
	}
	seen := make(map[int]protocol.LoopLogEntry, len(existing))
	for _, entry := range existing {
		seen[entry.Seq] = entry
	}
	for _, entry := range record.Logs {
		if previous, ok := seen[entry.Seq]; ok {
			if !reflect.DeepEqual(previous, entry) {
				return fmt.Errorf("conflicting log entry %d", entry.Seq)
			}
			continue
		}
		if err := s.appendLogToFile(record.ID, entry); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(s.getLogFilePath(record.ID), os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	return f.Sync()
}

// Keep a UTF-8 suffix within the byte limit, including the marker.
func truncateString(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	const prefix = "[truncated] "
	if maxBytes <= len(prefix) {
		return prefix[:max(0, maxBytes)]
	}
	start := len(s) - maxBytes + len(prefix)
	for start < len(s) && !utf8.RuneStart(s[start]) {
		start++
	}
	return prefix + s[start:]
}

func (s *Store) load() error {
	if s.dataPath == "" {
		return nil
	}

	if s.db != nil {
		data, err := s.db.Loops()
		if err != nil {
			return err
		}
		return s.restore(data)
	}
	b, err := os.ReadFile(s.dataPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read loops file: %w", err)
	}

	var data map[string]*protocol.LoopRecord
	if err := json.Unmarshal(b, &data); err != nil {
		return fmt.Errorf("unmarshal loops: %w", err)
	}

	return s.restore(data)
}

func (s *Store) restore(data map[string]*protocol.LoopRecord) error { //nolint:gocyclo // legacy migration
	if data == nil {
		return fmt.Errorf("invalid loop snapshot")
	}
	for id, r := range data {
		if r == nil || r.ID != id || filepath.Base(id) != id || id == "" {
			return fmt.Errorf("invalid loop record")
		}
	}
	// Migrate legacy records without templateID
	// Group records by name+cwd to identify templates
	needsSave := false
	templateGroups := make(map[string]string) // key: name|cwd -> templateID

	// First pass: collect existing template assignments by name+cwd
	existingTemplates := make(map[string]string) // key: name|cwd -> existing templateID
	for _, record := range data {
		if record.TemplateID != "" {
			name := ""
			if record.Name != nil {
				name = *record.Name
			}
			key := name + "|" + record.Cwd
			// Use the first templateID we see for this name+cwd
			if _, exists := existingTemplates[key]; !exists {
				existingTemplates[key] = record.TemplateID
			}
		}
	}

	// Second pass: assign or fix templateIDs
	for _, record := range data {
		name := ""
		if record.Name != nil {
			name = *record.Name
		}
		key := name + "|" + record.Cwd

		if record.TemplateID == "" {
			// Record has no templateID, assign one
			templateID, exists := templateGroups[key]
			if !exists {
				// Check if there's an existing template for this name+cwd
				if existingTID, hasExisting := existingTemplates[key]; hasExisting {
					templateID = existingTID
				} else {
					templateID = generateID()
				}
				templateGroups[key] = templateID
			}
			record.TemplateID = templateID
			needsSave = true
			if s.logger != nil {
				s.logger.Info("migrated legacy loop record", "id", record.ID, "templateID", record.TemplateID, "name", name)
			}
		} else if s.db == nil {
			// Preserve explicit IDs in the database. Scheduler dependencies
			// reference them even for distinct templates sharing a name and cwd.
			// The legacy file reader still regroups historical duplicates.
			expectedTID, exists := templateGroups[key]
			if !exists {
				// First time seeing this name+cwd with a templateID
				templateGroups[key] = record.TemplateID
			} else if record.TemplateID != expectedTID {
				// Record has different templateID, regroup it
				if s.logger != nil {
					s.logger.Info("regrouping loop record", "id", record.ID, "oldTemplateID", record.TemplateID, "newTemplateID", expectedTID, "name", name)
				}
				record.TemplateID = expectedTID
				needsSave = true
			}
		}
	}

	if s.logPath != "" {
		for _, record := range data {
			if len(record.Logs) == 0 {
				continue
			}
			if err := s.migrateLogs(record); err != nil {
				return fmt.Errorf("migrate loop %s logs: %w", record.ID, err)
			}
			record.Logs = nil
			needsSave = true
		}
	}

	// Truncate oversized verify check output
	for _, record := range data {
		for i := range record.Iterations {
			for j := range record.Iterations[i].VerifyChecks {
				check := &record.Iterations[i].VerifyChecks[j]
				if len(check.Stdout) > 4096 || len(check.Stderr) > 4096 {
					check.Stdout = truncateString(check.Stdout, 4096)
					check.Stderr = truncateString(check.Stderr, 4096)
					needsSave = true
				}
			}
		}
	}

	s.records = data

	// Save migrated data back to disk
	if needsSave {
		if err := s.saveLocked(); err != nil {
			if s.logger != nil {
				s.logger.Warn("failed to save migrated loops", "error", err)
			}
			return err
		}
	}

	return nil
}

func toListItem(r *protocol.LoopRecord) protocol.LoopListItem {
	provider := r.Provider
	model := r.Model
	if r.AgentTemplate != nil {
		provider = r.AgentTemplate.Provider
		model = r.AgentTemplate.Model
	}
	return protocol.LoopListItem{
		ID:              r.ID,
		TemplateID:      r.TemplateID,
		Name:            r.Name,
		Status:          r.Status,
		Cwd:             r.Cwd,
		Provider:        provider,
		Model:           model,
		CreatedAt:       r.CreatedAt,
		UpdatedAt:       r.UpdatedAt,
		ActiveIteration: r.ActiveIteration,
	}
}

func copyRecord(r *protocol.LoopRecord) *protocol.LoopRecord { //nolint:gocyclo // grandfathered CC=28
	if r == nil {
		return nil
	}
	c := *r

	if r.AgentTemplate != nil {
		cp := *r.AgentTemplate
		c.AgentTemplate = &cp
	}
	if r.WorkerAgentTemplate != nil {
		cp := *r.WorkerAgentTemplate
		c.WorkerAgentTemplate = &cp
	}
	if r.VerifierAgentTemplate != nil {
		cp := *r.VerifierAgentTemplate
		c.VerifierAgentTemplate = &cp
	}

	if r.Name != nil {
		name := *r.Name
		c.Name = &name
	}
	if r.Model != nil {
		model := *r.Model
		c.Model = &model
	}
	if r.WorkerProvider != nil {
		wp := *r.WorkerProvider
		c.WorkerProvider = &wp
	}
	if r.WorkerModel != nil {
		wm := *r.WorkerModel
		c.WorkerModel = &wm
	}
	if r.VerifierProvider != nil {
		vp := *r.VerifierProvider
		c.VerifierProvider = &vp
	}
	if r.VerifierModel != nil {
		vm := *r.VerifierModel
		c.VerifierModel = &vm
	}
	if r.VerifyPrompt != nil {
		vp := *r.VerifyPrompt
		c.VerifyPrompt = &vp
	}
	if r.MaxIterations != nil {
		mi := *r.MaxIterations
		c.MaxIterations = &mi
	}
	if r.MaxTimeMs != nil {
		mt := *r.MaxTimeMs
		c.MaxTimeMs = &mt
	}
	if r.CompletedAt != nil {
		ca := *r.CompletedAt
		c.CompletedAt = &ca
	}
	if r.StopRequestedAt != nil {
		sa := *r.StopRequestedAt
		c.StopRequestedAt = &sa
	}
	if r.ActiveIteration != nil {
		ai := *r.ActiveIteration
		c.ActiveIteration = &ai
	}
	if r.ActiveWorkerAgentID != nil {
		aw := *r.ActiveWorkerAgentID
		c.ActiveWorkerAgentID = &aw
	}
	if r.ActiveVerifierAgentID != nil {
		av := *r.ActiveVerifierAgentID
		c.ActiveVerifierAgentID = &av
	}

	c.VerifyChecks = make([]string, len(r.VerifyChecks))
	copy(c.VerifyChecks, r.VerifyChecks)

	c.Iterations = make([]protocol.LoopIterationRecord, len(r.Iterations))
	copy(c.Iterations, r.Iterations)
	for i := range c.Iterations {
		c.Iterations[i].VerifyChecks = make([]protocol.LoopVerifyCheckResult, len(r.Iterations[i].VerifyChecks))
		copy(c.Iterations[i].VerifyChecks, r.Iterations[i].VerifyChecks)
		if r.Iterations[i].WorkerAgentID != nil {
			wid := *r.Iterations[i].WorkerAgentID
			c.Iterations[i].WorkerAgentID = &wid
		}
		if r.Iterations[i].WorkerCompletedAt != nil {
			wca := *r.Iterations[i].WorkerCompletedAt
			c.Iterations[i].WorkerCompletedAt = &wca
		}
		if r.Iterations[i].VerifierAgentID != nil {
			vid := *r.Iterations[i].VerifierAgentID
			c.Iterations[i].VerifierAgentID = &vid
		}
		if r.Iterations[i].WorkerOutcome != nil {
			wo := *r.Iterations[i].WorkerOutcome
			c.Iterations[i].WorkerOutcome = &wo
		}
		if r.Iterations[i].FailureReason != nil {
			fr := *r.Iterations[i].FailureReason
			c.Iterations[i].FailureReason = &fr
		}
		if r.Iterations[i].VerifyPrompt != nil {
			vp := *r.Iterations[i].VerifyPrompt
			c.Iterations[i].VerifyPrompt = &vp
		}
	}

	c.Logs = make([]protocol.LoopLogEntry, len(r.Logs))
	copy(c.Logs, r.Logs)
	for i := range c.Logs {
		if r.Logs[i].Iteration != nil {
			it := *r.Logs[i].Iteration
			c.Logs[i].Iteration = &it
		}
	}

	return &c
}

// CreateInstance creates a new loop instance from an existing template.
// It copies the template configuration but assigns a new ID and fresh state.
func (s *Store) CreateInstance(templateID string, req protocol.LoopRunRequest, defaultProvider func() (string, error)) (*protocol.LoopRecord, error) {
	s.mu.RLock()
	var template *protocol.LoopRecord
	for _, r := range s.records {
		if r.TemplateID == templateID {
			template = copyRecord(r)
			break
		}
	}
	s.mu.RUnlock()

	if template == nil {
		return nil, fmt.Errorf("template not found: %s", templateID)
	}

	// Override request with template config where not explicitly provided
	if req.Prompt == "" {
		req.Prompt = template.Prompt
	}
	if req.Cwd == "" {
		req.Cwd = template.Cwd
	}
	if req.VerifyChecks == nil {
		req.VerifyChecks = template.VerifyChecks
	}
	if req.VerifyPrompt == nil {
		req.VerifyPrompt = template.VerifyPrompt
	}
	if req.MaxIterations == nil {
		req.MaxIterations = template.MaxIterations
	}
	if req.AgentTemplate == nil {
		req.AgentTemplate = template.AgentTemplate
	}
	if req.WorkerAgentTemplate == nil {
		req.WorkerAgentTemplate = template.WorkerAgentTemplate
	}
	if req.VerifierAgentTemplate == nil {
		req.VerifierAgentTemplate = template.VerifierAgentTemplate
	}

	return s.create(req, defaultProvider, templateID)
}

// ListTemplates returns a summary of each unique template.
func (s *Store) ListTemplates() []protocol.LoopTemplateSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()

	templates := make(map[string]*templateAccumulator)
	for _, r := range s.records {
		tid := r.TemplateID
		if tid == "" {
			// Legacy: group by name+cwd
			name := ""
			if r.Name != nil {
				name = *r.Name
			}
			tid = "legacy:" + name + "|" + r.Cwd
		}

		acc, exists := templates[tid]
		if !exists {
			name := ""
			if r.Name != nil {
				name = *r.Name
			}
			acc = &templateAccumulator{
				id:       tid,
				name:     name,
				cwd:      r.Cwd,
				provider: r.Provider,
				model:    nil,
			}
			if r.Model != nil {
				m := *r.Model
				acc.model = &m
			}
			templates[tid] = acc
		}

		acc.instanceCount++
		if r.UpdatedAt > acc.lastRunAt {
			acc.lastRunAt = r.UpdatedAt
			acc.latestStatus = r.Status
		}
	}

	result := make([]protocol.LoopTemplateSummary, 0, len(templates))
	for _, acc := range templates {
		model := ""
		if acc.model != nil {
			model = *acc.model
		}
		result = append(result, protocol.LoopTemplateSummary{
			ID:            acc.id,
			Name:          acc.name,
			Cwd:           acc.cwd,
			Provider:      acc.provider,
			Model:         model,
			InstanceCount: acc.instanceCount,
			LastRunAt:     acc.lastRunAt,
			LatestStatus:  acc.latestStatus,
		})
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].LastRunAt != result[j].LastRunAt {
			return result[i].LastRunAt > result[j].LastRunAt
		}
		return result[i].ID < result[j].ID
	})

	return result
}

type templateAccumulator struct {
	id            string
	name          string
	cwd           string
	provider      string
	model         *string
	instanceCount int
	lastRunAt     string
	latestStatus  string
}

// ListInstances returns all loop instances for a given template, sorted by UpdatedAt descending.
func (s *Store) ListInstances(templateID string) []protocol.LoopListItem {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var result []protocol.LoopListItem
	for _, r := range s.records {
		tid := r.TemplateID
		if tid == "" {
			tid = r.ID // Legacy
		}
		if tid == templateID {
			result = append(result, toListItem(r))
		}
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].UpdatedAt != result[j].UpdatedAt {
			return result[i].UpdatedAt > result[j].UpdatedAt
		}
		return result[i].ID < result[j].ID
	})

	return result
}

// GetTemplate returns the summary for a specific template.
func (s *Store) GetTemplate(templateID string) (*protocol.LoopTemplateSummary, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var acc *templateAccumulator
	for _, r := range s.records {
		tid := r.TemplateID
		if tid == "" {
			name := ""
			if r.Name != nil {
				name = *r.Name
			}
			tid = "legacy:" + name + "|" + r.Cwd
		}
		if tid != templateID {
			continue
		}

		if acc == nil {
			name := ""
			if r.Name != nil {
				name = *r.Name
			}
			acc = &templateAccumulator{
				id:       tid,
				name:     name,
				cwd:      r.Cwd,
				provider: r.Provider,
			}
			if r.Model != nil {
				m := *r.Model
				acc.model = &m
			}
		}
		acc.instanceCount++
		if r.UpdatedAt > acc.lastRunAt {
			acc.lastRunAt = r.UpdatedAt
			acc.latestStatus = r.Status
		}
	}

	if acc == nil {
		return nil, fmt.Errorf("template not found: %s", templateID)
	}

	model := ""
	if acc.model != nil {
		model = *acc.model
	}
	return &protocol.LoopTemplateSummary{
		ID:            acc.id,
		Name:          acc.name,
		Cwd:           acc.cwd,
		Provider:      acc.provider,
		Model:         model,
		InstanceCount: acc.instanceCount,
		LastRunAt:     acc.lastRunAt,
		LatestStatus:  acc.latestStatus,
	}, nil
}

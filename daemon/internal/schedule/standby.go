package schedule

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type standbyConfig struct {
	Directory    string        `json:"directory"`
	Cluster      string        `json:"cluster"`
	GraceSeconds int           `json:"graceSeconds"`
	Bindings     []standbyRule `json:"bindings"`
}

type standbyRule struct {
	Hosted      bool     `json:"hosted,omitempty"`
	Credentials string   `json:"credentials,omitempty"`
	Task        string   `json:"task"`
	Primary     string   `json:"primary"`
	Backup      string   `json:"backup"`
	PrimaryCwd  string   `json:"primaryCwd"`
	BackupCwd   string   `json:"backupCwd"`
	Providers   []string `json:"providers"`
	Checks      []string `json:"checks,omitempty"`
	Secret      string   `json:"secret"`
}

type standbyBinding struct {
	pending       *automation.WorkerResult
	localProvider string
	gate          sync.Mutex
	ioBusy        atomic.Bool
	transport     func(func([]byte) ([]byte, error)) error
	standbyRule
	store                               *Store
	spool                               automation.StandbySpool
	home, host, id, dir, receipt, local string
	grace                               time.Duration
	current                             atomic.Pointer[standbyOffer]
	release                             func()
}

// One durable offer per task. A claim cannot advance before its result
// is durable. Hosted receipts remain until the primary acknowledges them.
type standbyOffer struct {
	Hosted, Hold                      bool
	Pending                           []string
	Revision, Due                     string
	Seen                              time.Time
	Request                           automation.WorkerRequest
	Owner, Token, Provider, Scheduled string
	Model                             string
	Started                           time.Time
	Stop                              bool
	Outcome                           *automation.WorkerResult
	Through                           string
}

// ConfigureStandby is called before opening any admissions. A local pin keeps
// a temporarily missing config from silently switching a bound task to local.
func (st *Store) ConfigureStandby(home, host string) error {
	path := filepath.Join(home, "standby.json")
	pin := filepath.Join(home, "standby-bindings.json")
	known := map[string]string{}
	raw, err := os.ReadFile(pin)
	if err == nil {
		if err = json.Unmarshal(raw, &known); err != nil || known == nil {
			return errors.New("invalid standby binding pin")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	raw, err = os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && len(known) == 0 {
		return nil
	}
	if err != nil {
		return err
	}
	cfg, err := readStandbyConfig(path, raw)
	if err != nil {
		return err
	}
	if !st.recovery {
		return errors.New("standby requires worker recovery")
	}
	bindings := map[string]*standbyBinding{}
	pins := map[string]string{}
	for _, rule := range cfg.Bindings {
		b, err := rule.bind(st, cfg, home, host)
		if err != nil {
			return fmt.Errorf("standby %s: %w", rule.Task, err)
		}
		if bindings[rule.Task] != nil {
			return errors.New("duplicate standby task")
		}
		bindings[rule.Task] = b
		pins[rule.Task] = fmt.Sprintf("%x", sha256.Sum256([]byte(b.spool.ID+"\x00"+cfg.Cluster+"\x00"+host+"\x00"+b.dir+"\x00"+cfg.Directory)))
	}
	for key, id := range known {
		if pins[key] != id {
			return fmt.Errorf("standby binding changed for %s: drain both hosts before removing the local pin", key)
		}
	}
	if err = automation.Save(pin, pins); err != nil {
		return err
	}
	for _, b := range bindings {
		if err := b.restore(); err != nil {
			return err
		}
	}
	st.Ideas.standby = bindings
	return nil
}

func (r standbyRule) bind(st *Store, cfg standbyConfig, home, host string) (*standbyBinding, error) {
	if (r.Hosted || r.Credentials != "") && r.Credentials != "local-cli" {
		return nil, errors.New("hosted scheduling requires explicit local-cli credentials")
	}
	kind, id, ok := strings.Cut(r.Task, ":")
	secret, err := hex.DecodeString(r.Secret)
	if !ok || id == "" || (kind != "idea" && kind != "schedule") || err != nil || len(secret) != 32 || len(r.Providers) == 0 {
		return nil, errors.New("expected scheduled idea or schedule, 32-byte key and allowed providers")
	}
	if r.Primary == "" || r.Backup == "" || r.Primary == r.Backup || (host != r.Primary && host != r.Backup) || !filepath.IsAbs(r.PrimaryCwd) || !filepath.IsAbs(r.BackupCwd) {
		return nil, errors.New("invalid standby host or working directory mapping")
	}
	dir := r.PrimaryCwd
	if host == r.Backup {
		dir = r.BackupCwd
	}
	identity := r.Task + "\x00" + r.Primary + "\x00" + r.Backup
	spool := automation.StandbySpool{Dir: cfg.Directory, Cluster: cfg.Cluster, ID: identity, Secret: r.Secret}
	receipt := filepath.Join(home, fmt.Sprintf("standby-%x.json", sha256.Sum256([]byte(identity))))
	return &standbyBinding{standbyRule: r, store: st, spool: spool, home: home, host: host, id: id, dir: dir, receipt: receipt, grace: time.Duration(cfg.GraceSeconds) * time.Second}, nil
}

func (st *Store) StandbyEnabled() bool { return len(st.Ideas.standby) > 0 }

func (b *standbyBinding) update(fn func(*standbyOffer) (bool, error)) error {
	return b.updateContext(context.Background(), fn)
}

func (b *standbyBinding) updateContext(ctx context.Context, fn func(*standbyOffer) (bool, error)) error {
	return b.exchange(ctx, b.spool, func(raw []byte) ([]byte, error) {
		var offer standbyOffer
		if raw == nil {
			if _, err := os.Stat(b.receipt + ".bound"); !errors.Is(err, os.ErrNotExist) {
				return nil, errors.New("standby record unavailable after first publication; check shared storage")
			}
		} else if err := json.Unmarshal(raw, &offer); err != nil {
			return nil, err
		}
		write, err := fn(&offer)
		if !write || err != nil {
			return nil, err
		}
		// If the shared record subsequently vanishes, treating it as a new
		// schedule could replay an already accepted turn.
		if _, err := os.Stat(b.receipt + ".bound"); errors.Is(err, os.ErrNotExist) {
			if err = automation.Save(b.receipt+".bound", true); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		}
		return json.Marshal(offer)
	})
}

func (b *standbyBinding) withdraw() error {
	if b == nil {
		return nil
	}
	if b.host != b.Primary {
		return errors.New("the standby host cannot edit the primary task")
	}
	err := b.update(func(o *standbyOffer) (bool, error) {
		if o.Token != "" || len(o.Pending) > 0 {
			return false, errors.New("standby run already claimed; wait for its result before editing")
		}
		*o = standbyOffer{Through: o.Through}
		return true, nil
	})
	if err == nil {
		b.current.Store(nil)
	}
	return err
}

func (b *standbyBinding) validate(req automation.WorkerRequest) error {
	if req.Verification != nil {
		return errors.New("standby verification must be configured locally")
	}
	if req.Loop != nil || req.Token != "" || req.Job.Target.Type == "agent" || b.store.Projects().HasDependencies(b.Task) {
		return errors.New("standby requires independent unattended work")
	}
	if req.Job.Cwd == nil || *req.Job.Cwd != b.PrimaryCwd {
		return errors.New("standby project mapping mismatch")
	}
	if req.Legacy {
		return b.validateLegacy(req.Job)
	}
	p := req.Plan
	if req.Job.ID != "idea-"+b.id || b.Task != "idea:"+b.id || p.Cwd != b.PrimaryCwd || !enabled(p.KeepRunning) || p.AgentSession || len(p.DependsOn) != 0 || p.Repeat == "now" {
		return errors.New("standby requires a prescheduled independent idea with Keep running")
	}
	if p.Check != "" && !slices.Contains(b.Checks, p.Check) {
		return errors.New("verification command not explicitly allowed on standby")
	}
	provider := p.Provider
	if provider != "auto" && !slices.Contains(b.Providers, provider) {
		return errors.New("standby provider not allowed")
	}
	return nil
}

func standbyLegacy(s *protocol.StoredSchedule) automation.WorkerRequest {
	job := *s
	if s.MaxRuns != nil {
		job.MaxRuns = new(*s.MaxRuns - len(s.Runs) - s.ArchivedRuns)
	}
	job.Runs = nil
	job.ArchivedRuns = 0
	if job.Cwd == nil && job.Target.Config != nil {
		job.Cwd = &job.Target.Config.Cwd
	}
	return automation.WorkerRequest{Legacy: true, Job: job}
}

func standbyIdea(i protocol.Idea) automation.WorkerRequest {
	p := i.Task.Plan
	return automation.WorkerRequest{Plan: p, Job: protocol.StoredSchedule{ID: "idea-" + i.ID, Name: &i.Title, Prompt: i.Prompt, Cwd: &p.Cwd, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: p.Provider}}}
}

func readStandbyConfig(path string, raw []byte) (standbyConfig, error) {
	var cfg standbyConfig
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm()&0077 != 0 {
		return cfg, errors.New("standby.json must be private to the daemon user")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err = d.Decode(&cfg); err != nil {
		return cfg, fmt.Errorf("invalid standby configuration: %w", err)
	}
	if d.Decode(&struct{}{}) != io.EOF || !filepath.IsAbs(cfg.Directory) || cfg.Cluster == "" || len(cfg.Cluster) > 128 || cfg.GraceSeconds < 10 || cfg.GraceSeconds > 86400 || len(cfg.Bindings) == 0 {
		return cfg, errors.New("invalid standby configuration or unsupported host")
	}
	return cfg, nil
}

func (b *standbyBinding) validateLegacy(job protocol.StoredSchedule) error {
	if b.Task != "schedule:"+job.ID {
		return errors.New("unbound schedule")
	}
	if err := validateScheduleTarget(job.Target); err != nil {
		return err
	}
	provider := job.Target.ProviderID
	if cfg := job.Target.Config; cfg != nil {
		if job.Target.Type != "new-agent" || len(cfg.McpServers) != 0 || len(cfg.Extra) != 0 || len(cfg.FeatureValues) != 0 {
			return errors.New("standby disallows dynamic provider extensions")
		}
		provider = cfg.Provider
	}
	if !slices.Contains(b.Providers, provider) {
		return errors.New("standby provider not allowed")
	}
	return nil
}
func (b *standbyBinding) edit(i protocol.Idea, planChanged bool) error {
	if i.Task != nil && planChanged {
		if err := b.validate(standbyIdea(i)); err != nil {
			return err
		}
	}
	return b.withdraw()
}

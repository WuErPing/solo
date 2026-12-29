package automation

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Policy is read once at daemon startup. Task identifiers are namespaced
// because the three schedulers have independent ID spaces.
type Policy struct {
	MaxWorkers  int                 `json:"maxWorkers"`
	Providers   map[string]int      `json:"providers"`
	Priority    map[string]int      `json:"priority"`
	DependsOn   map[string][]string `json:"dependsOn"`
	Wake        bool                `json:"wake"`
	Notify      bool                `json:"notify"`
	IdleMinutes int                 `json:"idleMinutes"`
}

func ReadPolicy(home string) (Policy, error) {
	var cfg Policy
	b, err := os.ReadFile(filepath.Join(home, "scheduler.json"))
	if errors.Is(err, os.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if !json.Valid(b) {
		return cfg, errors.New("invalid scheduler.json")
	}
	if err = d.Decode(&cfg); err != nil {
		return cfg, err
	}
	return cfg, cfg.Validate()
}

func validKey(key string) bool {
	kind, id, ok := strings.Cut(key, ":")
	return ok && id != "" && (kind == "idea" || kind == "schedule" || kind == "loop")
}

func (cfg Policy) Validate() error {
	if cfg.MaxWorkers < 0 || cfg.MaxWorkers > 128 || cfg.IdleMinutes < 0 || cfg.IdleMinutes > 10080 {
		return errors.New("invalid scheduler limits")
	}
	for provider, n := range cfg.Providers {
		if provider == "" || n < 1 || n > 128 {
			return fmt.Errorf("invalid concurrency for %q", provider)
		}
	}
	for key, n := range cfg.Priority {
		if !validKey(key) || n < -1 || n > 1 {
			return fmt.Errorf("invalid priority for %q", key)
		}
	}
	return cfg.CheckGraph(nil)
}

// CheckGraph includes per-task edges from the app and the host policy.
// A missing predecessor blocks execution until fixed, never counts as success.
func (cfg Policy) CheckGraph(plans map[string][]string) error {
	visited := map[string]bool{}
	var walk func(string) error
	walk = func(k string) error {
		if !validKey(k) {
			return fmt.Errorf("invalid task reference %q", k)
		}
		if done, exists := visited[k]; exists {
			if !done {
				return fmt.Errorf("circular task dependency at %s", k)
			}
			return nil
		}
		visited[k] = false
		for _, edges := range [][]string{plans[k], cfg.DependsOn[k]} {
			for _, next := range edges {
				if err := walk(next); err != nil {
					return err
				}
			}
		}
		visited[k] = true
		return nil
	}
	for k := range cfg.DependsOn {
		if err := walk(k); err != nil {
			return err
		}
	}
	for k := range plans {
		if err := walk(k); err != nil {
			return err
		}
	}
	return nil
}
